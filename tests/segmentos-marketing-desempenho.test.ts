// Auditoria 15/12/2026: abertura do CRM levava ~8 s nos segmentos de marketing (cada contato era
// procurado de novo na base e o engajamento por conta cruzava empresas x contatos x linha do tempo).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createInMemoryRepository } from '../src/db/repository';
import type { Contact } from '../src/db/types';

describe('Segmentos de marketing e engajamento por conta', () => {
  it('segmento dinâmico segue a mesma regra de canSendMarketingEmailToContact', () => {
    const repo = createInMemoryRepository();
    const state = repo.getState();
    const contacts = state.contacts as Contact[];
    (contacts[0] as { subscriptionStatus: string }).subscriptionStatus = 'UNSUBSCRIBED_MARKETING';
    (contacts[1] as { lgpdConsent: boolean }).lgpdConsent = false;
    state.suppressionList = [...(state.suppressionList || []), { id: 'sup-t', email: contacts[2].email, contactId: null, reason: 'teste', createdAt: 'x' } as never];
    for (const seg of repo.listMarketingSegments()) {
      if (seg.type !== 'DYNAMIC' || (seg.criteria || {}).onlySubscribedEligible === false) continue;
      const ids = new Set((seg as { matchedContactIds?: string[] }).matchedContactIds || []);
      for (const c of contacts) {
        if (!repo.canSendMarketingEmailToContact(c.id).allowed) assert.equal(ids.has(c.id), false, seg.id + ' inclui ' + c.id);
      }
    }
  });

  it('engajamento por conta: 8 mil contatos e 4 mil empresas em menos de 2 s', () => {
    const repo = createInMemoryRepository();
    const state = repo.getState();
    const c0 = state.companies[0];
    const k0 = state.contacts[0];
    for (let i = 0; i < 4000; i++) state.companies.push({ ...c0, id: 'perf-c' + i, name: 'Empresa ' + i });
    for (let i = 0; i < 8000; i++) state.contacts.push({ ...k0, id: 'perf-k' + i, email: 'p' + i + '@perf' + (i % 4000) + '.com.br', companyId: 'perf-c' + (i % 4000) });
    const t0 = Date.now();
    repo.listMarketingSegments();
    const summary = repo.getAccountBasedEngagementSummary();
    assert.ok(Date.now() - t0 < 2000, 'levou ' + (Date.now() - t0) + ' ms');
    assert.equal(summary.find((s) => s.companyId === 'perf-c1')!.totalContactsCount, 2);
  });
});

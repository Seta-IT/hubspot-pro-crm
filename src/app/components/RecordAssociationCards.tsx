'use client';

/** Cartões do painel de associação (Criar novo / Adicionar existente) nas fichas. */
import React, { useState } from 'react';
import AssociationSidePanel from './AssociationSidePanel';
import type { AssociationKind } from '../lib/association-panel';
import type { Company, Contact, Deal, ServiceTicket } from '../../db/types';
import { contactEmailForRead, displayContactEmail } from '../../modules/data-health/invented-contact-email';

export type AssocLists = {
  contacts?: Contact[];
  companies?: Company[];
  deals?: Deal[];
  tickets?: ServiceTicket[];
};

export interface RecordAssociationCardsProps {
  origin: 'contact' | 'company' | 'ticket';
  associated: AssocLists;
  canEdit?: boolean;
  canCreate?: Partial<Record<AssociationKind, boolean>>;
  createDefaults?: Partial<Record<AssociationKind, Record<string, unknown>>>;
  currentUserName?: string | null;
  onSave: (kind: AssociationKind, ids: string[]) => Promise<void> | void;
  onToast?: (message: string) => void;
  hiddenKinds?: AssociationKind[];
}

const KIND_TITLE: Record<AssociationKind, string> = {
  contacts: 'Contatos',
  companies: 'Empresas',
  deals: 'Negócios',
  tickets: 'Chamados',
};

const KIND_HINT: Record<AssociationKind, string> = {
  contacts: 'Veja as pessoas associadas a este registro.',
  companies: 'Veja as empresas associadas a este registro.',
  deals: 'Veja os negócios associados a este registro.',
  tickets: 'Veja os chamados associados a este registro.',
};

function labelOf(kind: AssociationKind, rec: Contact | Company | Deal | ServiceTicket): string {
  if (kind === 'contacts') {
    const c = rec as Contact;
    return `${c.firstName || ''} ${c.lastName || ''}`.trim() || contactEmailForRead(c.email) || c.id;
  }
  if (kind === 'companies') return (rec as Company).name || rec.id;
  if (kind === 'deals') return (rec as Deal).title || rec.id;
  const t = rec as ServiceTicket;
  return t.subject ? `${t.key} · ${t.subject}` : t.key || rec.id;
}

export default function RecordAssociationCards({
  origin,
  associated,
  canEdit = false,
  canCreate,
  createDefaults,
  currentUserName = null,
  onSave,
  onToast,
  hiddenKinds = [],
}: RecordAssociationCardsProps) {
  const [picker, setPicker] = useState<AssociationKind | null>(null);
  const [showAll, setShowAll] = useState<Record<string, boolean>>({});

  const kinds = (['contacts', 'companies', 'deals', 'tickets'] as AssociationKind[]).filter((k) => !hiddenKinds.includes(k));
  // Na ficha de contato não listamos "Contatos" como origem; na de empresa, não listamos a própria empresa como cartão principal — mas outros da mesma espécie ainda aparecem.

  return (
    <section className="space-y-3" data-testid={`record-association-cards-${origin}`}>
      {kinds.map((kind) => {
        const list = (associated[kind] || []) as Array<Contact | Company | Deal | ServiceTicket>;
        const limit = showAll[kind] ? list.length : 3;
        const addEnabled = canEdit;
        return (
          <div key={kind} className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                {KIND_TITLE[kind]} ({list.length})
              </h4>
              <button
                type="button"
                disabled={!addEnabled}
                title={addEnabled ? 'Adicionar' : 'Sem permissão para associar'}
                onClick={() => setPicker(kind)}
                className="text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer disabled:text-slate-400 disabled:no-underline disabled:cursor-not-allowed"
                data-testid={`assoc-add-${kind}`}
              >
                + Adicionar
              </button>
            </div>
            {list.length === 0 ? (
              <p className="text-[11px] text-slate-500">{KIND_HINT[kind]}</p>
            ) : (
              <div className="space-y-2">
                {list.slice(0, limit).map((rec) => (
                  <div key={rec.id} className="text-xs text-slate-800 font-semibold truncate">
                    {labelOf(kind, rec)}
                    {kind === 'contacts' ? (
                      <div className="text-slate-500 font-normal break-all">{displayContactEmail((rec as Contact).email)}</div>
                    ) : null}
                  </div>
                ))}
                {list.length > 3 && !showAll[kind] ? (
                  <button
                    type="button"
                    onClick={() => setShowAll((p) => ({ ...p, [kind]: true }))}
                    className="text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer"
                  >
                    Exibir todos
                  </button>
                ) : null}
              </div>
            )}
          </div>
        );
      })}
      {picker ? (
        <AssociationSidePanel
          key={picker}
          kind={picker}
          associatedIds={(associated[picker] || []).map((r) => r.id)}
          canCreate={Boolean(canCreate?.[picker] && canEdit)}
          createDefaults={createDefaults?.[picker]}
          currentUserName={currentUserName}
          onSave={async (ids) => { await onSave(picker, ids); }}
          onClose={() => setPicker(null)}
          onToast={onToast}
        />
      ) : null}
    </section>
  );
}

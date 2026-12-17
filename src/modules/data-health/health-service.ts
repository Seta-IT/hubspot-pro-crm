import type { CrmCompanyMergeOrigin, CrmCompanyMergeSnapshot, CrmCompanyMergeSuggestionNote, CrmRecordAuditEntry } from '../../db/types';
import {
  CompanyMergeBlockedError,
  companyFieldChanges,
  countMoved,
  orientCompanyMerge,
  orientManualCompanyMerge,
  repointCompanyReferences,
  scoreCompanyPair,
} from '../crm-base/company-unification';
import { getCompanyBase } from '../crm-base/company-base';
import { contactLabel, diffRecordFields } from '../crm-audit/record-audit';
// ============================================================================
// Data Health & Hygiene - Global Health Summary, Merge & Auto-Clean Service
// ============================================================================

import { CrmRepository } from '../../db/repository';
import { PERSISTED_HEALTH_ISSUES_MAX, topIssuesBySeverity } from '../bootstrap/lean-payload';
import {
  Company,
  Contact,
  DataHealthIssue,
  Deal,
  SuggestedMergePlan,
  TimelineEvent,
} from '../../db/types';
import { calculateCompanyCompleteness, calculateContactCompleteness } from './completeness';
import {
  buildCompanyMergePlan,
  buildContactMergePlan,
  detectDuplicateCompanies,
  detectDuplicateContacts,
  haveConflictingCnpjs,
  getCompanyMergeBlock,
} from './deduplication';
import { normalizeAndValidatePhone, normalizeCorporateDomain, validateEmail } from './validators';
import { EnrichmentService } from '../enrichment/enrichment-service';
import { isClosedDealCard } from '../deals/unified-pipelines';

export interface RottingDealReport {
  dealId: string;
  title: string;
  value: number;
  stageId: string;
  stageName: string;
  daysSinceLastActivity: number;
  dealRottingDays: number;
  daysOverdue: number;
  contactId: string | null;
  companyId: string | null;
}

export interface StaleRecordReport {
  entityType: 'CONTACT' | 'COMPANY';
  entityId: string;
  name: string;
  emailOrDomain: string | null;
  daysInactive: number;
  lastActivityAt: string | null;
}

export interface DataHealthSummaryReport {
  globalHealthScore: number;
  statusLabel: 'EXCELLENT' | 'GOOD' | 'ATTENTION' | 'CRITICAL';
  breakdown: {
    completenessHealth: number;
    validityHealth: number;
    deduplicationHealth: number;
    freshnessHealth: number;
  };
  counts: {
    totalContacts: number;
    totalCompanies: number;
    totalOpenDeals: number;
    duplicateContactsCount: number;
    duplicateCompaniesCount: number;
    incompleteContactsCount: number;
    incompleteCompaniesCount: number;
    invalidEmailsCount: number;
    invalidPhonesCount: number;
    staleRecordsCount: number;
    rottingDealsCount: number;
    totalOpenIssues: number;
  };
  rottingDeals: RottingDealReport[];
  staleRecords: StaleRecordReport[];
  issues: DataHealthIssue[];
  recommendations: string[];
  generatedAt: string;
}

export interface CrmAuditActor {
  name: string;
  email?: string | null;
}

export interface MergeExecutionResult {
  success: boolean;
  entityType: 'CONTACT' | 'COMPANY';
  primaryId: string;
  removedDuplicateId: string;
  mergedRecord: Contact | Company;
  timelineEventsMoved: number;
  dealsMoved: number;
  contactsMoved: number;
  auditEvent: TimelineEvent;
  mergePlanUsed: SuggestedMergePlan;
  /** Empresas: id da foto do merge (desfazer), se a ordem foi invertida e o que foi movido. */
  mergeId?: string;
  swapped?: boolean;
  movedCounts?: Record<string, number>;
}

export interface AutoCleanResult {
  previousHealthScore: number;
  newHealthScore: number;
  contactsMerged: number;
  companiesMerged: number;
  recordsNormalized: number;
  recordsEnriched: number;
  mergeResults: MergeExecutionResult[];
  summary: DataHealthSummaryReport;
}

export class DataHealthService {
  private enrichmentService = new EnrichmentService();

  generateHealthSummary(
    repo: CrmRepository,
    precomputed?: {
      contactDuplicates: ReturnType<typeof detectDuplicateContacts>;
      companyDuplicates: ReturnType<typeof detectDuplicateCompanies>;
    }
  ): DataHealthSummaryReport {
    const contacts = repo.listContacts();
    const companies = repo.listCompanies();
    const deals = repo.listDeals();
    const pipelines = repo.listPipelines();
    const timelineEvents = repo.listTimelineEvents();

    const nowMs = Date.now();
    const issues: DataHealthIssue[] = [];

    // 1. Detect Duplicate Contacts & Companies
    // O bootstrap já calcula os pares (mesmas listas do repositório): reaproveita em vez de rodar 2 vezes.
    const dupContacts = precomputed ? precomputed.contactDuplicates : detectDuplicateContacts(contacts, deals, timelineEvents);
    const dupCompanies = precomputed ? precomputed.companyDuplicates : detectDuplicateCompanies(companies, contacts, deals, timelineEvents);

    for (const pair of dupContacts) {
      issues.push({
        id: `iss-dup-cont-${pair.primary.id}-${pair.duplicate.id}`,
        issueType: 'DUPLICATE_CONTACT',
        severity: pair.confidenceScore >= 90 ? 'HIGH' : 'MEDIUM',
        entityType: 'CONTACT',
        primaryEntityId: pair.primary.id,
        duplicateEntityId: pair.duplicate.id,
        confidenceScore: pair.confidenceScore,
        title: `Contato duplicado detectado: ${pair.primary.firstName} ${pair.primary.lastName}`,
        description: pair.matchReasons.join(' | '),
        suggestedMerge: pair.suggestedMerge,
        status: 'OPEN',
        detectedAt: new Date().toISOString(),
      });
    }

    for (const pair of dupCompanies) {
      issues.push({
        id: `iss-dup-comp-${pair.primary.id}-${pair.duplicate.id}`,
        issueType: 'DUPLICATE_COMPANY',
        severity: pair.confidenceScore >= 90 ? 'HIGH' : 'MEDIUM',
        entityType: 'COMPANY',
        primaryEntityId: pair.primary.id,
        duplicateEntityId: pair.duplicate.id,
        confidenceScore: pair.confidenceScore,
        title: pair.mergeBlocked
          ? `Possível duplicidade (aviso, merge bloqueado): ${pair.primary.name} vs ${pair.duplicate.name}`
          : `Empresa duplicada detectada: ${pair.primary.name} vs ${pair.duplicate.name}`,
        description: [pair.mergeBlockedReason, ...pair.matchReasons].filter(Boolean).join(' | '),
        suggestedMerge: pair.suggestedMerge,
        status: 'OPEN',
        detectedAt: new Date().toISOString(),
      });
    }

    // 2. Validate Emails, Phones, Completeness & Stale Contacts (>90 days)
    let invalidEmailsCount = 0;
    let invalidPhonesCount = 0;
    let incompleteContactsCount = 0;
    const staleRecords: StaleRecordReport[] = [];

    for (const contact of contacts) {
      const emailCheck = validateEmail(contact.email);
      if (!emailCheck.isValid) {
        invalidEmailsCount++;
        issues.push({
          id: `iss-email-${contact.id}`,
          issueType: 'INVALID_EMAIL',
          severity: 'HIGH',
          entityType: 'CONTACT',
          primaryEntityId: contact.id,
          duplicateEntityId: null,
          confidenceScore: 100,
          title: `E-mail inválido ou descartável: ${contact.email}`,
          description: `Motivo: ${emailCheck.reason || 'Formato inválido'} (${contact.firstName} ${contact.lastName})`,
          suggestedMerge: null,
          status: 'OPEN',
          detectedAt: new Date().toISOString(),
        });
      }

      if (contact.phone) {
        const phoneCheck = normalizeAndValidatePhone(contact.phone);
        if (!phoneCheck.isValid) {
          invalidPhonesCount++;
          issues.push({
            id: `iss-phone-${contact.id}`,
            issueType: 'INVALID_PHONE',
            severity: 'MEDIUM',
            entityType: 'CONTACT',
            primaryEntityId: contact.id,
            duplicateEntityId: null,
            confidenceScore: 100,
            title: `Telefone fora do padrão E.164: ${contact.phone}`,
            description: `Motivo: ${phoneCheck.reason || 'Formato inválido'} (${contact.firstName} ${contact.lastName})`,
            suggestedMerge: null,
            status: 'OPEN',
            detectedAt: new Date().toISOString(),
          });
        }
      }

      const compCheck = calculateContactCompleteness(contact);
      if (compCheck.score < 65) {
        incompleteContactsCount++;
        issues.push({
          id: `iss-inc-cont-${contact.id}`,
          issueType: 'MISSING_CRITICAL_FIELDS',
          severity: compCheck.score < 45 ? 'HIGH' : 'MEDIUM',
          entityType: 'CONTACT',
          primaryEntityId: contact.id,
          duplicateEntityId: null,
          confidenceScore: 100,
          title: `Contato com baixa completude (${compCheck.score}%): ${contact.firstName} ${contact.lastName}`,
          description: `Campos ausentes: ${compCheck.missingFields.join(', ')}`,
          suggestedMerge: null,
          status: 'OPEN',
          detectedAt: new Date().toISOString(),
        });
      }

      const lastTouch = contact.lastActivityAt || contact.updatedAt || contact.createdAt;
      const daysInactive = Math.floor((nowMs - new Date(lastTouch).getTime()) / (1000 * 60 * 60 * 24));
      if (daysInactive > 90) {
        staleRecords.push({
          entityType: 'CONTACT',
          entityId: contact.id,
          name: `${contact.firstName} ${contact.lastName}`.trim(),
          emailOrDomain: contact.email,
          daysInactive,
          lastActivityAt: contact.lastActivityAt,
        });
        issues.push({
          id: `iss-stale-cont-${contact.id}`,
          issueType: 'STALE_RECORD',
          severity: 'LOW',
          entityType: 'CONTACT',
          primaryEntityId: contact.id,
          duplicateEntityId: null,
          confidenceScore: 100,
          title: `Contato obsoleto (${daysInactive} dias sem interação): ${contact.firstName} ${contact.lastName}`,
          description: `Última atividade registrada há ${daysInactive} dias (> 90 dias).`,
          suggestedMerge: null,
          status: 'OPEN',
          detectedAt: new Date().toISOString(),
        });
      }
    }

    // 3. Companies Completeness & Stale check
    let incompleteCompaniesCount = 0;
    for (const comp of companies) {
      const compScore = calculateCompanyCompleteness(comp);
      if (compScore.score < 65) {
        incompleteCompaniesCount++;
        issues.push({
          id: `iss-inc-comp-${comp.id}`,
          issueType: 'MISSING_CRITICAL_FIELDS',
          severity: 'MEDIUM',
          entityType: 'COMPANY',
          primaryEntityId: comp.id,
          duplicateEntityId: null,
          confidenceScore: 100,
          title: `Empresa incompleta (${compScore.score}%): ${comp.name}`,
          description: `Campos ausentes: ${compScore.missingFields.join(', ')}`,
          suggestedMerge: null,
          status: 'OPEN',
          detectedAt: new Date().toISOString(),
        });
      }

      const lastTouch = comp.lastActivityAt || comp.updatedAt || comp.createdAt;
      const daysInactive = Math.floor((nowMs - new Date(lastTouch).getTime()) / (1000 * 60 * 60 * 24));
      if (daysInactive > 90) {
        staleRecords.push({
          entityType: 'COMPANY',
          entityId: comp.id,
          name: comp.name,
          emailOrDomain: comp.domain,
          daysInactive,
          lastActivityAt: comp.lastActivityAt,
        });
      }
    }

    // 4. Deal Rotting / Stagnant Deals
    const stageMap = new Map<string, { name: string; dealRottingDays: number }>();
    for (const p of pipelines) {
      for (const s of p.stages) {
        stageMap.set(s.id, { name: s.name, dealRottingDays: s.dealRottingDays });
      }
    }

    const openDeals = deals.filter((d) => d.status === 'OPEN' && !isClosedDealCard(d)); // pós-venda (Fechados) fora do rotting de vendas
    const rottingDeals: RottingDealReport[] = [];

    for (const deal of openDeals) {
      const stageInfo = stageMap.get(deal.stageId) || { name: deal.stageId, dealRottingDays: 14 };
      const lastTouch = deal.lastActivityAt || deal.stageEnteredAt || deal.updatedAt;
      const daysSince = Math.floor((nowMs - new Date(lastTouch).getTime()) / (1000 * 60 * 60 * 24));

      if (daysSince > stageInfo.dealRottingDays) {
        const overdue = daysSince - stageInfo.dealRottingDays;
        rottingDeals.push({
          dealId: deal.id,
          title: deal.title,
          value: deal.value,
          stageId: deal.stageId,
          stageName: stageInfo.name,
          daysSinceLastActivity: daysSince,
          dealRottingDays: stageInfo.dealRottingDays,
          daysOverdue: overdue,
          contactId: deal.contactId,
          companyId: deal.companyId,
        });

        issues.push({
          id: `iss-rotting-deal-${deal.id}`,
          issueType: 'STALE_RECORD',
          severity: deal.value >= 150000 ? 'HIGH' : 'MEDIUM',
          entityType: 'DEAL',
          primaryEntityId: deal.id,
          duplicateEntityId: null,
          confidenceScore: 100,
          title: `Negócio estagnado (Deal Rotting): ${deal.title}`,
          description: `${daysSince} dias sem interação na etapa "${stageInfo.name}" (limite: ${stageInfo.dealRottingDays} dias). Valor em risco: R$ ${deal.value.toLocaleString('pt-BR')}.`,
          suggestedMerge: null,
          status: 'OPEN',
          detectedAt: new Date().toISOString(),
        });
      }
    }

    // Save issues in repository: so os PERSISTED_HEALTH_ISSUES_MAX mais graves (os demais sao
    // recalculados a cada resumo) e detectedAt estavel por id, para o estado nao inchar nem mudar
    // a cada carga.
    const previousDetectedAt = new Map(repo.listDataHealthIssues().map((i) => [i.id, i.detectedAt]));
    for (const iss of issues) {
      const prev = previousDetectedAt.get(iss.id);
      if (prev) iss.detectedAt = prev;
    }
    repo.setDataHealthIssues(topIssuesBySeverity(issues, PERSISTED_HEALTH_ISSUES_MAX));

    // 5. Calculate Sub-Scores & Global Health Score (0-100)
    const avgContactCompleteness =
      contacts.length > 0
        ? contacts.reduce((acc, c) => acc + calculateContactCompleteness(c).score, 0) / contacts.length
        : 100;
    const avgCompanyCompleteness =
      companies.length > 0
        ? companies.reduce((acc, c) => acc + calculateCompanyCompleteness(c).score, 0) / companies.length
        : 100;
    const completenessHealth = Math.round(avgContactCompleteness * 0.65 + avgCompanyCompleteness * 0.35);

    const totalValidated = Math.max(1, contacts.length);
    const invalidRatio = (invalidEmailsCount + invalidPhonesCount * 0.7) / totalValidated;
    const validityHealth = Math.max(0, Math.min(100, Math.round((1 - invalidRatio) * 100)));

    const totalEntities = Math.max(1, contacts.length + companies.length);
    const dupCount = dupContacts.length + dupCompanies.length;
    const deduplicationHealth = Math.max(
      0,
      Math.min(100, Math.round((1 - (dupCount * 1.8) / totalEntities) * 100))
    );

    const rottingRatio = openDeals.length > 0 ? rottingDeals.length / openDeals.length : 0;
    const staleRatio = totalEntities > 0 ? staleRecords.length / totalEntities : 0;
    const freshnessHealth = Math.max(
      0,
      Math.min(100, Math.round((1 - (rottingRatio * 0.6 + staleRatio * 0.4)) * 100))
    );

    const globalHealthScore = Math.round(
      completenessHealth * 0.3 +
        validityHealth * 0.25 +
        deduplicationHealth * 0.25 +
        freshnessHealth * 0.2
    );

    const statusLabel: DataHealthSummaryReport['statusLabel'] =
      globalHealthScore >= 85
        ? 'EXCELLENT'
        : globalHealthScore >= 70
          ? 'GOOD'
          : globalHealthScore >= 50
            ? 'ATTENTION'
            : 'CRITICAL';

    const recommendations: string[] = [];
    if (dupContacts.length > 0 || dupCompanies.length > 0) {
      recommendations.push(
        `Unificar ${dupContacts.length} par(es) de contatos e ${dupCompanies.length} par(es) de empresas duplicadas com alta confiança.`
      );
    }
    if (rottingDeals.length > 0) {
      const totalRottingValue = rottingDeals.reduce((sum, d) => sum + d.value, 0);
      recommendations.push(
        `Priorizar follow-up imediato em ${rottingDeals.length} negócio(s) estagnado(s) somando R$ ${totalRottingValue.toLocaleString('pt-BR')}.`
      );
    }
    if (incompleteContactsCount > 0) {
      recommendations.push(
        `Executar o Motor de Enriquecimento em ${incompleteContactsCount} contato(s) com completude abaixo de 65%.`
      );
    }
    if (invalidEmailsCount > 0 || invalidPhonesCount > 0) {
      recommendations.push(
        `Corrigir ou remover ${invalidEmailsCount} e-mail(s) descartável(is)/inválido(s) e ${invalidPhonesCount} telefone(s) fora do padrão E.164.`
      );
    }
    if (staleRecords.length > 0) {
      recommendations.push(
        `Acionar campanha de reengajamento ou arquivamento para ${staleRecords.length} registro(s) sem atividade há mais de 90 dias.`
      );
    }

    return {
      globalHealthScore,
      statusLabel,
      breakdown: {
        completenessHealth,
        validityHealth,
        deduplicationHealth,
        freshnessHealth,
      },
      counts: {
        totalContacts: contacts.length,
        totalCompanies: companies.length,
        totalOpenDeals: openDeals.length,
        duplicateContactsCount: dupContacts.length,
        duplicateCompaniesCount: dupCompanies.length,
        incompleteContactsCount,
        incompleteCompaniesCount,
        invalidEmailsCount,
        invalidPhonesCount,
        staleRecordsCount: staleRecords.length,
        rottingDealsCount: rottingDeals.length,
        totalOpenIssues: issues.length,
      },
      rottingDeals,
      staleRecords,
      issues,
      recommendations,
      generatedAt: new Date().toISOString(),
    };
  }

  mergeRecords(
    repo: CrmRepository,
    params: {
      entityType: 'CONTACT' | 'COMPANY';
      primaryId: string;
      duplicateId: string;
      fieldOverrides?: Record<string, unknown>;
      /**
       * Merge MANUAL de empresas sem CNPJ em um dos lados: só com confirmação explícita do usuário.
       * CNPJs diferentes continuam bloqueados mesmo com este flag. Auto-Clean nunca passa este flag.
       */
      confirmMissingCnpj?: boolean;
      /** Quem executou (auditoria). */
      actor?: CrmAuditActor;
      source?: CrmRecordAuditEntry['source'];
      /** Empresas: de onde veio a confirmação (ERP/CRM ao criar negócio, Data Health...). */
      origin?: CrmCompanyMergeOrigin;
      /** Nota da sugestão (recalculada no servidor quando ausente). */
      suggestion?: CrmCompanyMergeSuggestionNote | null;
      /**
       * Mescla MANUAL "de/para" escolhida no modal do orçamento (ERP): fica o registro que o usuário
       * escolheu (primaryId), sem reorientar para a ligada ao ERP. CNPJs diferentes só com
       * confirmDifferentCnpj. Nunca usado por Auto-Clean, Data Health nem pelo MERGE comum.
       */
      manualSelection?: boolean;
      /** Confirmação explícita de CNPJs diferentes (só vale com manualSelection). */
      confirmDifferentCnpj?: boolean;
    }
  ): MergeExecutionResult {
    const result = this.mergeRecordsInternal(repo, params);
    try {
      this.auditMerge(repo, params, result);
    } catch {
      // auditoria nunca derruba o merge
    }
    return result;
  }

  /** Snapshots (ids e CNPJ de cada lado) capturados antes do merge, para a auditoria. */
  private pendingMergeAudit: Record<string, unknown> | null = null;

  private auditMerge(
    repo: CrmRepository,
    params: { entityType: 'CONTACT' | 'COMPANY'; primaryId: string; duplicateId: string; confirmMissingCnpj?: boolean; actor?: CrmAuditActor; source?: CrmRecordAuditEntry['source']; origin?: CrmCompanyMergeOrigin },
    result: MergeExecutionResult
  ): void {
    const { changes: _changes, ...snapRest } = (this.pendingMergeAudit || {}) as Record<string, unknown>;
    const snap = this.pendingMergeAudit || {};
    this.pendingMergeAudit = null;
    void _changes;
    const merged = result.mergedRecord as unknown as Record<string, unknown>;
    const label =
      params.entityType === 'COMPANY'
        ? String(merged.name || '')
        : `${String(merged.firstName || '')} ${String(merged.lastName || '')}`.trim();
    repo.appendCrmRecordAudit({
      actorName: params.actor?.name || 'Sistema STI-hub',
      actorEmail: params.actor?.email || null,
      action: 'MERGE',
      entityType: params.entityType,
      entityId: result.primaryId,
      entityLabel: label,
      details: `${params.entityType === 'COMPANY' ? 'Empresa' : 'Contato'} ${result.removedDuplicateId} unificado(a) em ${result.primaryId}.`,
      ...(Array.isArray(snap.changes) ? { changes: snap.changes as CrmRecordAuditEntry['changes'] } : {}),
      metadata: {
        primaryId: result.primaryId,
        duplicateId: result.removedDuplicateId,
        ...(params.entityType === 'CONTACT' && result.mergePlanUsed
          ? {
              // Mescla de contatos sem perda (15/12/2026): para onde foi cada e-mail e telefone.
              emailDestinations: result.mergePlanUsed.emailPlacements || [],
              phoneDestinations: result.mergePlanUsed.phonePlacements || [],
              mergeWarnings: result.mergePlanUsed.warnings || [],
              differentCompanyEmailDomains: result.mergePlanUsed.differentCompanyEmailDomains || [],
              resultEmail: (result.mergedRecord as { email?: string }).email || null,
              resultEmail2:
                ((result.mergedRecord as { customProperties?: Record<string, unknown> }).customProperties || {}).email2 || null,
              resultCompanyId: (result.mergedRecord as { companyId?: string | null }).companyId || null,
            }
          : {}),
        confirmMissingCnpj: Boolean(params.confirmMissingCnpj),
        dealsMoved: result.dealsMoved,
        contactsMoved: result.contactsMoved,
        timelineEventsMoved: result.timelineEventsMoved,
        ...snapRest,
      },
      source: params.source || 'API',
    });
    // CISO 15/12: registro também no id ABSORVIDO, para a busca do histórico por esse id achar a mescla.
    if (params.entityType === 'CONTACT') {
      repo.appendCrmRecordAudit({
        actorName: params.actor?.name || 'Sistema STI-hub',
        actorEmail: params.actor?.email || null,
        action: 'MERGED_INTO',
        entityType: 'CONTACT',
        entityId: params.duplicateId,
        entityLabel: label,
        details: 'Contato ' + params.duplicateId + ' absorvido pelo contato ' + params.primaryId + ' na mescla.',
        metadata: {
          primaryId: params.primaryId,
          duplicateId: params.duplicateId,
          mergedIntoId: params.primaryId,
          ...(snap as Record<string, unknown>),
        },
        source: params.source || 'API',
      });
    }
  }

  private mergeRecordsInternal(
    repo: CrmRepository,
    params: {
      entityType: 'CONTACT' | 'COMPANY';
      primaryId: string;
      duplicateId: string;
      fieldOverrides?: Record<string, unknown>;
      confirmMissingCnpj?: boolean;
      actor?: CrmAuditActor;
      source?: CrmRecordAuditEntry['source'];
      origin?: CrmCompanyMergeOrigin;
      suggestion?: CrmCompanyMergeSuggestionNote | null;
      /**
       * Mescla MANUAL "de/para" escolhida no modal do orçamento (ERP): fica o registro que o usuário
       * escolheu (primaryId), sem reorientar para a ligada ao ERP. CNPJs diferentes só com
       * confirmDifferentCnpj. Nunca usado por Auto-Clean, Data Health nem pelo MERGE comum.
       */
      manualSelection?: boolean;
      /** Confirmação explícita de CNPJs diferentes (só vale com manualSelection). */
      confirmDifferentCnpj?: boolean;
    }
  ): MergeExecutionResult {
    const state = repo.getState();
    this.pendingMergeAudit = null;
    if (params.entityType === 'CONTACT') {
      const p = repo.getContactById(params.primaryId);
      const d = repo.getContactById(params.duplicateId);
      const pc = p?.companyId ? repo.getCompanyById(p.companyId) : null;
      const dc = d?.companyId ? repo.getCompanyById(d.companyId) : null;
      this.pendingMergeAudit = {
        primaryEmail: p?.email || null,
        duplicateEmail: d?.email || null,
        primaryCompanyId: p?.companyId || null,
        duplicateCompanyId: d?.companyId || null,
        primaryCnpj: pc?.cnpj || null,
        duplicateCnpj: dc?.cnpj || null,
      };
    } else {
      const p = repo.getCompanyById(params.primaryId);
      const d = repo.getCompanyById(params.duplicateId);
      this.pendingMergeAudit = {
        primaryName: p?.name || null,
        duplicateName: d?.name || null,
        primaryCnpj: p?.cnpj || null,
        duplicateCnpj: d?.cnpj || null,
      };
    }

    if (params.entityType === 'CONTACT') {
      const primary = repo.getContactById(params.primaryId);
      const duplicate = repo.getContactById(params.duplicateId);
      if (!primary || !duplicate) {
        throw new Error(`Contato primário (${params.primaryId}) ou duplicado (${params.duplicateId}) não encontrado.`);
      }

      const plan = buildContactMergePlan(
        primary,
        duplicate,
        ['Merge inteligente executado'],
        95,
        state.deals,
        state.timelineEvents
      );

      const finalFields = {
        ...plan.mergedFields,
        ...(params.fieldOverrides || {}),
      } as Partial<Contact>;
      // E-mails de empresas diferentes: mantém só a empresa que o principal já tinha.
      if ((plan.differentCompanyEmailDomains || []).length >= 2) {
        finalFields.companyId = primary.companyId ?? null;
      }

      // Reassign timeline events from duplicate to primary
      let timelineEventsMoved = 0;
      for (const evt of state.timelineEvents) {
        if (evt.contactId === duplicate.id) {
          evt.contactId = primary.id;
          timelineEventsMoved++;
        }
      }

      // Reassign deals from duplicate to primary
      let dealsMoved = 0;
      for (const deal of state.deals) {
        if (deal.contactId === duplicate.id) {
          deal.contactId = primary.id;
          dealsMoved++;
        }
      }

      // Reassign sequence enrollments
      for (const enr of state.sequenceEnrollments) {
        if (enr.contactId === duplicate.id) {
          enr.contactId = primary.id;
        }
      }

      // Update primary record
      const updatedPrimary = repo.updateContact(primary.id, finalFields);
      if (!updatedPrimary) {
        throw new Error('Falha ao atualizar contato primário durante o merge.');
      }

      // Remove duplicate record
      repo.deleteContact(duplicate.id, { skipAudit: true });

      // Mark matching health issues as MERGED
      for (const issue of state.dataHealthIssues) {
        if (
          (issue.primaryEntityId === primary.id && issue.duplicateEntityId === duplicate.id) ||
          (issue.primaryEntityId === duplicate.id && issue.duplicateEntityId === primary.id)
        ) {
          issue.status = 'MERGED';
          issue.resolvedAt = new Date().toISOString();
        }
      }

      // Record audit timeline event
      const auditEvent = repo.createTimelineEvent({
        type: 'HEALTH_ALERT',
        title: `Merge inteligente concluído: ${duplicate.firstName} ${duplicate.lastName} -> ${updatedPrimary.firstName} ${updatedPrimary.lastName}`,
        body: `Histórico unificado sem perda de dados (${timelineEventsMoved} evento(s) e ${dealsMoved} negócio(s) preservados).`,
        contactId: updatedPrimary.id,
        companyId: updatedPrimary.companyId,
        metadata: {
          mergedFromId: duplicate.id,
          mergedFromEmail: duplicate.email,
          timelineEventsMoved,
          dealsMoved,
        },
        actor: 'Motor Data Health',
      });

      return {
        success: true,
        entityType: 'CONTACT',
        primaryId: updatedPrimary.id,
        removedDuplicateId: duplicate.id,
        mergedRecord: updatedPrimary,
        timelineEventsMoved,
        dealsMoved,
        contactsMoved: 0,
        auditEvent,
        mergePlanUsed: plan,
      };
    }

    // COMPANY MERGE
    const requestedPrimary = repo.getCompanyByExactId(params.primaryId);
    const requestedDuplicate = repo.getCompanyByExactId(params.duplicateId);
    if (!requestedPrimary || !requestedDuplicate) {
      throw new Error(`Empresa primária (${params.primaryId}) ou duplicada (${params.duplicateId}) não encontrada.`);
    }
    // Decisão 15/12 (2): fica sempre a empresa ligada ao ERP; Seta, CNPJs distintos e dois
    // clientes diferentes do ERP são bloqueados. A mensagem de CNPJ mantém o "Bloqueio Fiscal".
    let oriented: ReturnType<typeof orientCompanyMerge>;
    if (params.manualSelection) {
      // Modal do orçamento (Marcéllo 16/12): "Eu escolho o que juntar, o sistema somente sugere".
      oriented = orientManualCompanyMerge(requestedPrimary, requestedDuplicate, Boolean(params.confirmDifferentCnpj));
    } else {
      oriented = orientCompanyMerge(requestedPrimary, requestedDuplicate);
    }
    if (!oriented.ok) {
      if (oriented.block.code === 'CONFLICTING_CNPJ_MERGE_BLOCKED') {
        throw new Error(
          `Bloqueio Fiscal: Empresas com CNPJs diferentes (${requestedPrimary.cnpj} vs ${requestedDuplicate.cnpj}) não podem ser unificadas (cada CNPJ possui personalidade jurídica e faturamento próprios).`
        );
      }
      throw new CompanyMergeBlockedError(oriented.block);
    }
    const primaryComp = oriented.keep;
    const duplicateComp = oriented.merge;
    if (
      haveConflictingCnpjs(primaryComp.cnpj, duplicateComp.cnpj) &&
      !(params.manualSelection && params.confirmDifferentCnpj)
    ) {
      throw new Error(
        `Bloqueio Fiscal: Empresas com CNPJs diferentes (${primaryComp.cnpj} vs ${duplicateComp.cnpj}) não podem ser unificadas (cada CNPJ possui personalidade jurídica e faturamento próprios).`
      );
    }
    const missingCnpjBlock = getCompanyMergeBlock(primaryComp.cnpj, duplicateComp.cnpj);
    // Mescla manual de/para: a escolha no modal já é a confirmação explícita (inclusive sem CNPJ).
    if (
      missingCnpjBlock &&
      !params.confirmMissingCnpj &&
      !(params.manualSelection && missingCnpjBlock.code === 'MISSING_CNPJ_MERGE_BLOCKED')
    ) {
      // Sem CNPJ em algum lado: merge só MANUAL e com confirmação explícita (confirmMissingCnpj)
      throw new Error(missingCnpjBlock.reason);
    }

    const keptBefore = structuredClone(primaryComp);
    const mergedBefore = structuredClone(duplicateComp);
    const baseBefore = { kept: getCompanyBase(primaryComp), merged: getCompanyBase(duplicateComp) };
    const suggestion = params.suggestion ?? scoreCompanyPair(primaryComp, duplicateComp, state.contacts);

    const plan = buildCompanyMergePlan(
      primaryComp,
      duplicateComp,
      ['Merge inteligente de empresas executado'],
      98,
      state.contacts,
      state.deals,
      state.timelineEvents
    );

    const finalFields = {
      ...plan.mergedFields,
      ...(params.fieldOverrides || {}),
    } as Partial<Company>;

    // Reaponta tudo que aponta para a duplicada (CRM + ERP), guardando os ids para o desfazer.
    const { moved, assocBefore } = repointCompanyReferences(state, duplicateComp.id, primaryComp.id);
    const timelineEventsMoved = moved.timelineEvents.length;
    const dealsMoved = moved.deals.length;
    const contactsMoved = moved.contacts.length;

    const updatedCompany = repo.updateCompany(primaryComp.id, finalFields);
    if (!updatedCompany) {
      throw new Error('Falha ao atualizar empresa primária durante o merge.');
    }

    // Decisão 15/12 (5): a duplicada é arquivada como alias da principal (nunca apagada).
    const mergeId = `CMERGE-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    repo.archiveCompanyAsAlias(duplicateComp.id, primaryComp.id, mergeId);
    const origin: CrmCompanyMergeOrigin =
      params.origin || (params.source === 'AUTO_CLEAN' ? 'AUTO_CLEAN' : 'API');
    const snapshot: CrmCompanyMergeSnapshot = {
      id: mergeId,
      status: 'ACTIVE',
      mergedAt: new Date().toISOString(),
      actorName: params.actor?.name || 'Sistema STI-hub',
      actorEmail: params.actor?.email || null,
      origin,
      keptId: primaryComp.id,
      mergedId: duplicateComp.id,
      swapped: oriented.swapped,
      keptBefore,
      mergedBefore,
      keptAfter: structuredClone(updatedCompany),
      moved,
      assocBefore,
      baseBefore,
      suggestion,
    };
    repo.appendCompanyMergeSnapshot(snapshot);
    const movedCounts = countMoved(moved);
    this.pendingMergeAudit = {
      primaryName: primaryComp.name,
      duplicateName: duplicateComp.name,
      primaryCnpj: primaryComp.cnpj || null,
      duplicateCnpj: duplicateComp.cnpj || null,
      requestedPrimaryId: params.primaryId,
      requestedDuplicateId: params.duplicateId,
      swapped: oriented.swapped,
      mergeId,
      origin,
      baseBefore,
      baseAfter: getCompanyBase(updatedCompany),
      movedCounts,
      suggestion,
      ...(params.manualSelection
        ? {
            manualSelection: true,
            sourceCnpjs: [
              { companyId: primaryComp.id, cnpj: primaryComp.cnpj || null },
              { companyId: duplicateComp.id, cnpj: duplicateComp.cnpj || null },
            ],
            differentCnpjs: haveConflictingCnpjs(primaryComp.cnpj, duplicateComp.cnpj),
            confirmDifferentCnpj: Boolean(params.confirmDifferentCnpj),
            resultCnpj: updatedCompany.cnpj || null,
          }
        : {}),
      changes: companyFieldChanges(keptBefore, updatedCompany),
    };

    for (const issue of state.dataHealthIssues) {
      if (
        (issue.primaryEntityId === primaryComp.id && issue.duplicateEntityId === duplicateComp.id) ||
        (issue.primaryEntityId === duplicateComp.id && issue.duplicateEntityId === primaryComp.id)
      ) {
        issue.status = 'MERGED';
        issue.resolvedAt = new Date().toISOString();
      }
    }

    const auditEvent = repo.createTimelineEvent({
      type: 'HEALTH_ALERT',
      title: `Merge de empresas concluído: ${duplicateComp.name} -> ${updatedCompany.name}`,
      body: `Unificados ${contactsMoved} contato(s), ${dealsMoved} negócio(s) e ${timelineEventsMoved} evento(s) de timeline.`,
      companyId: updatedCompany.id,
      metadata: {
        mergedFromId: duplicateComp.id,
        mergeId,
        contactsMoved,
        dealsMoved,
        timelineEventsMoved,
      },
      actor: params.actor?.name || 'Motor Data Health',
    });

    return {
      success: true,
      entityType: 'COMPANY',
      primaryId: updatedCompany.id,
      removedDuplicateId: duplicateComp.id,
      mergedRecord: updatedCompany,
      timelineEventsMoved,
      dealsMoved,
      contactsMoved,
      auditEvent,
      mergePlanUsed: plan,
      mergeId,
      swapped: oriented.swapped,
      movedCounts,
    };
  }

  /**
   * Higienização automática em lote:
   * - Unifica duplicados de contatos e empresas com confiança >= minConfidence (padrão 80)
   * - Padroniza telefones E.164 e domínios corporativos
   * - Enriquece contatos corporativos incompletos
   */
  /**
   * Empresas que o Auto-Clean pode unificar (mesma detecção e corte de confiança), para o modo
   * tabela carregar antes as propostas delas (CISO 15/12, médio 2: reapontar erp_proposals).
   */
  autoCleanCompanyCandidateIds(repo: CrmRepository, minConfidence = 80): string[] {
    const ids = new Set<string>();
    for (const pair of detectDuplicateCompanies(repo.listCompanies(), repo.listContacts(), repo.listDeals(), repo.listTimelineEvents())) {
      if (pair.confidenceScore < minConfidence) continue;
      ids.add(pair.primary.id);
      ids.add(pair.duplicate.id);
    }
    return Array.from(ids);
  }

  autoCleanDatabase(
    repo: CrmRepository,
    options: { minConfidence?: number; autoEnrich?: boolean; actor?: CrmAuditActor } = {}
  ): AutoCleanResult {
    const minConfidence = options.minConfidence ?? 80;
    const autoEnrich = options.autoEnrich !== false;
    const auditActor = options.actor;
    // Snapshot para auditar (antes/depois) tudo que a higienização alterar
    const snapshotBefore = new Map<string, Record<string, unknown>>();
    for (const c of repo.listContacts()) snapshotBefore.set(`CONTACT:${c.id}`, JSON.parse(JSON.stringify(c)));
    for (const c of repo.listCompanies()) snapshotBefore.set(`COMPANY:${c.id}`, JSON.parse(JSON.stringify(c)));

    const beforeReport = this.generateHealthSummary(repo);
    const mergeResults: MergeExecutionResult[] = [];
    let contactsMerged = 0;
    let companiesMerged = 0;
    let recordsNormalized = 0;
    let recordsEnriched = 0;

    // 1. Auto-merge high-confidence company duplicates first
    const companyDups = detectDuplicateCompanies(
      repo.listCompanies(),
      repo.listContacts(),
      repo.listDeals(),
      repo.listTimelineEvents()
    );
    const mergedCompanyIds = new Set<string>();
    for (const pair of companyDups) {
      // REGRA FISCAL: revalida com o estado atual (um merge anterior pode ter preenchido o CNPJ do primário)
      // Id exato: um alias (empresa já arquivada num merge anterior) não conta como existente.
      const currentPrimary = repo.getCompanyByExactId(pair.primary.id);
      const currentDuplicate = repo.getCompanyByExactId(pair.duplicate.id);
      if (
        !currentPrimary ||
        !currentDuplicate ||
        getCompanyMergeBlock(currentPrimary.cnpj, currentDuplicate.cnpj) !== null
      ) {
        continue;
      }
      if (
        pair.confidenceScore >= minConfidence &&
        !mergedCompanyIds.has(pair.primary.id) &&
        !mergedCompanyIds.has(pair.duplicate.id)
      ) {
        let res: MergeExecutionResult;
        try {
          res = this.mergeRecords(repo, {
            entityType: 'COMPANY',
            primaryId: pair.primary.id,
            duplicateId: pair.duplicate.id,
            actor: auditActor,
            source: 'AUTO_CLEAN',
            origin: 'AUTO_CLEAN',
          });
        } catch (err) {
          // Base principal (15/12): Seta e dois clientes diferentes do ERP nunca se juntam; o par fica.
          if (err instanceof CompanyMergeBlockedError) continue;
          throw err;
        }
        mergeResults.push(res);
        // A que fica pode ter sido invertida (fica a ligada ao ERP): marca a que foi arquivada.
        mergedCompanyIds.add(res.removedDuplicateId);
        companiesMerged++;
      }
    }

    // 2. Auto-merge high-confidence contact duplicates
    const contactDups = detectDuplicateContacts(
      repo.listContacts(),
      repo.listDeals(),
      repo.listTimelineEvents()
    );
    const mergedContactIds = new Set<string>();
    for (const pair of contactDups) {
      if (
        pair.confidenceScore >= minConfidence &&
        !mergedContactIds.has(pair.primary.id) &&
        !mergedContactIds.has(pair.duplicate.id)
      ) {
        const res = this.mergeRecords(repo, {
          entityType: 'CONTACT',
          primaryId: pair.primary.id,
          duplicateId: pair.duplicate.id,
          actor: auditActor,
          source: 'AUTO_CLEAN',
        });
        mergeResults.push(res);
        mergedContactIds.add(pair.duplicate.id);
        contactsMerged++;
      }
    }

    // 3. Normalize phones & domains + enrich incomplete corporate contacts
    for (const contact of repo.listContacts()) {
      let changed = false;
      if (contact.phone) {
        const pVal = normalizeAndValidatePhone(contact.phone);
        if (pVal.isValid && pVal.formatted && contact.phone !== pVal.formatted) {
          repo.updateContact(contact.id, {
            phone: pVal.formatted,
            normalizedPhone: pVal.e164,
            isValidPhone: true,
          });
          changed = true;
        }
      }

      if (autoEnrich && contact.completenessScore < 85) {
        const enr = this.enrichmentService.enrichContactRecord(
          contact,
          repo.listCompanies(),
          repo.listDeals(),
          repo.listTimelineEvents()
        );
        if (enr.isNewCompany && enr.matchedOrCreatedCompany) {
          repo.createCompany(enr.matchedOrCreatedCompany);
        } else if (enr.matchedOrCreatedCompany && enr.companyFieldsUpdated.length > 0) {
          repo.updateCompany(enr.matchedOrCreatedCompany.id, enr.matchedOrCreatedCompany);
        }
        if (enr.fieldsUpdated.length > 0) {
          repo.updateContact(contact.id, enr.contact);
          recordsEnriched++;
        }
      }

      if (changed) recordsNormalized++;
    }

    for (const company of repo.listCompanies()) {
      if (company.domain) {
        const dVal = normalizeCorporateDomain(company.domain);
        if (dVal.isValid && dVal.domain && company.domain !== dVal.domain) {
          repo.updateCompany(company.id, { domain: dVal.domain });
          recordsNormalized++;
        }
      }
    }

    // Auditoria: um CLEANUP por registro alterado (campos antes/depois); merges já auditados acima
    try {
      const after: Array<['CONTACT' | 'COMPANY', Record<string, unknown>]> = [
        ...repo.listContacts().map((c) => ['CONTACT', c as unknown as Record<string, unknown>] as ['CONTACT', Record<string, unknown>]),
        ...repo.listCompanies().map((c) => ['COMPANY', c as unknown as Record<string, unknown>] as ['COMPANY', Record<string, unknown>]),
      ];
      for (const [type, rec] of after) {
        const id = String(rec.id);
        const before = snapshotBefore.get(`${type}:${id}`);
        const changes = diffRecordFields(before || {}, rec);
        if (!before || changes.length === 0) continue;
        repo.appendCrmRecordAudit({
          actorName: auditActor?.name || 'Sistema STI-hub',
          actorEmail: auditActor?.email || null,
          action: 'CLEANUP',
          entityType: type,
          entityId: id,
          entityLabel: type === 'COMPANY' ? String(rec.name || '') : contactLabel(rec as never),
          changes,
          details: 'Higienização automática (Auto-Clean): padronização/enriquecimento.',
          source: 'AUTO_CLEAN',
        });
      }
    } catch {
      // auditoria nunca derruba a higienização
    }

    const afterReport = this.generateHealthSummary(repo);

    return {
      previousHealthScore: beforeReport.globalHealthScore,
      newHealthScore: afterReport.globalHealthScore,
      contactsMerged,
      companiesMerged,
      recordsNormalized,
      recordsEnriched,
      mergeResults,
      summary: afterReport,
    };
  }
}

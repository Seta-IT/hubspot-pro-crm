'use client';

import { Building2, Copy, ExternalLink } from 'lucide-react';
import { displayContactEmail } from '../../modules/data-health/invented-contact-email';
import { formatBRL } from './ui-helpers';
import {
  companyDomain,
  companyDomainHref,
  contactDisplayName,
  dealStageLabel,
  displayCompanyPhone,
  displayContactPhone,
  firstRealEmail,
  formatAssocDate,
  type AssocCompanyLike,
  type AssocContactLike,
  type AssocDealLike,
} from '../lib/assoc-record-card';

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function CopyButton({
  value,
  title,
  testId,
  onCopied,
  successMessage,
}: {
  value: string;
  title: string;
  testId: string;
  onCopied?: (message: string) => void;
  successMessage: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      title={title}
      className="p-0.5 rounded border border-slate-200 text-slate-500 cursor-pointer hover:bg-slate-50 shrink-0"
      onClick={async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const ok = await copyToClipboard(value);
        onCopied?.(ok ? successMessage : 'Não foi possível copiar.');
      }}
    >
      <Copy className="w-3 h-3" />
    </button>
  );
}

function RecordName({
  label,
  clickable,
  onOpen,
  testId,
}: {
  label: string;
  clickable: boolean;
  onOpen?: () => void;
  testId: string;
}) {
  if (clickable && onOpen) {
    return (
      <button
        type="button"
        data-testid={testId}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onOpen();
        }}
        className="block max-w-full font-semibold text-sky-700 hover:underline text-left break-words line-clamp-2 cursor-pointer"
        title={`Abrir ${label}`}
      >
        {label}
      </button>
    );
  }
  return (
    <span data-testid={testId} className="block max-w-full font-semibold text-slate-900 break-words line-clamp-2" title={label}>
      {label}
    </span>
  );
}

type CommonProps = {
  canOpen?: boolean;
  onCopied?: (message: string) => void;
};

export type AssocRecordCardProps = CommonProps &
  (
    | {
        kind: 'contact';
        contact: AssocContactLike;
        onOpen?: (id: string) => void;
        onEmail?: (email: string, contact: AssocContactLike) => void;
        canSendEmail?: boolean;
      }
    | {
        kind: 'company';
        company: AssocCompanyLike;
        onOpen?: (id: string) => void;
        isPrimary?: boolean;
      }
    | {
        kind: 'deal';
        deal: AssocDealLike;
        onOpen?: (id: string) => void;
      }
  );

export default function AssocRecordCard(props: AssocRecordCardProps) {
  if (props.kind === 'contact') {
    const { contact, onOpen, onEmail, canSendEmail = false, canOpen = false, onCopied } = props;
    const name = contactDisplayName(contact);
    const email = firstRealEmail(contact.email);
    const emailLabel = displayContactEmail(contact.email);
    const phone = displayContactPhone(contact);
    const openName = Boolean(canOpen && onOpen);
    const openEmail = Boolean(canSendEmail && onEmail && email);
    return (
      <div className="text-xs space-y-1 min-w-0" data-testid="assoc-card-contact" data-assoc-id={contact.id}>
        <RecordName label={name} clickable={openName} onOpen={() => onOpen?.(contact.id)} testId="assoc-card-name" />
        {contact.jobTitle ? (
          <div className="text-slate-600" data-testid="assoc-card-job">
            {contact.jobTitle}
          </div>
        ) : null}
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-slate-500 shrink-0">E-mail:</span>
          {openEmail ? (
            <button
              type="button"
              data-testid="assoc-card-email"
              title="Enviar e-mail"
              className="text-sky-700 font-semibold hover:underline break-all text-left cursor-pointer"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onEmail?.(email, contact);
              }}
            >
              {email}
            </button>
          ) : (
            <div className="text-slate-600 font-semibold break-all" data-testid="assoc-card-email">
              {emailLabel}
            </div>
          )}
          {email ? (
            <CopyButton
              value={email}
              title="Copiar e-mail"
              testId="assoc-card-copy-email"
              onCopied={onCopied}
              successMessage="E-mail copiado."
            />
          ) : null}
        </div>
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-slate-500 shrink-0">Telefone:</span>
          <span className="text-slate-700 font-semibold truncate" data-testid="assoc-card-phone">
            {phone}
          </span>
          {phone && phone !== '--' ? (
            <CopyButton value={phone} title="Copiar telefone" testId="assoc-card-copy-phone" onCopied={onCopied} successMessage="Telefone copiado." />
          ) : null}
        </div>
      </div>
    );
  }

  if (props.kind === 'company') {
    const { company, onOpen, canOpen = false, isPrimary = false, onCopied } = props;
    const domain = companyDomain(company);
    const domainHref = companyDomainHref(company);
    const phone = displayCompanyPhone(company);
    const openName = Boolean(canOpen && onOpen);
    return (
      <div className="text-xs space-y-1" data-testid="assoc-card-company" data-assoc-id={company.id}>
        <div className="flex items-start gap-2">
          <span className="w-7 h-7 rounded-md bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
            <Building2 className="w-3.5 h-3.5 text-slate-500" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <RecordName
                label={company.name}
                clickable={openName}
                onOpen={() => onOpen?.(company.id)}
                testId="assoc-card-name"
              />
              {isPrimary ? (
                <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[9px] font-semibold">
                  Principal
                </span>
              ) : null}
            </div>
            <div className="mt-1">
              <div className="text-[10px] font-semibold text-slate-400">Nome de domínio</div>
              {domainHref ? (
                <div className="flex items-center gap-1.5">
                  <a
                    href={domainHref}
                    target="_blank"
                    rel="noreferrer"
                    data-testid="assoc-card-domain"
                    className="inline-flex items-center gap-1 text-sky-700 font-semibold hover:underline break-all"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {domain} <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                  <CopyButton
                    value={domain}
                    title="Copiar domínio"
                    testId="assoc-card-copy-domain"
                    onCopied={onCopied}
                    successMessage="Domínio copiado."
                  />
                </div>
              ) : (
                <div className="font-semibold text-slate-500" data-testid="assoc-card-domain">
                  --
                </div>
              )}
            </div>
            <div className="mt-1">
              <div className="text-[10px] font-semibold text-slate-400">Telefone</div>
              <div className="font-semibold text-slate-700" data-testid="assoc-card-phone">
                {phone}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const { deal, onOpen, canOpen = false } = props;
  const openName = Boolean(canOpen && onOpen);
  const closeDate = formatAssocDate(deal.expectedCloseDate);
  const stage = dealStageLabel(deal);
  return (
    <div className="text-xs space-y-1 rounded-lg border border-slate-200 bg-white p-3 shadow-sm min-w-0 overflow-hidden" data-testid="assoc-card-deal" data-assoc-id={deal.id}>
      <RecordName label={deal.title} clickable={openName} onOpen={() => onOpen?.(deal.id)} testId="assoc-card-name" />
      <div className="text-slate-500">
        Valor: <span className="font-semibold text-slate-700" data-testid="assoc-card-deal-value">{formatBRL(deal.value)}</span>
      </div>
      <div className="text-slate-500">
        Data de fechamento: <span className="font-semibold text-slate-700" data-testid="assoc-card-deal-close">{closeDate}</span>
      </div>
      <div className="text-slate-500">
        Etapa do negócio: <span className="font-semibold text-slate-700" data-testid="assoc-card-deal-stage">{stage}</span>
      </div>
    </div>
  );
}

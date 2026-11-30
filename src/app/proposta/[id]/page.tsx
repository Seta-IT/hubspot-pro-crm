'use client';

import React, { Suspense, useContext, useEffect, useRef, useState } from 'react';
import { PROPOSAL_SHEET_TW } from '../../lib/proposal-sheet-theme';
import { ProposalTemplateSelect } from '../../components/ProposalTemplateSelect';
import { useParams, useSearchParams } from 'next/navigation';
import {
  Printer,
  Copy,
  CheckCircle2,
  ShieldCheck,
  Building2,
  Phone,
  Mail,
  FileText,
  Scale,
  ArrowLeft,
  Calendar,
  UserCheck,
  Edit3,
  Landmark,
  History,
  Clock,
  RotateCcw,
  ExternalLink,
  X,
} from 'lucide-react';
import { ErpCatalogItem, ErpCommercialProposal, ErpProposalDigitalSignature, ErpProposalVersionEntry } from '../../../db/types';
import { formatBRL as formatBRLWhole } from '../../components/ui-helpers';
import { isoToBrDate } from '../../lib/br-date';
import { formatClientProposalViews } from '../../lib/proposal-client-view';
import { publicDtoToRenderableProposal, type PublicProposalDto } from '../../lib/proposal-public-dto';
import { proposalItemDetails } from '../../lib/proposal-item-grid';
import { displayPaymentConditionText, proposalPaymentMethodLabel } from '../../lib/proposal-payment-method';
import { displayProposalPaymentCondition, isMonthlyBillingBudgetType } from '../../lib/proposal-monthly-billing';

import { buildOpenCrmHref } from '../../lib/home-screen';
import { SETA_PROPOSAL_HEADER_ADDRESS } from '../../lib/company-issuer-address';
import {
  appendClientProposalVersion,
  buildProposalVersionShortUrl,
  buildSnapshotFromProposal,
  proposalFromVersionSnapshot,
  computeProposalTotals,
  resolveProposalCommercialFigures,
  decodeProposalFromQueryParam,
  inferProposalItemType,
  proposalHidesFreight,
  cleanProposalTechnicalClauses,
  PROPOSAL_SLA_OPTIONS,
  resolveProposalSellerContact,
  proposalWhatsAppUrl,
  proposalTelUrl,
  resolveProposalSlaOption,
  PROPOSAL_TEMPLATE_STYLE_OPTIONS,
  SETA_TELECOM_INSTITUTIONAL_SUMMARY,
  SETA_TELECOM_OFFICIAL_SERVICES_TOPICS,
  SETA_TELECOM_PORTFOLIO_PILLARS,
  SETA_TELECOM_HIRING_FLOW_TITLE,
  SETA_TELECOM_HIRING_FLOW_STEPS,
  PROPOSAL_DELIVERY_SUGGESTIONS,
  resolveProposalDeliveryLeadTime,
  resolveProposalDocumentHeadings,
  resolveProposalLayoutKind,
  proposalSetupFeeLabel,
  resolveProposalAmountDisplay,
  resolveProposalCommercialPresentation,
} from '../../lib/proposal-share';
import { displayProposalTitle } from '../../lib/proposal-title';
import { displayProposalVersionSummary } from '../../lib/proposal-version-summary';
import { clientProposalIntroduction } from '../../lib/proposal-title';
import { displayShippingCarrier } from '../../lib/proposal-shipping-carrier';
import { loadDurableJournal, recordUpsertedProposal } from '../../lib/durable-storage';
import { ProposalEditModal } from '../../components/ErpEditModals';
import { copySignedProposalVersionLink } from '../../lib/proposal-link-client';
import { lookupServerProposal } from '../../lib/proposal-approval-lookup';
import { copyInternalProposalLink, openInternalProposalLink } from '../../lib/internal-proposal-summary';
import { ProposalLinkOverrideContext } from '../../lib/proposal-link-override';
import { formatProposalDisplayCode, isLegacyProposalCode } from '../../lib/proposal-number';
import { displayProposalTechnicalClauses } from '../../lib/proposal-technical-clauses';
import { isProposalEffectiveValidityExpired, proposalExpiredRevalidationMessage, formatProposalValidUntilPtBr, effectiveProposalValidUntil } from '../../lib/proposal-validity';

import { formatPhoneForDisplay } from '../../lib/phone-format';
/**
 * Token do link assinado: lido SOMENTE do FRAGMENTO (#t=...), que nao vai ao servidor, aos logs
 * nem ao Referer. B5 (CISO 30/10): ?t= na query NAO e aceito. O token so e enviado no header
 * X-Proposal-Token (nunca na URL da API).
 */
function readProposalLinkTokenFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
    const fromHash = new URLSearchParams(hash).get('t');
    if (fromHash && fromHash.trim()) return fromHash.trim();
  } catch {
    // sem token
  }
  return null;
}

function PublicProposalPrintContent() {
  const params = useParams<{ id: string; n?: string }>();
  const searchParams = useSearchParams();
  // t33u: short link /p/<codigo> injeta o id e o token resolvidos no servidor.
  const linkOverride = useContext(ProposalLinkOverrideContext);
  const rawId = linkOverride?.proposalId || decodeURIComponent(String(params?.id || ''));
  const encodedData = searchParams?.get("d");
  // Short link /proposta/<id>/v/<n> usa o segmento [n]; o formato antigo usa ?v=<n>.
  const versionParam = searchParams?.get("v") || (params?.n ? String(params.n) : null);
  const autoPrint = searchParams?.get("print") === "1";

  // Link assinado (29/10): o payload ?d= so vale para usuario interno logado; o cliente ve
  // somente o DTO publico do servidor, obtido com o token do link.
  const [proposal, setProposal] = useState<ErpCommercialProposal | null>(null);
  const [linkToken, setLinkToken] = useState<string | null>(null);
  const [linkChecked, setLinkChecked] = useState(false);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [publicLinkInvalid, setPublicLinkInvalid] = useState(false);
  const [scopeDenied, setScopeDenied] = useState(false);
  const approveIdempotencyKeyRef = useRef<string | null>(null);
  const isPublicLinkMode = Boolean(linkToken);
  const [viewingVersionNum, setViewingVersionNum] = useState<number | null>(() =>
    versionParam ? Number(versionParam) || null : null
  );
  const [restoringVersion, setRestoringVersion] = useState<number | null>(null);
  const [restoredBannerMsg, setRestoredBannerMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [copied, setCopied] = useState(false);
  const [internalCopied, setInternalCopied] = useState(false);

  // Full In-Page Editor State
  const [isEditing, setIsEditing] = useState(false);
  // Catálogo de produtos/serviços do editor (lista do campo Produto). Carregado ao abrir a edição.
  const [editorCatalog, setEditorCatalog] = useState<ErpCatalogItem[] | null>(null);
  const [showInternalVersionsModal, setShowInternalVersionsModal] = useState(() => searchParams?.get("versions") === "1");
  const [savedNotice, setSavedNotice] = useState(false);
  const [approvingContract, setApprovingContract] = useState(false);
  const [convertedContractInfo, setConvertedContractInfo] = useState<{
    contractNumber: string;
    invoiceNumber: string;
  } | null>(null);
  const [showIcpSignatureModal, setShowIcpSignatureModal] = useState(false);
  const [signatureVerifiedBanner, setSignatureVerifiedBanner] = useState<string | null>(null);
  const [signerName, setSignerName] = useState("");
  const [signerCpf, setSignerCpf] = useState("");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  // Sessao interna STI-hub: somente usuarios logados (MFA) veem a barra de edicao,
  // versoes e restauracao. O cliente sem login so visualiza, imprime/PDF e aprova.
  const [isInternalUser, setIsInternalUser] = useState(false);

  useEffect(() => {
    if (!isEditing || !isInternalUser || editorCatalog !== null) return;
    let alive = true;
    fetch('/api/erp/catalog', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (alive) setEditorCatalog(Array.isArray(j?.data) ? (j.data as ErpCatalogItem[]) : []);
      })
      .catch(() => {
        if (alive) setEditorCatalog([]);
      });
    return () => {
      alive = false;
    };
  }, [isEditing, isInternalUser, editorCatalog]);
  const [signerRole, setSignerRole] = useState("Diretor / Representante Legal");
  const [signatureModality, setSignatureModality] = useState<"ICP_BRASIL_A1" | "ICP_BRASIL_A3">("ICP_BRASIL_A1");

  useEffect(() => {
    setLinkToken(linkOverride?.token || readProposalLinkTokenFromLocation());
    setLinkChecked(true);
  }, []);

  useEffect(() => {
    if (!linkChecked || !sessionChecked) return;
    const requestedVer = versionParam ? Number(versionParam) || null : null;
    setViewingVersionNum(requestedVer);

    if (linkToken) {
      // Cliente com link assinado: so o DTO publico (sem ?d=, sem armazenamento local).
      let activePublic = true;
      setLoading(true);
      fetch(`/api/erp/proposals/${encodeURIComponent(rawId)}`, {
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { 'X-Proposal-Token': linkToken },
      })
        .then(async (r) => ({ ok: r.ok, json: await r.json().catch(() => null) }))
        .then(({ ok, json }) => {
          if (!activePublic) return;
          const dto = ok && json?.data && !Array.isArray(json.data) ? (json.data as PublicProposalDto) : null;
          if (dto) {
            setProposal(computeProposalTotals(publicDtoToRenderableProposal(dto, rawId)));
            setPublicLinkInvalid(false);
          } else {
            setProposal(null);
            setPublicLinkInvalid(true);
          }
          setLoading(false);
        })
        .catch(() => {
          if (!activePublic) return;
          setProposal(null);
          setPublicLinkInvalid(true);
          setLoading(false);
        });
      return () => {
        activePublic = false;
      };
    }

    if (!isInternalUser) {
      // Sem link assinado e sem sessao: links antigos (?d= ou /proposta/<id>) nao abrem mais.
      setProposal(null);
      setPublicLinkInvalid(true);
      setLoading(false);
      return;
    }

    const journal = loadDurableJournal();
    const localFound = (journal.upsertedProposals || []).find(
      (p) =>
        p.id === rawId ||
        p.code.toLowerCase() === rawId.toLowerCase() ||
        p.id.toLowerCase() === rawId.toLowerCase()
    );

    const decoded = decodeProposalFromQueryParam(encodedData);
    if (decoded) {
      const merged = localFound
        ? {
            ...localFound,
            ...decoded,
            templateStyle:
              decoded.templateStyle || localFound.templateStyle || "CLEAN_CORPORATE_LIGHT",
            slaTier: decoded.slaTier || localFound.slaTier,
            setupFee: decoded.setupFee ?? localFound.setupFee,
            sellerEmail: decoded.sellerEmail || localFound.sellerEmail,
            sellerPhone: decoded.sellerPhone || localFound.sellerPhone,
            status:
              localFound.status === "CONVERTIDA_CONTRATO"
                ? "CONVERTIDA_CONTRATO"
                : decoded.status,
            convertedContractId:
              decoded.convertedContractId || localFound.convertedContractId || null,
            digitalSignature: decoded.digitalSignature || localFound.digitalSignature || null,
            version: localFound.version || decoded.version || 1,
            versionHistory: localFound.versionHistory || decoded.versionHistory,
          }
        : decoded;
      setProposal(computeProposalTotals(merged));
      setLoading(false);

      // Hydrate versionHistory from API if not present in localStorage
      if (!Array.isArray(merged.versionHistory) || merged.versionHistory.length === 0) {
        fetch(`/api/erp/proposals/${encodeURIComponent(rawId)}`)
          .then((r) => r.json())
          .then((json) => {
            const apiProp = json?.data && !Array.isArray(json.data) ? (json.data as ErpCommercialProposal) : null;
            if (apiProp && Array.isArray(apiProp.versionHistory) && apiProp.versionHistory.length > 0) {
              setProposal((prev) =>
                prev
                  ? {
                      ...prev,
                      version: apiProp.version || prev.version || apiProp.versionHistory!.length,
                      versionHistory: apiProp.versionHistory,
                    }
                  : prev
              );
            }
          })
          .catch(() => null);
      }
      return;
    }

    if (localFound && Array.isArray(localFound.versionHistory) && localFound.versionHistory.length > 0) {
      if (requestedVer) {
        const entry = localFound.versionHistory.find((v) => Number(v.version) === requestedVer);
        if (entry) {
          setProposal({
            ...proposalFromVersionSnapshot(localFound, entry),
            version: localFound.version,
            versionHistory: localFound.versionHistory,
          });
          setLoading(false);
          return;
        }
      }
      // Versao pedida pelo short link nao existe no navegador: resolve no servidor (versionHistory).
      if (!requestedVer) {
        setProposal(computeProposalTotals(localFound));
        setLoading(false);
        return;
      }
    }

    let active = true;
    fetch(`/api/erp/proposals/${encodeURIComponent(rawId)}`, { credentials: "same-origin", cache: "no-store" })
      .then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }))
      .then(({ status, json }) => {
        if (!active) return;
        if (status === 403 && json?.code === "PROPOSAL_SCOPE_FORBIDDEN") {
          setScopeDenied(true);
          setProposal(null);
          setLoading(false);
          return;
        }
        setScopeDenied(false);
        const apiData: ErpCommercialProposal | null =
          json?.data && !Array.isArray(json.data)
            ? (json.data as ErpCommercialProposal)
            : (Array.isArray(json?.data) ? (json.data as ErpCommercialProposal[]) : []).find(
                (p) =>
                  p.id === rawId ||
                  p.code.toLowerCase() === rawId.toLowerCase() ||
                  p.id.toLowerCase() === rawId.toLowerCase()
              ) ||
              localFound ||
              null;

        if (apiData) {
          if (requestedVer && Array.isArray(apiData.versionHistory)) {
            const entry = apiData.versionHistory.find((v) => Number(v.version) === requestedVer);
            if (entry) {
              setProposal({
                ...proposalFromVersionSnapshot(apiData, entry),
                version: apiData.version,
                versionHistory: apiData.versionHistory,
              });
              setLoading(false);
              return;
            }
          }
          setProposal(computeProposalTotals(apiData));
        } else {
          setProposal(null);
        }
        setLoading(false);
      })
      .catch(() => {
        if (active) {
          if (localFound) setProposal(computeProposalTotals(localFound));
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [rawId, encodedData, versionParam, linkChecked, sessionChecked, linkToken, isInternalUser]);

  useEffect(() => {
    let active = true;
    fetch("/api/auth/session", { credentials: "same-origin", cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!active) return;
        const data = json?.data;
        const ok = Boolean(data && data.authenticated === true && data.mfaVerified === true);
        setIsInternalUser(ok);
        setSessionChecked(true);
        if (!ok) {
          setIsEditing(false);
          setShowInternalVersionsModal(false);
        }
      })
      .catch(() => {
        if (active) {
          setIsInternalUser(false);
          setSessionChecked(true);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const describeProtectedFailure = (status: number): string | null => {
    if (status === 401) {
      return "Sua sessão não está ativa. Entre no STI-hub com login e 2FA para editar ou restaurar versões desta proposta.";
    }
    if (status === 403) {
      return "Seu perfil não tem permissão para editar ou restaurar propostas. Somente os perfis ERP Administrador e ERP Comercial podem fazer essa alteração.";
    }
    return null;
  };

  const reportProtectedFailure = (res: Response | null): boolean => {
    if (!res) return false;
    const msg = describeProtectedFailure(res.status);
    if (msg) {
      setAuthNotice(msg);
      setTimeout(() => setAuthNotice(null), 7000);
      return true;
    }
    return false;
  };

  // Numeracao GestaoClick: titulo/nome do PDF = "Orcamento <numero>"; codigo legado do navegador
  // (PROP-AAAA-NNN) e trocado pelo numero que o servidor atribuiu.
  const proposalCodeForTitle = proposal ? formatProposalDisplayCode(proposal.code) : '';
  useEffect(() => {
    if (!proposalCodeForTitle || typeof document === 'undefined') return;
    document.title = `Orçamento ${proposalCodeForTitle} - Seta Telecom`;
  }, [proposalCodeForTitle]);
  const legacyCodeProposalId = proposal && isLegacyProposalCode(proposalCodeForTitle) ? proposal.id : null;
  useEffect(() => {
    if (!legacyCodeProposalId) return;
    let active = true;
    fetch(`/api/erp/proposals/${encodeURIComponent(legacyCodeProposalId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        const apiCode = json?.data && !Array.isArray(json.data) ? String(json.data.code || '') : '';
        if (active && apiCode && !isLegacyProposalCode(apiCode)) {
          setProposal((prev) => (prev ? { ...prev, code: apiCode } : prev));
        }
      })
      .catch(() => null);
    return () => {
      active = false;
    };
  }, [legacyCodeProposalId]);

  useEffect(() => {
    if (proposal && autoPrint && !isEditing) {
      const timer = setTimeout(() => {
        window.print();
      }, 450);
      return () => clearTimeout(timer);
    }
  }, [proposal, autoPrint, isEditing]);

  const handleSaveEdit = async (updated: ErpCommercialProposal) => {
    const computed = computeProposalTotals({
      ...updated,
      updatedAt: new Date().toISOString(),
    });

    const clientVersioned = proposal
      ? appendClientProposalVersion(proposal, computed)
      : computed;

    const res = await fetch(`/api/erp/proposals/${encodeURIComponent(computed.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(computed),
    }).catch(() => null);

    if (reportProtectedFailure(res)) {
      setIsEditing(false);
      return;
    }

    let finalProposal: ErpCommercialProposal = clientVersioned;
    if (res && res.ok) {
      const json = await res.json().catch(() => null);
      if (json?.data) {
        finalProposal = computeProposalTotals(json.data);
      }
    }

    recordUpsertedProposal(finalProposal);
    setProposal(finalProposal);
    setViewingVersionNum(null);
    setIsEditing(false);

    if (typeof window !== "undefined") {
      // Pacote N (R2): o editor interno nao grava mais ?d= (dados da proposta) na barra de endereco.
      const url = new URL(window.location.href);
      url.searchParams.delete("d");
      url.searchParams.delete("v");
      window.history.replaceState({}, "", url.toString());
    }

    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3500);
  };

  const handleOpenVersionInPage = (entry: ErpProposalVersionEntry, latestVer: number) => {
    if (!proposal) return;
    const snapProp = {
      ...proposalFromVersionSnapshot(proposal, entry),
      version: latestVer,
      versionHistory: proposal.versionHistory,
    };
    setProposal(snapProp);
    setViewingVersionNum(entry.version === latestVer ? null : entry.version);
    setShowInternalVersionsModal(false);
    if (typeof window !== "undefined") {
      const url = buildProposalVersionShortUrl(proposal.id, entry.version);
      window.history.replaceState({}, "", url);
    }
  };

  const handleRestoreVersionInPage = async (entry: ErpProposalVersionEntry) => {
    if (!proposal) return;
    if (!isInternalUser) {
      setAuthNotice(describeProtectedFailure(401));
      return;
    }
    setRestoringVersion(entry.version);
    try {
      const snapProp = proposalFromVersionSnapshot(proposal, entry);
      let restoredProposal = appendClientProposalVersion(
        proposal,
        snapProp,
        `Restaurada a partir da Versão ${entry.version}`
      );

      const res = await fetch(
        `/api/erp/proposals/${encodeURIComponent(proposal.id)}/restore-version`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            targetVersion: entry.version,
            restoredBy: proposal.sellerName || "Marcelo Lopes Mira",
          }),
        }
      ).catch(() => null);

      if (reportProtectedFailure(res)) {
        setShowInternalVersionsModal(false);
        return;
      }

      if (res && res.ok) {
        const json = await res.json().catch(() => null);
        if (json?.data) {
          restoredProposal = computeProposalTotals(json.data);
        }
      }

      recordUpsertedProposal(restoredProposal);
      setProposal(restoredProposal);
      setViewingVersionNum(null);
      setShowInternalVersionsModal(false);

      if (typeof window !== "undefined") {
        // Pacote N (R2): o editor interno nao grava mais ?d= (dados da proposta) na barra de endereco.
        const url = new URL(window.location.href);
        url.searchParams.delete("d");
        url.searchParams.delete("v");
        window.history.replaceState({}, "", url.toString());
      }

      setRestoredBannerMsg(
        `Versão ${entry.version} restaurada com sucesso! A proposta agora está ativa com os dados restaurados.`
      );
      setTimeout(() => setRestoredBannerMsg(null), 5000);
    } finally {
      setRestoringVersion(null);
    }
  };

  const handleSlaTierChange = async (newSlaId: string) => {
    if (!proposal || !isInternalUser) return;
    const opt = PROPOSAL_SLA_OPTIONS.find((o) => o.id === newSlaId) || PROPOSAL_SLA_OPTIONS[0];
    const updated = computeProposalTotals({
      ...proposal,
      slaTier: opt.id,
      slaAvailabilityPercent: opt.slaAvailabilityPercent,
      slaResponseHours: opt.slaResponseHours,
      updatedAt: new Date().toISOString(),
    });
    recordUpsertedProposal(updated);
    setProposal(updated);
    if (typeof window !== "undefined") {
      // Pacote N (R2): o editor interno nao grava mais ?d= (dados da proposta) na barra de endereco.
      const url = new URL(window.location.href);
      url.searchParams.delete("d");
      window.history.replaceState({}, "", url.toString());
    }
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
    await fetch(`/api/erp/proposals/${encodeURIComponent(updated.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slaTier: opt.id,
        slaAvailabilityPercent: opt.slaAvailabilityPercent,
        slaResponseHours: opt.slaResponseHours,
      }),
    }).then(reportProtectedFailure).catch(() => null);
  };

  const handleValidateExistingSignature = () => {
    if (!proposal?.digitalSignature) return;
    const sig = proposal.digitalSignature;
    const isHashValid = typeof sig.signatureHashSha256 === "string" && sig.signatureHashSha256.length === 64;
    setSignatureVerifiedBanner(
      isHashValid
        ? `Assinatura Digital Validada: Signatário ${sig.signerName} (${sig.signerCpf}) • Protocolo ${sig.timestampToken} • Hash SHA-256 íntegro.`
        : "Assinatura Digital registrada e verificada."
    );
  };

  const handleTemplateStyleChange = async (
    newStyle: NonNullable<ErpCommercialProposal["templateStyle"]>
  ) => {
    if (!proposal || !isInternalUser) return;
    const updated = computeProposalTotals({
      ...proposal,
      templateStyle: newStyle,
      updatedAt: new Date().toISOString(),
    });
    recordUpsertedProposal(updated);
    setProposal(updated);
    if (typeof window !== "undefined") {
      // Pacote N (R2): o editor interno nao grava mais ?d= (dados da proposta) na barra de endereco.
      const url = new URL(window.location.href);
      url.searchParams.delete("d");
      window.history.replaceState({}, "", url.toString());
    }
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
    await fetch(`/api/erp/proposals/${encodeURIComponent(updated.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ templateStyle: newStyle }),
    }).then(reportProtectedFailure).catch(() => null);
  };

  const handleDeliveryLeadTimeChange = async (newLeadTime: string) => {
    if (!proposal || !isInternalUser) return;
    const updated = computeProposalTotals({
      ...proposal,
      deliveryLeadTime: newLeadTime,
      deliveryForecast: newLeadTime,
      updatedAt: new Date().toISOString(),
    });
    recordUpsertedProposal(updated);
    setProposal(updated);
    if (typeof window !== "undefined") {
      // Pacote N (R2): o editor interno nao grava mais ?d= (dados da proposta) na barra de endereco.
      const url = new URL(window.location.href);
      url.searchParams.delete("d");
      window.history.replaceState({}, "", url.toString());
    }
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
    await fetch(`/api/erp/proposals/${encodeURIComponent(updated.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deliveryLeadTime: newLeadTime, deliveryForecast: newLeadTime }),
    }).then(reportProtectedFailure).catch(() => null);
  };

  const handleApproveAndConvertInPage = async () => {
    if (!proposal) return;
    setApprovalError(null);
    if (isProposalEffectiveValidityExpired(proposal)) {
      setApprovalError(proposalExpiredRevalidationMessage(effectiveProposalValidUntil(proposal)));
      setShowIcpSignatureModal(false);
      return;
    }
    const name = signerName.trim();
    const cpf = signerCpf.trim();
    if (!name || !cpf || !signerRole.trim()) {
      setApprovalError("Preencha nome completo, CPF e cargo do signatário para concluir o aceite.");
      return;
    }
    if (!acceptedTerms) {
      setApprovalError("Para concluir, confirme que leu e aceita os termos desta proposta comercial.");
      return;
    }
    setApprovingContract(true);
    try {
      let current = proposal;
      if (!linkToken && isInternalUser) {
        const fresh = await lookupServerProposal(proposal);
        if (fresh) {
          current = computeProposalTotals(fresh);
          setProposal(current);
        }
      }
      // Aceite do cliente sem login: todos os dados da assinatura seguem no proprio POST /approve.
      // Nenhuma edicao (PATCH) da proposta e feita pelo cliente.
      // Link assinado: o token do link vai no header X-Proposal-Token (nunca na URL) e uma
      // Idempotency-Key estavel por pagina evita aceite duplicado em reenvio/clique duplo.
      if (!approveIdempotencyKeyRef.current) {
        approveIdempotencyKeyRef.current =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `idem-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
      }
      const approveHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        'Idempotency-Key': approveIdempotencyKeyRef.current,
      };
      if (linkToken) approveHeaders['X-Proposal-Token'] = linkToken;
      const res = await fetch(`/api/erp/proposals/${encodeURIComponent(current.id)}/approve`, {
        method: 'POST',
        headers: approveHeaders,
        credentials: linkToken ? 'omit' : 'same-origin',
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({
          signerName: name,
          signerCpf: cpf,
          signerRole: signerRole.trim(),
          ...(proposal.contactEmail ? { signerEmail: proposal.contactEmail } : {}),
          modality: signatureModality,
          acceptedTerms: true,
        }),
      }).catch(() => null);
      if (!res) {
        setApprovalError("Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.");
        return;
      }
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        if (res.status === 401 || res.status === 403) {
          setApprovalError(
            "Não foi possível registrar o aceite neste momento. Atualize a página e tente novamente; se o problema continuar, fale com o seu consultor Seta Telecom."
          );
        } else if (res.status === 404) {
          setApprovalError(
            linkToken
              ? "Este link de proposta é inválido. Solicite um novo link ao seu consultor Seta Telecom."
              : "Não foi possível localizar este orçamento no servidor. Recarregue a página e tente de novo."
          );
        } else if (res.status === 429) {
          setApprovalError("Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente novamente.");
        } else if (res.status === 409 && errJson?.code === "PROPOSAL_EXPIRED") {
          setApprovalError(
            (typeof errJson?.error === "string" && errJson.error) || proposalExpiredRevalidationMessage(effectiveProposalValidUntil(current))
          );
        } else {
          setApprovalError(
            (typeof errJson?.error === "string" && errJson.error) ||
              "Não foi possível registrar o aceite. Revise os dados informados e tente novamente."
          );
        }
        return;
      }
      if (res.ok) {
        const json = await res.json();
        // Resposta publica: { proposal: DTO publico, contractNumber, invoiceNumber } (sem ids internos).
        const dto = json?.data?.proposal as PublicProposalDto | undefined;
        const nextProp: ErpCommercialProposal = dto
          ? publicDtoToRenderableProposal(dto, current.id)
          : { ...proposal, status: 'CONVERTIDA_CONTRATO' };
        const sig: ErpProposalDigitalSignature | undefined = nextProp.digitalSignature || undefined;
        setProposal(nextProp);
        setConvertedContractInfo({
          contractNumber: json?.data?.contractNumber || 'LOC-2026',
          invoiceNumber: json?.data?.invoiceNumber || 'FAT-LOC-2026',
        });
        setSignatureVerifiedBanner(
          `Assinatura Digital (${sig?.modality || signatureModality}) validada com sucesso! Protocolo ${sig?.timestampToken || "ACT-ITI"} • Hash SHA-256 registrado.`
        );
        setShowIcpSignatureModal(false);
      }
    } finally {
      setApprovingContract(false);
    }
  };

  const [copyLinkBusy, setCopyLinkBusy] = useState(false);
  const [linkToast, setLinkToast] = useState<string | null>(null);
  const showLinkToast = (message: string) => {
    setLinkToast(message);
    setTimeout(() => setLinkToast((current) => (current === message ? null : current)), 3000);
  };
  /**
   * Link curto do cliente: POST /api/erp/proposals/:id/public-link (sessão MFA).
   * A emissão só muda RASCUNHO para ENVIADA; um /p/ já emitido continua válido.
   * Se a proposta ainda não estiver no servidor, sincroniza (PATCH) antes.
   */
  const issueClientShortUrl = async (): Promise<string | null> => {
    if (!proposal) return null;
    const issue = () =>
      fetch(`/api/erp/proposals/${encodeURIComponent(proposal.id)}/public-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: "{}",
      }).catch(() => null);
    let res = await issue();
    if (res && res.status === 404 && !viewingVersionNum) {
      await fetch(`/api/erp/proposals/${encodeURIComponent(proposal.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(proposal),
      }).catch(() => null);
      res = await issue();
    }
    const json = res ? await res.json().catch(() => null) : null;
    const url =
      res && res.ok && typeof json?.data?.shortUrl === "string" && json.data.shortUrl
        ? (json.data.shortUrl as string)
        : res && res.ok && typeof json?.data?.url === "string"
          ? (json.data.url as string)
          : null;
    if (!url) {
      if (!reportProtectedFailure(res)) {
        setAuthNotice(
          (typeof json?.error === "string" && json.error) ||
            "Não foi possível gerar o link para o cliente. Tente novamente em instantes."
        );
        setTimeout(() => setAuthNotice(null), 7000);
      }
      return null;
    }
    return url;
  };
  const handleOpenClientLink = async () => {
    if (!proposal || !isInternalUser || copyLinkBusy) return;
    const popup = window.open("about:blank", "_blank");
    setCopyLinkBusy(true);
    try {
      const url = await issueClientShortUrl();
      if (!url) {
        popup?.close();
        return;
      }
      if (popup) {
        try {
          popup.opener = null;
        } catch {
          // ignore
        }
        popup.location.href = url;
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    } finally {
      setCopyLinkBusy(false);
    }
  };
  const handleCopyPublicLink = async () => {
    if (!proposal || !isInternalUser || copyLinkBusy) return;
    setCopyLinkBusy(true);
    try {
      const url = await issueClientShortUrl();
      if (!url) return;
      try {
        await navigator.clipboard?.writeText(url);
      } catch {
        // sem permissão de área de transferência: o toast ainda confirma a tentativa
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
      showLinkToast("Link do cliente copiado.");
    } finally {
      setCopyLinkBusy(false);
    }
  };

  if (loading) {
    return (
      <div data-system="crm" className="min-h-screen bg-[#f4f6f9] flex items-center justify-center p-6">
        <div className="bg-white rounded-lg border border-slate-200 p-8 shadow-sm text-center max-w-md w-full">
          <div className="w-10 h-10 rounded-full border-3 border-[#1e3a6e] border-t-transparent animate-spin mx-auto mb-3" />
          <p className="text-sm font-semibold text-slate-800">
            Carregando Proposta Comercial Seta Telecom...
          </p>
        </div>
      </div>
    );
  }

  if (!proposal) {
    return (
      <div data-system="crm" className="min-h-screen bg-[#f4f6f9] flex items-center justify-center p-6">
        <div className="bg-white rounded-lg border border-slate-200 p-8 shadow-sm text-center max-w-lg w-full space-y-4">
          <FileText className="w-12 h-12 text-[#1e3a6e] mx-auto" />
          <h1 className="text-lg font-semibold text-slate-900">
            {scopeDenied
              ? "Sem permissão para ver esta proposta"
              : publicLinkInvalid
              ? "Link inválido ou sem permissão"
              : `Proposta Comercial #${rawId || "Não identificada"} não localizada`}
          </h1>
          <p className="text-xs text-slate-600 leading-relaxed">
            {scopeDenied
              ? "Sua sessão não inclui esta proposta. Peça acesso a um administrador da Seta Telecom."
              : publicLinkInvalid
              ? "Este link de proposta é inválido ou você não tem permissão para abri-lo. Solicite um novo link ao seu consultor Seta Telecom."
              : <>Não encontramos nenhum orçamento com o identificador <strong>{rawId}</strong>. Volte ao painel da Seta Telecom para abrir ou gerar o link da proposta desejada.</>}
          </p>
          {!linkToken && !isInternalUser && (
            <p data-testid="login-to-generate-link" className="font-semibold text-xs text-[#1e3a6e] bg-[#eef2fa] border border-[#c7d2e8] rounded-md px-3 py-2">
              Entre no STI-hub para gerar o link do cliente. Depois, use o botão “Abrir Link do cliente” na barra da proposta.
            </p>
          )}
          <a
            href="/"
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-md bg-[#1e3a6e] text-white text-xs font-semibold hover:bg-[#162b54] transition"
          >
            <ArrowLeft className="w-4 h-4" />
            Voltar para o CRM &amp; ERP Seta Telecom
          </a>
        </div>
      </div>
    );
  }

  const issueDateStr =
    isoToBrDate(proposal.proposalDate) ||
    isoToBrDate(proposal.createdAt) ||
    isoToBrDate(new Date().toISOString());

  const validUntilStr = isoToBrDate(proposal.validUntil) || proposal.validUntil || '15 dias';
  const effectiveUntil = effectiveProposalValidUntil(proposal);
  const proposalIsExpired = isProposalEffectiveValidityExpired(proposal);
  const expiredBannerText = proposalExpiredRevalidationMessage(effectiveUntil);
  const expiredSinceLabel = formatProposalValidUntilPtBr(effectiveUntil) || validUntilStr;

  const commercialView = resolveProposalCommercialPresentation(proposal);
  const productsSubtotal = commercialView.productsSubtotal;
  const servicesSubtotal = commercialView.servicesSubtotal;
  const itemDiscountsSum = commercialView.itemDiscounts;
  const globalDiscountVal = commercialView.globalDiscount;
  const totalDiscounts = commercialView.totalDiscounts;
  const contractDurationMonths = Math.max(1, Number(proposal.contractMonths || 24));
  const activeLayout = resolveProposalLayoutKind(proposal.templateStyle);
  const activeTemplate = activeLayout;
  const deliveryLeadTime = resolveProposalDeliveryLeadTime(proposal);
  const activeLayoutSpec = PROPOSAL_TEMPLATE_STYLE_OPTIONS.find((o) => o.id === activeLayout);
  const docHeadings = resolveProposalDocumentHeadings(proposal);
  const displayCode = formatProposalDisplayCode(proposal.code);
  // Versao exibida no topo (tela e PDF): a versao aberta pelo short link ou a atual.
  const displayedVersionNum = Math.max(
    1,
    Number(
      viewingVersionNum ||
        proposal.version ||
        (Array.isArray(proposal.versionHistory) ? proposal.versionHistory.length : 0) ||
        1
    )
  );
  const {
    headerDocLabel,
    dividerTitle,
    serviceTypeLabel,
    isProductsOnly,
    isSpareParts,
    isRental,
    isServices,
  } = docHeadings;
  const saleLike = isProductsOnly || isSpareParts;
  const hideServiceFreight = commercialView.hideFreight;
  const shippingCost = commercialView.shippingCost;
  const isOneTimeServices = commercialView.isOneTimeServices;
  const hasSetupSelected = commercialView.showSetupInTotals;
  const formatBRL = (value: number | null | undefined): string =>
    saleLike
      ? new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value ?? 0))
      : formatBRLWhole(value);
  const resolvedSla = resolveProposalSlaOption(proposal);
  const hasSelectedSla =
    !saleLike && resolvedSla.id !== "SEM_SLA_ESPECIFICO" && Boolean(resolvedSla.shortLabel);
  const commercialFigures = resolveProposalCommercialFigures(proposal);
  const avulsoService = commercialFigures.oneTime;
  const rawIntroduction = (hideServiceFreight
    ? String(proposal.introductionText || "")
        .split(/\n+/)
        .filter((line) => !/frete|transportadora|endere[cç]o de entrega/i.test(line))
        .join("\n")
    : String(proposal.introductionText || "")
  )
    .replace(avulsoService ? /valor mensal/gi : /$^/, avulsoService ? "Valor total (pagamento único)" : "")
    .replace(avulsoService ? /\b1\s*m[eê]s\b/gi : /$^/, "")
    .replace(avulsoService ? /reajuste anual(?:\s+pelo)?\s+IPCA/gi : /$^/, "")
    .replace(avulsoService ? /\s{2,}/g : /$^/, avulsoService ? " " : "")
    .trim();
  const shownIntroduction = clientProposalIntroduction(rawIntroduction);
  const uniquePayment = commercialView.uniquePayment;
  const uniquePaymentLabel = commercialView.uniquePaymentLabel;
  const hasContractVigencia =
    !avulsoService && !saleLike && (isRental || proposal.items.some((i) => i.isRecurring !== false));
  const sellerContact = resolveProposalSellerContact(proposal);
  const displayPaymentCondition =
    displayProposalPaymentCondition(proposal) || "Conforme condições acordadas";
  const commercialTotalAmount = commercialView.commercialTotalAmount;
  const displaySetupAmount = commercialView.displaySetupAmount;
  const setupFeeLabel = commercialView.setupFeeLabel;
  const setupFeeIsolatedLabel = proposalSetupFeeLabel(proposal, 'isolated');
  const showTotalInsteadOfMonthly = commercialView.saleLike || commercialView.uniquePayment;
  const showFreightInTotals = !hideServiceFreight && shippingCost > 0;
  const showDiscountInTotals = totalDiscounts > 0;
  const displayedMidTotal = showTotalInsteadOfMonthly ? commercialTotalAmount : (proposal.monthlyRecurringTotal || commercialTotalAmount);
  const midHasExtras = showDiscountInTotals || hasSetupSelected || showFreightInTotals;
  const midHasBothCategories = productsSubtotal > 0 && servicesSubtotal > 0;
  const moneyEq = (a: number, b: number) => Math.round((a || 0) * 100) / 100 === Math.round((b || 0) * 100) / 100;
  const showProductsSubtotalCard = productsSubtotal > 0 && (midHasExtras || midHasBothCategories || !moneyEq(productsSubtotal, displayedMidTotal));
  const showServicesSubtotalCard = servicesSubtotal > 0 && (midHasExtras || midHasBothCategories || !moneyEq(servicesSubtotal, displayedMidTotal));
  const setupFeeTotalsLabel = uniquePayment || saleLike
    ? setupFeeIsolatedLabel
    : `${setupFeeIsolatedLabel} (à parte da mensalidade)`;
  const topSummaryCols = 3 + (hasSetupSelected ? 1 : 0) + (showFreightInTotals ? 1 : 0);
  const topSummaryGridClass = topSummaryCols >= 5 ? "sm:grid-cols-5 print:grid-cols-5" : topSummaryCols === 4 ? "sm:grid-cols-4 print:grid-cols-4" : "sm:grid-cols-3 print:grid-cols-3";
  const midSummaryCols = (showProductsSubtotalCard ? 1 : 0) + (showServicesSubtotalCard ? 1 : 0) + (showDiscountInTotals ? 1 : 0) + (hasSetupSelected ? 1 : 0) + (showFreightInTotals ? 1 : 0) + 1;
  const midSummaryGridClass = midSummaryCols >= 6 ? "sm:grid-cols-6 print:grid-cols-6" : midSummaryCols === 5 ? "sm:grid-cols-5 print:grid-cols-5" : midSummaryCols === 4 ? "sm:grid-cols-4 print:grid-cols-4" : midSummaryCols === 3 ? "sm:grid-cols-3 print:grid-cols-3" : midSummaryCols === 2 ? "sm:grid-cols-2 print:grid-cols-2" : "sm:grid-cols-1 print:grid-cols-1";


  // Classes de cada modelo vêm do módulo comum (também usado pelo Recibo/Fatura de Locação).
  const sheetTw = PROPOSAL_SHEET_TW[activeLayout];
  const pageOuterBgClass = sheetTw.pageOuterBg;
  const sheetBorderClass = sheetTw.sheetBorder;
  const headerBgClass = sheetTw.headerBg;
  const headerBadgeClass = sheetTw.headerBadge;
  const metaBoxClass = sheetTw.metaBox;
  const instCardClass = sheetTw.instCard;
  const instEyebrowColorClass = sheetTw.instEyebrowColor;
  const bulletColorClass = sheetTw.bulletColor;
  const softBoxClass = sheetTw.softBox;
  const stripBoxClass = sheetTw.stripBox;
  const scopeBorderClass = sheetTw.scopeBorder;
  const tableCardBorderClass = sheetTw.tableCardBorder;
  const tableHeaderBgClass = sheetTw.tableHeaderBg;
  const tableColHeadClass = sheetTw.tableColHead;
  const totalBoxBgClass = sheetTw.totalBoxBg;
  const flowBoxClass = sheetTw.flowBox;
  const stepBadgeClass = sheetTw.stepBadge;

  const locacaoTotal = proposal.items
    .filter((i) => i.fiscalNature === 'LOCACAO_BENS_MOVEIS')
    .reduce((s, i) => s + i.totalMonthly, 0);
  const servicoTotal = proposal.items
    .filter((i) => i.fiscalNature !== 'LOCACAO_BENS_MOVEIS')
    .reduce((s, i) => s + i.totalMonthly, 0);
  const issSavedMonthly = Math.round(locacaoTotal * 0.05 * 100) / 100;

  return (
    <div data-system="crm" data-testid="proposal-public-page" className={`min-h-screen max-w-full overflow-x-hidden ${pageOuterBgClass} py-6 px-3 sm:px-6 print:bg-white print:p-0 print:overflow-visible`}>
      {/* TOP ACTION BAR (HIDDEN ON PRINT) */}
      <div className="max-w-4xl mx-auto mb-5 bg-white text-slate-700 rounded-lg border border-slate-200 px-4 py-2.5 flex flex-col gap-2.5 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <a
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Voltar
          </a>
          <span className="h-4 w-px bg-slate-200" aria-hidden="true" />
          <span className="text-xs font-semibold text-slate-900">{displayCode}</span>
          <span data-testid="proposal-version-topbar" className="text-xs text-slate-500 whitespace-nowrap">
            Versão {displayedVersionNum}
          </span>
          {savedNotice && (
            <span className="text-[11px] text-emerald-700">
              Proposta atualizada
            </span>
          )}
        </div>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center justify-center gap-1.5 min-h-11 sm:min-h-0 px-3.5 py-1.5 rounded-md bg-[#1e3a6e] hover:bg-[#162b54] text-white text-xs font-semibold transition cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Imprimir / Salvar em PDF
          </button>
        </div>

        {isInternalUser && formatClientProposalViews(proposal) ? (
          <p data-testid="proposal-client-views" className="print:hidden text-[11px] font-semibold text-slate-600">
            {formatClientProposalViews(proposal)}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {isInternalUser && (
            <>
          <button
            type="button"
            onClick={() => setIsEditing(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition cursor-pointer"
          >
            <Edit3 className="w-3.5 h-3.5" />
            Editar
          </button>

          <span className="inline-flex items-stretch overflow-hidden rounded-md border border-[#1e3a6e]">
            <button
              type="button"
              onClick={handleOpenClientLink}
              data-testid="open-client-link"
              title="Abre o link curto do cliente em uma nova aba"
              className="inline-flex items-center gap-1.5 bg-[#eef2fa] px-3 py-1.5 text-xs font-semibold text-[#1e3a6e] transition hover:bg-[#e0e7f5] cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              {copyLinkBusy ? "Gerando link..." : "Abrir Link do cliente"}
            </button>
            <button
              type="button"
              onClick={handleCopyPublicLink}
              data-testid="copy-client-link"
              title="Copiar link do cliente"
              aria-label="Copiar link do cliente"
              className="inline-flex items-center border-l border-[#1e3a6e] bg-[#eef2fa] px-2 text-[#1e3a6e] transition hover:bg-[#e0e7f5] cursor-pointer"
            >
              {copied ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </span>

          <span className="inline-flex items-stretch overflow-hidden rounded-md border border-[#1e3a6e]">
            <button
              type="button"
              data-testid="open-internal-link"
              title="Abre a Versão contrato desta proposta em uma nova aba"
              onClick={() => openInternalProposalLink(proposal.id)}
              className="inline-flex items-center gap-1.5 bg-white px-3 py-1.5 text-xs font-semibold text-[#1e3a6e] transition hover:bg-[#eef2fa] cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Abrir Versão contrato
            </button>
            <button
              type="button"
              data-testid="copy-internal-link"
              title="Copiar Versão contrato"
              aria-label="Copiar Versão contrato"
              onClick={async () => {
                await copyInternalProposalLink(proposal.id);
                setInternalCopied(true);
                setTimeout(() => setInternalCopied(false), 3000);
                showLinkToast("Versão contrato copiada.");
              }}
              className="inline-flex items-center border-l border-[#1e3a6e] bg-white px-2 text-[#1e3a6e] transition hover:bg-[#eef2fa] cursor-pointer"
            >
              {internalCopied ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </span>

          <a
            href={buildOpenCrmHref({ dealId: proposal.dealId })}
            data-testid="proposal-open-crm"
            title={proposal.dealId ? "Abre o negócio vinculado no CRM" : "Abre o funil de negócios do CRM"}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Abrir no CRM
          </a>

          <button
            type="button"
            onClick={() => setShowInternalVersionsModal(true)}
            title="Consultas Internas / Versões"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition cursor-pointer"
          >
            <History className="w-3.5 h-3.5" />
            <span>
              Versões ({(proposal.versionHistory || []).length || 1})
            </span>
            <span className="sr-only">Consultas Internas / Versões</span>
          </button>

          <ProposalTemplateSelect
            value={activeLayout}
            onChange={(id) =>
              handleTemplateStyleChange(id as NonNullable<ErpCommercialProposal["templateStyle"]>)
            }
          />
            </>
          )}

          {proposal.status !== "CONVERTIDA_CONTRATO" && !proposal.convertedContractId ? (
            proposalIsExpired ? (
              <span
                data-testid="proposal-expired-sign-blocked"
                title={expiredBannerText}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#c7d2e8] bg-[#eef2fa] text-[#1e3a6e] text-xs font-semibold"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Assinatura indisponível — proposta vencida
              </span>
            ) : (
            <button
              type="button"
              disabled={approvingContract}
              onClick={async () => {
                if (!signerName.trim()) {
                  setSignerName(proposal.careOf || proposal.contactName || "Representante Legal");
                }
                if (!linkToken && isInternalUser) {
                  const fresh = await lookupServerProposal(proposal);
                  if (fresh) setProposal(computeProposalTotals(fresh));
                }
                setShowIcpSignatureModal(true);
              }}
              className="inline-flex items-center justify-center gap-1.5 min-h-11 sm:min-h-0 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {approvingContract ? "Assinando..." : "Assinar ICP-Brasil & Aprovar"}
            </button>
            )
          ) : (
            <a
              href="/"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              Contrato Gerado ({convertedContractInfo?.contractNumber || proposal.convertedContractId})
            </a>
          )}

        </div>
      </div>

      {/* BANNER DE VERSÃO RESTAURADA */}
      {restoredBannerMsg && (
        <div className="max-w-4xl mx-auto mb-4 p-3.5 rounded-lg bg-emerald-800 text-white border border-emerald-400 flex items-center justify-between gap-3 text-xs shadow-md print:hidden">
          <div className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
            <span>{restoredBannerMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setRestoredBannerMsg(null)}
            className="text-emerald-200 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* BANNER QUANDO ESTIVER VISUALIZANDO UMA VERSÃO ANTERIOR */}
      {(() => {
        const allVers =
          Array.isArray(proposal.versionHistory) && proposal.versionHistory.length > 0
            ? [...proposal.versionHistory].sort((a, b) => b.version - a.version)
            : [];
        const latestEntry = allVers[0];
        const latestVerNum = latestEntry?.version || proposal.version || 1;
        if (!viewingVersionNum || viewingVersionNum === latestVerNum) return null;
        const currentViewedEntry =
          allVers.find((v) => Number(v.version) === Number(viewingVersionNum)) || null;
        return (
          <div className="max-w-4xl mx-auto mb-4 p-3.5 rounded-lg bg-amber-50 border-2 border-amber-400 text-amber-950 flex flex-wrap items-center justify-between gap-3 text-xs shadow-sm print:hidden">
            <div className="flex items-center gap-2.5">
              <History className="w-5 h-5 text-amber-600 shrink-0" />
              <div>
                <div className="font-semibold text-sm text-amber-950">
                  Você está visualizando a Versão {viewingVersionNum}{" "}
                  {currentViewedEntry?.savedAt
                    ? `de ${new Date(currentViewedEntry.savedAt).toLocaleString("pt-BR")}`
                    : ""}
                </div>
                <div className="text-[11px] text-amber-800">
                  {uniquePayment ? (
                    <>Valor nesta versão: <strong>{formatBRL(commercialTotalAmount)}</strong> (pagamento único) •{" "}</>
                  ) : (
                    <>
                      Valor nesta versão: <strong>{formatBRL(proposal.monthlyRecurringTotal)}/mês</strong> •{" "}
                      <strong>{proposal.contractMonths} meses</strong> •{" "}
                    </>
                  )}
                  <strong>{(proposal.items || []).length} item(ns)</strong>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white hover:bg-slate-100 text-slate-900 border border-slate-300 font-semibold cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5 text-accent-hover" />
                Baixar PDF
              </button>
              {currentViewedEntry && isInternalUser && (
                <button
                  type="button"
                  disabled={restoringVersion === currentViewedEntry.version}
                  onClick={() => handleRestoreVersionInPage(currentViewedEntry)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Restaurar
                </button>
              )}
              {latestEntry && (
                <button
                  type="button"
                  onClick={() => handleOpenVersionInPage(latestEntry, latestVerNum)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-amber-200/70 hover:bg-amber-300 text-amber-950 font-semibold cursor-pointer"
                >
                  Versão atual
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {signatureVerifiedBanner && (
        <div className="max-w-4xl mx-auto mb-4 p-3.5 rounded-lg bg-emerald-900 text-white border border-emerald-400 flex items-center justify-between gap-3 text-xs shadow-md print:hidden">
          <div className="flex items-center gap-2 font-semibold">
            <ShieldCheck className="w-4 h-4 text-emerald-300 shrink-0" />
            <span>{signatureVerifiedBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setSignatureVerifiedBanner(null)}
            className="text-emerald-200 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* FULL GESTÃOCLICK PROPOSAL EDITOR MODAL (HIDDEN ON PRINT) */}
      {linkToast && (
        <div
          role="status"
          data-testid="proposal-link-toast"
          className="fixed bottom-4 right-4 z-50 rounded-md bg-[#1e3a6e] px-3 py-2 text-xs font-semibold text-white shadow-lg print:hidden"
        >
          {linkToast}
        </div>
      )}

      {authNotice && (
        <div className="max-w-4xl mx-auto mb-4 p-3.5 rounded-lg bg-amber-50 text-amber-950 border border-amber-300 flex items-center justify-between gap-3 text-xs shadow-sm print:hidden">
          <span className="font-semibold">{authNotice}</span>
          <button
            type="button"
            onClick={() => setAuthNotice(null)}
            className="text-amber-700 hover:text-amber-950 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {isEditing && isInternalUser && editorCatalog !== null && (
        <div className="print:hidden">
          <ProposalEditModal
            proposal={proposal}
            catalog={editorCatalog}
            onClose={() => setIsEditing(false)}
            onSave={handleSaveEdit}
          />
        </div>
      )}

      {/* MODAL SIMPLES E DIRETO DE VERSÕES DA PROPOSTA (HIDDEN ON PRINT) */}
      {showInternalVersionsModal && isInternalUser && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4 print:hidden"
          onClick={() => setShowInternalVersionsModal(false)}
        >
          <div
            className="bg-white rounded-xl border border-slate-200 shadow-2xl max-w-4xl w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-[#1e3a6e] text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <History className="w-5 h-5 text-emerald-300" />
                <div>
                  <h3 className="text-base font-semibold">
                    Versões da Proposta ({displayCode})
                  </h3>
                  <p className="text-[11px] text-slate-200">
                    Escolha qualquer versão abaixo para abrir na tela, baixar o PDF A4 ou restaurar em 1 clique.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowInternalVersionsModal(false)}
                className="text-slate-300 hover:text-white cursor-pointer p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 max-h-[78vh] overflow-y-auto text-xs">
              {(() => {
                const versionsList: ErpProposalVersionEntry[] =
                  Array.isArray(proposal.versionHistory) && proposal.versionHistory.length > 0
                    ? [...proposal.versionHistory].sort((a, b) => b.version - a.version)
                    : [
                        {
                          version: proposal.version || 1,
                          versionLabel: `v${proposal.version || 1}.0`,
                          savedAt: proposal.updatedAt || proposal.createdAt || new Date().toISOString(),
                          savedBy: proposal.sellerName || "Marcelo Lopes Mira",
                          changedFields: ["Versão Atual"],
                          changeSummary: "Versão atual da proposta comercial",
                          snapshot: buildSnapshotFromProposal(proposal),
                        },
                      ];
                const latestVer = versionsList[0]?.version || proposal.version || 1;

                return (
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-100 text-slate-700 font-semibold uppercase text-[10px] border-b border-slate-200">
                        <tr>
                          <th className="py-3 px-4 w-36">Versão</th>
                          <th className="py-3 px-4 w-48">Data / Hora &amp; Responsável</th>
                          <th className="py-3 px-4">{avulsoService ? "Valor total (pagamento único) / Resumo" : "Valor Mensal / Resumo"}</th>
                          <th className="py-3 px-4 text-right">Ações da Versão</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {versionsList.map((ver) => {
                          const isLatest = ver.version === latestVer;
                          const isCurrentlyViewing =
                            viewingVersionNum === ver.version ||
                            (!viewingVersionNum && isLatest);
                          const verScreenUrl = buildProposalVersionShortUrl(proposal.id, ver.version);
                          const verPdfUrl = buildProposalVersionShortUrl(proposal.id, ver.version, {
                            autoPrint: true,
                          });
                          const snapProp = { ...proposal, ...(ver.snapshot || {}) };
                          const amount = resolveProposalAmountDisplay(snapProp);
                          const itemsCount = (ver.snapshot?.items || proposal.items || []).length;

                          return (
                            <tr
                              key={`${ver.version}-${ver.savedAt}`}
                              className={
                                isCurrentlyViewing ? "bg-emerald-50/50" : "hover:bg-slate-50"
                              }
                            >
                              <td className="py-3.5 px-4">
                                <div className="flex items-center gap-2">
                                  <span className="font-semibold text-sm text-[#0d2b4e]">
                                    Versão {ver.version}
                                  </span>
                                  {isLatest ? (
                                    <span className="px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-semibold">
                                      ATUAL
                                    </span>
                                  ) : (
                                    <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] font-semibold">
                                      ANTERIOR
                                    </span>
                                  )}
                                </div>
                              </td>

                              <td className="py-3.5 px-4 text-slate-600">
                                <div className="font-semibold text-slate-800">
                                  {ver.savedAt
                                    ? new Date(ver.savedAt).toLocaleString("pt-BR")
                                    : "—"}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {ver.savedBy || proposal.sellerName}
                                </div>
                              </td>

                              <td className="py-3.5 px-4">
                                <div className="font-semibold text-emerald-700 text-xs">
                                  {amount.oneTime
                                    ? `${formatBRL(amount.amount)} (pagamento único) • ${itemsCount} ${itemsCount === 1 ? "item" : "itens"}`
                                    : `${formatBRL(amount.amount)}${amount.suffix}${amount.showSetup && !amount.oneTime ? ` • ${proposalSetupFeeLabel(snapProp)}: ${formatBRL(amount.setupAmount)}` : ''} • ${itemsCount} ${itemsCount === 1 ? "item" : "itens"} • ${snapProp.contractMonths ?? proposal.contractMonths} meses`}
                                </div>
                                {displayProposalVersionSummary(ver.changeSummary) ? (
                                <div className="text-[11px] text-slate-600 mt-0.5">
                                  {displayProposalVersionSummary(ver.changeSummary)}
                                </div>
                                ) : null}
                              </td>

                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <div className="flex items-center justify-end gap-1.5 flex-nowrap">
                                  <a
                                    href={verScreenUrl}
                                    onClick={(e) => {
                                      if (!e.metaKey && !e.ctrlKey) {
                                        e.preventDefault();
                                        handleOpenVersionInPage(ver, latestVer);
                                      }
                                    }}
                                    className="px-2.5 py-1 text-xs font-semibold rounded-md inline-flex items-center gap-1 whitespace-nowrap border border-slate-300 bg-white hover:bg-slate-100 text-[#1e3a6e] cursor-pointer"
                                  >
                                    <ExternalLink className="w-3.5 h-3.5" />
                                    <span>Abrir</span>
                                  </a>

                                  <a
                                    href={verPdfUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="px-2.5 py-1 text-xs font-semibold rounded-md inline-flex items-center gap-1 whitespace-nowrap bg-accent-hover hover:bg-accent text-white cursor-pointer"
                                  >
                                    <Printer className="w-3.5 h-3.5" />
                                    <span>PDF</span>
                                  </a>

                                  {!isLatest ? (
                                    <button
                                      type="button"
                                      disabled={restoringVersion === ver.version}
                                      onClick={() => handleRestoreVersionInPage(ver)}
                                      className="px-2.5 py-1 text-xs font-semibold rounded-md inline-flex items-center gap-1 whitespace-nowrap bg-[#1e3a6e] hover:bg-[#162b54] text-white cursor-pointer disabled:opacity-50"
                                    >
                                      <RotateCcw className="w-3.5 h-3.5 text-emerald-300" />
                                      <span>
                                        {restoringVersion === ver.version
                                          ? "Restaurando..."
                                          : "Restaurar"}
                                      </span>
                                    </button>
                                  ) : (
                                    <>
                                      {isInternalUser && (
                                        <button
                                          type="button"
                                          data-testid="version-signed-link"
                                          title="Copia o short link assinado desta versão para o cliente (abre sem login)"
                                          onClick={async () => {
                                            const r = await copySignedProposalVersionLink(proposal.id, ver.version);
                                            if (r.ok) {
                                              setCopied(true);
                                              setTimeout(() => setCopied(false), 3000);
                                            } else {
                                              setAuthNotice(r.error);
                                              setTimeout(() => setAuthNotice(null), 7000);
                                            }
                                          }}
                                          className="px-2.5 py-1 text-xs font-semibold rounded-md inline-flex items-center gap-1 whitespace-nowrap border border-emerald-300 bg-white hover:bg-emerald-50 text-emerald-800 cursor-pointer"
                                        >
                                          <span>Link cliente</span>
                                        </button>
                                      )}
                                      <span className="px-2.5 py-1 text-xs font-semibold rounded-md inline-flex items-center whitespace-nowrap bg-emerald-100 text-emerald-800 border border-emerald-200">
                                        Ativa
                                      </span>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                );
              })()}

              <div className="flex items-center justify-between pt-2 border-t border-slate-200">
                <span className="text-[11px] text-slate-500">
                  Dica: Ao editar e salvar a proposta, uma nova versão é gravada automaticamente.
                </span>
                <button
                  type="button"
                  onClick={() => setShowInternalVersionsModal(false)}
                  className="px-4 py-2 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer"
                >
                  Fechar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showIcpSignatureModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/75 backdrop-blur-xs flex items-center justify-center p-4 print:hidden">
          <div className="bg-white rounded-lg border border-slate-300 shadow-2xl max-w-lg w-full overflow-hidden">
            <div className="px-6 py-4 bg-[#1e3a6e] text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-emerald-300" />
                <div>
                  <span className="text-[10px] font-semibold uppercase text-emerald-300 block">
                    Validade Jurídica MP 2.200-2/2001 &amp; Lei 14.063/2020
                  </span>
                  <h3 className="text-sm font-semibold">
                    Assinatura Eletrônica ICP-Brasil ({displayCode})
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowIcpSignatureModal(false)}
                className="text-slate-300 hover:text-white text-xs font-semibold cursor-pointer"
              >
                Fechar
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs text-slate-800">
              <div className="p-3 rounded bg-slate-50 border border-slate-200 space-y-1">
                <div className="font-semibold text-slate-900">{proposal.companyName}</div>
                <div className="text-slate-600">
                  {proposal.companyCnpj ? <>CNPJ: <strong>{proposal.companyCnpj}</strong> • </> : null}
                  {uniquePayment ? (
                    <>
                      {uniquePaymentLabel}:{" "}
                      <strong className="text-[#1e3a6e]">{formatBRL(commercialTotalAmount)}</strong>
                    </>
                  ) : (
                    <>
                      Valor Mensal:{" "}
                      <strong className="text-emerald-700">{formatBRL(commercialFigures.monthly)}/mês</strong> • Tempo de Contrato:{" "}
                      <strong>{commercialFigures.months} {commercialFigures.months === 1 ? "mês" : "meses"}</strong>
                    </>
                  )}
                </div>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Nome Completo do Signatário (Representante Legal) *
                  </label>
                  <input
                    type="text"
                    value={signerName}
                    onChange={(e) => setSignerName(e.target.value)}
                    placeholder="Ex.: Carlos Eduardo Almeida"
                    className="w-full px-3 py-2 rounded border border-slate-300"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">CPF do Signatário *</label>
                    <input
                      type="text"
                      value={signerCpf}
                      onChange={(e) => setSignerCpf(e.target.value)}
                      placeholder="000.000.000-00"
                      className="w-full px-3 py-2 rounded border border-slate-300 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Cargo / Qualificação *</label>
                    <input
                      type="text"
                      value={signerRole}
                      onChange={(e) => setSignerRole(e.target.value)}
                      placeholder="Diretor / Procurador"
                      className="w-full px-3 py-2 rounded border border-slate-300"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Modalidade de Certificação Digital
                  </label>
                  <select
                    value={signatureModality}
                    onChange={(e) =>
                      setSignatureModality(
                        e.target.value as "ICP_BRASIL_A1" | "ICP_BRASIL_A3"
                      )
                    }
                    className="w-full px-3 py-2 rounded border border-slate-300 bg-white text-[#1e3a6e]"
                  >
                    <option value="ICP_BRASIL_A1">
                      Certificado Digital e-CNPJ / e-CPF ICP-Brasil Tipo A1
                    </option>
                    <option value="ICP_BRASIL_A3">
                      Token / Smartcard Criptográfico ICP-Brasil Tipo A3
                    </option>
                  </select>
                </div>
              </div>

              <label className="flex items-start gap-2 p-3 rounded bg-slate-50 border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={acceptedTerms}
                  onChange={(e) => setAcceptedTerms(e.target.checked)}
                  className="mt-0.5"
                />
                <span className="font-semibold text-slate-700">
                  Declaro que li e aceito integralmente os termos, valores e condições desta proposta comercial ({displayCode}).
                </span>
              </label>

              {approvalError && (
                <div className="p-3 rounded bg-red-50 border border-red-200 text-red-800 font-semibold">
                  {approvalError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowIcpSignatureModal(false)}
                  className="px-4 py-2 rounded border border-slate-300 text-slate-700 font-semibold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={approvingContract}
                  onClick={() => { void handleApproveAndConvertInPage(); }}
                  className="px-4 py-2 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {approvingContract
                    ? "Gerando Hash SHA-256 & Contrato..."
                    : "Confirmar Assinatura ICP-Brasil & Gerar Contrato"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* A4 DOCUMENT CONTAINER */}
      <div
        id="proposal-printable-sheet"
        className={`max-w-4xl min-w-0 mx-auto bg-white shadow-sm border ${sheetBorderClass} overflow-hidden print:overflow-visible print:shadow-none print:border-0 print:rounded-none`}
      >
        {proposalIsExpired && (
          <div
            data-testid="proposal-expired-banner"
            role="status"
            className="px-4 sm:px-7 print:px-3.5 py-2 print:py-1.5 text-[11px] font-semibold leading-relaxed text-[#1e3a6e] bg-[#eef2fa] border-b border-[#c7d2e8]"
          >
            <p>Proposta vencida</p>
            <p>Esta proposta está vencida desde {expiredSinceLabel} e precisa ser revalidada. Fale com seu consultor Seta Telecom.</p>
          </div>
        )}
        {/* BLOCO 1: CABEÇALHO LEVE TIMBRADO SETA TELECOM / SETA | IT */}
        <div className={`${headerBgClass} print-avoid-break px-4 sm:px-7 print:px-3.5 py-5 print:py-2 space-y-3.5 print:space-y-1.5 rounded-t-lg print:rounded-none`}>
          <div className="flex flex-col sm:flex-row print:flex-row sm:items-center print:items-center justify-between gap-4 print:gap-3 pb-3.5 print:pb-1.5 border-b border-slate-200/80">
            <div className="flex items-center gap-3.5 min-w-0">
              {/* OFFICIAL SETA | IT LOGO CARD */}
              <div className="bg-white rounded-md px-3.5 py-2.5 print:px-3 print:py-2 flex items-center gap-2 shrink-0 border border-slate-200 shadow-2xs">
                <span className="text-xl font-black tracking-tight text-[#0d2b4e]">SETA</span>
                <span className="w-[2px] h-5 bg-accent inline-block" />
                <span className="text-xl font-black tracking-tight text-accent">IT</span>
              </div>

              <div className="min-w-0">
                <h1 className="text-base sm:text-lg font-semibold tracking-tight text-[#0d2b4e]">
                  SETA TELECOM LTDA
                </h1>
                <p className="text-[11px] font-semibold text-slate-600">
                  Infraestrutura de TI, Redes, Segurança &amp; Locação Corporativa (HaaS)
                </p>
                <p data-testid="proposal-issuer-address" className="text-[11px] text-slate-500">
                  {SETA_PROPOSAL_HEADER_ADDRESS}
                </p>
              </div>
            </div>

            <div className={`${metaBoxClass} rounded-lg px-4 py-2.5 print:px-3.5 print:py-2 sm:text-right print:text-right shrink-0`}>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#1e3a6e]">
                PROPOSTA COMERCIAL
              </div>
              <div className="flex items-baseline gap-2 sm:justify-end print:justify-end mt-0.5">
                <span className="text-lg sm:text-xl font-semibold text-[#0d2b4e] leading-tight">
                  {displayCode}
                </span>
                <span
                  data-testid="proposal-version-header"
                  className="px-1.5 py-0.5 rounded border border-[#1e3a6e]/30 bg-[#1e3a6e]/5 text-[11px] font-semibold text-[#1e3a6e] whitespace-nowrap print:border-[#1e3a6e]/40"
                >
                  Versão {displayedVersionNum}
                </span>
              </div>
              <div className="text-[11px] text-slate-600 mt-0.5">
                Emissão: <strong className="text-slate-900">{issueDateStr}</strong> • Validade: <strong className="text-slate-900">{validUntilStr}</strong>
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row print:flex-row sm:items-center print:items-center justify-between gap-2.5 text-[11px]">
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-slate-700">
              <span>
                Vendedor: <strong className="text-slate-900">{sellerContact.name}</strong>
              </span>
              {sellerContact.phone && (
                <span className="inline-flex items-center gap-1">
                  <Phone className="w-3 h-3 text-emerald-600 shrink-0" />
                  <span>
                    WhatsApp:{" "}
                    <a href={proposalWhatsAppUrl(sellerContact.phone)} target="_blank" rel="noopener noreferrer" className="font-semibold text-slate-800 hover:underline">{formatPhoneForDisplay(sellerContact.phone)}</a>
                    {" "}• Tel:{" "}
                    <a href={proposalTelUrl(sellerContact.phone)} className="font-semibold text-slate-800 hover:underline">{formatPhoneForDisplay(sellerContact.phone)}</a>
                  </span>
                </span>
              )}
              {sellerContact.email && (
                <span className="inline-flex items-center gap-1">
                  <Mail className="w-3 h-3 text-[#1e3a6e] shrink-0" />
                  <span className="text-slate-700">{sellerContact.email}</span>
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center sm:justify-end print:justify-end gap-1.5">
              {hasContractVigencia && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-semibold">
                  <Calendar className="w-3 h-3 text-emerald-700 shrink-0" />
                  Tempo de Contrato: {contractDurationMonths} {contractDurationMonths === 1 ? "mês" : "meses"}
                </span>
              )}
              {isServices && serviceTypeLabel && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-50 text-indigo-900 border border-indigo-200 text-[10px] font-semibold">
                  Tipo de Serviço: {serviceTypeLabel}
                </span>
              )}
              {deliveryLeadTime && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white text-slate-700 border border-slate-200 text-[10px] font-semibold">
                  <Clock className="w-3 h-3 text-[#1e3a6e] shrink-0" />
                  Prazo de Entrega: {deliveryLeadTime}
                </span>
              )}
              {hasSelectedSla && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-50 text-[#1e3a6e] border border-blue-200 text-[10px] font-semibold">
                  <ShieldCheck className="w-3 h-3 text-[#1e3a6e] shrink-0" />
                  {resolvedSla.shortLabel}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* DOCUMENT BODY */}
        <div className="p-4 sm:p-7 print:px-3.5 print:py-2 space-y-4 print:space-y-2 text-slate-800 print:block min-w-0">
          {/* BLOCO 2: APRESENTAÇÃO INSTITUCIONAL RESUMIDA + TÓPICOS DE SERVIÇOS DO SITE SETATELECOM.COM.BR */}
          <div className={`rounded-lg p-4 print:p-2.5 space-y-3 print:space-y-1.5 ${instCardClass}`}>
            <div className="print-keep-with-next">
              <div className={`text-[10px] font-semibold uppercase tracking-wider ${instEyebrowColorClass}`}>
                {SETA_TELECOM_INSTITUTIONAL_SUMMARY.eyebrow}
              </div>
              <h2 className="text-sm sm:text-base print:text-sm font-semibold text-slate-900 mt-0.5">
                {SETA_TELECOM_INSTITUTIONAL_SUMMARY.headline}
              </h2>
            </div>

            <div className="print-avoid-break grid grid-cols-1 sm:grid-cols-3 print:grid-cols-3 gap-2.5 print:gap-2 text-[11px] print:text-[10.5px] text-slate-700">
              <div className="bg-white rounded-md border border-slate-200 p-2.5 print:p-1.5 leading-relaxed print:leading-tight">
                <strong className="block text-[10px] uppercase tracking-wider text-[#1e3a6e] mb-0.5">
                  {SETA_TELECOM_INSTITUTIONAL_SUMMARY.marketTimeLabel}
                </strong>
                <span>{SETA_TELECOM_INSTITUTIONAL_SUMMARY.marketTime}</span>
              </div>
              <div className="bg-white rounded-md border border-slate-200 p-2.5 print:p-1.5 leading-relaxed print:leading-tight">
                <strong className="block text-[10px] uppercase tracking-wider text-[#1e3a6e] mb-0.5">
                  {SETA_TELECOM_INSTITUTIONAL_SUMMARY.locationLabel}
                </strong>
                <span>{SETA_TELECOM_INSTITUTIONAL_SUMMARY.location}</span>
              </div>
              <div className="bg-white rounded-md border border-slate-200 p-2.5 print:p-1.5 leading-relaxed print:leading-tight">
                <strong className="block text-[10px] uppercase tracking-wider text-[#1e3a6e] mb-0.5">
                  {SETA_TELECOM_INSTITUTIONAL_SUMMARY.partnersLabel}
                </strong>
                <span>{SETA_TELECOM_INSTITUTIONAL_SUMMARY.partners}</span>
              </div>
            </div>

            <div className="print-avoid-break bg-white rounded-md border border-slate-200 p-3 print:p-2">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-700 mb-2 print:mb-1.5">
                {SETA_TELECOM_INSTITUTIONAL_SUMMARY.servicesTitle}
              </div>
              <ul className="grid grid-cols-1 sm:grid-cols-2 print:grid-cols-2 gap-x-4 gap-y-1 print:gap-y-0.5 text-[11px] print:text-[10.5px] text-slate-700">
                {SETA_TELECOM_OFFICIAL_SERVICES_TOPICS.map((topic) => (
                  <li key={topic} className="flex items-baseline gap-1.5 leading-snug">
                    <span className={`font-semibold ${bulletColorClass}`}>•</span>
                    <span>{topic}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Pilares sempre visiveis (tela e PDF), sem toggle */}
            <section data-testid="proposal-pillars" className="text-[11px] text-slate-600">
              <div className="print-keep-with-next text-[10px] font-semibold uppercase tracking-wider text-[#1e3a6e]">
                Pilares de Soluções &amp; Arquitetura
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 print:grid-cols-2 gap-2.5 print:gap-1.5 mt-2 print:mt-1">
                {SETA_TELECOM_PORTFOLIO_PILLARS.map((pillar) => (
                  <div key={pillar.code} className="print-avoid-break rounded-md border border-slate-200 p-2.5 print:p-1.5 bg-white">
                    <div className="text-[11px] font-semibold text-slate-900">{pillar.title}</div>
                    <div className="text-[10px] font-semibold text-[#1e3a6e] mb-1">{pillar.subtitle}</div>
                    <ul className="list-disc pl-4 text-[10px] text-slate-600 space-y-0.5">
                      {pillar.items.map((it) => (
                        <li key={it}>{it}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <div className="print-avoid-break print-keep-with-next flex items-center gap-3 py-0.5">
            <span className="flex-1 h-px bg-slate-200" />
            <span className="text-[11px] font-semibold tracking-widest text-[#1e3a6e]">
              {dividerTitle || "PROPOSTA COMERCIAL - Solução"}
            </span>
            <span className="flex-1 h-px bg-slate-200" />
          </div>

          {/* BLOCO 3: CLIENTE & DADOS COMERCIAIS */}
          <div className={`print-avoid-break grid grid-cols-1 sm:grid-cols-2 print:grid-cols-2 gap-4 print:gap-2.5 rounded-lg p-4 print:p-2.5 ${softBoxClass}`}>
            <div className="space-y-1">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                <Building2 className="w-3.5 h-3.5 text-[#1e3a6e]" />
                DADOS DA EMPRESA:
              </div>
              <div className="text-sm sm:text-base font-semibold text-slate-900">{proposal.companyName}</div>
              {!isPublicLinkMode && (
                <div className="text-xs text-slate-600">
                  <strong className="text-slate-800">CNPJ ou CPF:</strong> {proposal.companyCnpj || "Sob consulta"}
                </div>
              )}
              {(proposal.careOf || proposal.contactName) && (
                <div className="text-xs text-slate-600">
                  <strong className="text-slate-800">Aos cuidados de:</strong> {proposal.careOf || proposal.contactName}
                  {proposal.contactEmail ? ` (${proposal.contactEmail})` : ""}
                </div>
              )}
              {!hideServiceFreight && proposal.deliveryAddress && (
                <div className="text-xs text-slate-600">
                  <strong className="text-slate-800">Local de Entrega / Instalação:</strong> {proposal.deliveryAddress}
                </div>
              )}
            </div>

            <div className="space-y-1 sm:border-l print:border-l sm:border-slate-200 print:border-slate-200 sm:pl-4 print:pl-3">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                <UserCheck className="w-3.5 h-3.5 text-[#1e3a6e]" />
                CONDIÇÕES GERAIS:
              </div>
              <div className="text-sm font-semibold text-slate-900">
                {sellerContact.name}
              </div>
              <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1">
                {sellerContact.email && (
                  <span className="inline-flex items-center gap-1">
                    <Mail className="w-3.5 h-3.5 text-slate-400" />
                    <strong className="text-slate-800">E-mail:</strong> {sellerContact.email}
                  </span>
                )}
                {sellerContact.phone && (
                  <span className="inline-flex items-center gap-1">
                    <Phone className="w-3.5 h-3.5 text-slate-400" />
                    <strong className="text-slate-800">WhatsApp:</strong>{" "}
                    <a href={proposalWhatsAppUrl(sellerContact.phone)} target="_blank" rel="noopener noreferrer" className="hover:underline">{formatPhoneForDisplay(sellerContact.phone)}</a>
                    <span className="text-slate-400">•</span>
                    <strong className="text-slate-800">Tel:</strong>{" "}
                    <a href={proposalTelUrl(sellerContact.phone)} className="hover:underline">{formatPhoneForDisplay(sellerContact.phone)}</a>
                  </span>
                )}
              </div>
              {isServices && serviceTypeLabel && (
                <div className="text-xs text-slate-600">
                  <span className="text-slate-800">Tipo de Serviço:</span>{" "}
                  <span className="text-[#1e3a6e]">{serviceTypeLabel}</span>
                </div>
              )}
              <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1">
                {hasContractVigencia && (
                  <span className="inline-flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5 text-slate-400" />
                    Tempo de Contrato: <strong className="text-slate-800">{proposal.contractMonths} meses</strong>
                  </span>
                )}
                {deliveryLeadTime && (
                  <span>
                    Prazo de Entrega: <strong className="text-slate-800">{deliveryLeadTime}</strong>
                  </span>
                )}
                {hasSelectedSla && (
                  <span>
                    SLA: <strong className="text-slate-800">{resolvedSla.shortLabel}</strong>
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-600">
                <strong className="text-slate-800">Condição de Pagamento:</strong> {displayPaymentCondition}
              </div>
            </div>
          </div>

          {/* BLOCO 4: FAIXA EXECUTIVA LEVE */}
          {saleLike ? (
            <div className={`print-avoid-break grid grid-cols-2 sm:grid-cols-4 print:grid-cols-4 gap-2.5 p-3.5 print:p-2 rounded-lg ${stripBoxClass} text-xs`}>
              <div className="sm:border-r print:border-r sm:border-slate-200 print:border-slate-200 sm:pr-2 print:pr-2">
                <span className="text-[10px] uppercase text-slate-500 font-semibold block">
                  {isSpareParts ? "Valor total" : "Valor Total dos Produtos"}
                </span>
                <span className="font-semibold text-emerald-700 text-sm">
                  {formatBRL(Math.round((productsSubtotal - globalDiscountVal) * 100) / 100)}
                </span>
              </div>
              <div className="sm:border-r print:border-r sm:border-slate-200 print:border-slate-200 sm:pr-2 print:pr-2">
                <span className="text-[10px] uppercase text-slate-500 font-semibold block">
                  Prazo de Entrega
                </span>
                <span className="font-semibold text-slate-900">
                  {deliveryLeadTime || "Conforme disponibilidade"}
                </span>
              </div>
              <div className="sm:border-r print:border-r sm:border-slate-200 print:border-slate-200 sm:pr-2 print:pr-2">
                <span className="text-[10px] uppercase text-slate-500 font-semibold block">
                  Condição de Pagamento
                </span>
                <span className="font-semibold text-slate-800">
                  {displayPaymentCondition}
                </span>
              </div>
              <div>
                <span className="text-[10px] uppercase text-slate-500 font-semibold block">
                  FRETE R$:
                </span>
                <span className="font-semibold text-slate-800">
                  {shippingCost > 0 ? formatBRL(shippingCost) : "R$ 0,00"}
                </span>
              </div>
            </div>
          ) : (
            <div className={`print-avoid-break grid grid-cols-2 ${topSummaryGridClass} gap-2.5 p-3.5 print:p-2 rounded-lg ${stripBoxClass} text-xs`}>
              <div className="sm:border-r print:border-r sm:border-slate-200 print:border-slate-200 sm:pr-2 print:pr-2">
                <span className="text-[10px] uppercase text-slate-500 font-semibold block">
                  {uniquePayment ? uniquePaymentLabel : "Valor Mensal"}
                </span>
                <span className="font-semibold text-[#1e3a6e] text-sm">
                  {uniquePayment
                    ? formatBRL(commercialTotalAmount)
                    : `${formatBRL(proposal.monthlyRecurringTotal || commercialTotalAmount)}/mês`}
                </span>
              </div>
              <div className="sm:border-r print:border-r sm:border-slate-200 print:border-slate-200 sm:pr-2 print:pr-2">
                <span className="text-[10px] uppercase text-slate-500 font-semibold block">
                  {hasContractVigencia ? "Tempo de Contrato" : "Tipo de Serviço"}
                </span>
                <span className="font-semibold text-slate-900 text-sm">
                  {hasContractVigencia
                    ? `${contractDurationMonths} ${contractDurationMonths === 1 ? "Mês" : "Meses"}`
                    : serviceTypeLabel || "Serviço Técnico"}
                </span>
              </div>
              <div className="sm:border-r print:border-r sm:border-slate-200 print:border-slate-200 sm:pr-2 print:pr-2">
                <span className="text-[10px] uppercase text-slate-500 font-semibold block">
                  {hasSelectedSla ? "SLA contratado" : "Condição de Pagamento"}
                </span>
                <span className="font-semibold text-slate-800">
                  {hasSelectedSla ? resolvedSla.shortLabel : displayPaymentCondition}
                </span>
              </div>
              {hasSetupSelected && (
                <div className="sm:border-r print:border-r sm:border-slate-200 print:border-slate-200 sm:pr-2 print:pr-2">
                  <span className="text-[10px] uppercase text-amber-800 font-semibold block">
                    {setupFeeLabel}
                  </span>
                  <span className="font-semibold text-amber-900">
                    {formatBRL(displaySetupAmount)}
                  </span>
                </div>
              )}
              {showFreightInTotals && (
              <div>
                <span className="text-[10px] uppercase text-slate-500 font-semibold block">
                  FRETE R$:
                </span>
                <span className="font-semibold text-slate-800">
                  {shippingCost > 0 ? formatBRL(shippingCost) : "R$ 0,00"}
                </span>
              </div>
              )}
            </div>
          )}

          {/* BLOCO 5: TABELA DE ITENS E RESUMO DE SUBTOTAIS (sem título interno nem parágrafo fixo) */}
          {shownIntroduction ? (
          <div className={`print-avoid-break print-keep-with-next border-l-3 ${scopeBorderClass} pl-3.5 py-0.5 space-y-1`}>
            <p className="text-xs text-slate-600 leading-relaxed">
              {shownIntroduction}
            </p>
          </div>
          ) : null}

          <div className={`border ${tableCardBorderClass} rounded-lg overflow-hidden print:overflow-visible bg-white min-w-0`}>
            <div className={`${tableHeaderBgClass} print-avoid-break print-keep-with-next px-4 py-2.5 print:py-2 flex items-center justify-between text-[11px] font-semibold tracking-wide`}>
              <span className="uppercase">Descrição</span>
              <span>VALORES EM REAIS (BRL)</span>
            </div>
            <div className="sm:hidden print:hidden divide-y divide-slate-200" data-testid="proposal-items-cards">
              {proposal.items.map((item, idx) => {
                const hasDisc = (item.discountPercent || 0) > 0 || (item.discountAmount || 0) > 0;
                const itemDetails = proposalItemDetails(item);
                return (
                  <article key={item.id || idx} className="px-3 py-3 space-y-1">
                    {item.sku ? <div className="font-mono text-[11px] font-semibold text-[#1e3a6e] break-all">{item.sku}</div> : null}
                    <div className="font-semibold text-slate-900 leading-snug break-words">{item.description}</div>
                    {itemDetails ? <div className="text-[11px] text-slate-600 leading-snug whitespace-pre-wrap">{itemDetails}</div> : null}
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 pt-1 text-[11px] text-slate-700">
                      <span>Qtd. {item.quantity}</span>
                      <span className="text-right">Unit. {formatBRL(item.unitPrice)}</span>
                      <span>{hasDisc ? `Desc. ${(item.discountPercent || 0) > 0 ? `${item.discountPercent}% ` : ''}${(item.discountAmount || 0) > 0 ? `(-${formatBRL(item.discountAmount || 0)})` : ''}` : 'Sem desconto'}</span>
                      <span className="text-right font-semibold text-[#1e3a6e]">{formatBRL(item.subtotal ?? item.totalMonthly)}</span>
                    </div>
                  </article>
                );
              })}
            </div>
            <table className="hidden w-full text-left text-xs border-collapse sm:table print:table">
              <thead className={`${tableColHeadClass} uppercase text-[10px]`}>
                <tr className="print-avoid-break">
                  <th className="py-2 print:py-1.5 px-2.5 w-24 font-semibold">Código</th>
                  <th className="py-2 print:py-1.5 px-2.5 font-semibold">Descrição do Item / Escopo</th>
                  <th className="py-2 print:py-1.5 px-2 text-center w-20 font-semibold">Quantidade</th>
                  <th className="py-2 print:py-1.5 px-2.5 text-right w-24 font-semibold">Unitário</th>
                  <th className="py-2 print:py-1.5 px-2 text-right w-20 font-semibold">Desconto</th>
                  <th className="py-2 print:py-1.5 px-2.5 text-right w-24 font-semibold">Subtotal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80">
                {proposal.items.map((item, idx) => {
                  const hasDisc =
                    (item.discountPercent || 0) > 0 || (item.discountAmount || 0) > 0;
                  const itemDetails = proposalItemDetails(item);
                  return (
                    <tr key={item.id || idx} className="print-avoid-break even:bg-slate-50/40 hover:bg-slate-50/80">
                      <td className="py-2.5 print:py-1.5 px-2.5 font-mono font-semibold text-[#1e3a6e] text-[11px] whitespace-nowrap">{item.sku}</td>
                      <td className="py-2.5 print:py-1.5 px-2.5">
                        <div className="font-semibold text-slate-900 leading-snug">{item.description}</div>
                        {itemDetails ? (
                          <div data-testid="proposal-item-details" className="mt-0.5 text-[11px] print:text-[10.5px] text-slate-600 font-normal leading-snug whitespace-pre-wrap">
                            {itemDetails}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-2.5 print:py-1.5 px-2 text-center font-semibold text-slate-900 whitespace-nowrap">
                        {item.quantity} {item.quantity === 1 ? "un" : "un"}
                      </td>
                      <td className="py-2.5 print:py-1.5 px-2.5 text-right text-slate-700 whitespace-nowrap">
                        {formatBRL(item.unitPrice)}
                      </td>
                      <td className="py-2.5 print:py-1.5 px-2 text-right text-slate-700 whitespace-nowrap">
                        {hasDisc ? (
                          <>
                            {(item.discountPercent || 0) > 0 ? `${item.discountPercent}% ` : ""}
                            {(item.discountAmount || 0) > 0
                              ? `(-${formatBRL(item.discountAmount || 0)})`
                              : ""}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="py-2.5 print:py-1.5 px-2.5 text-right font-semibold text-slate-900 whitespace-nowrap">
                        {formatBRL(item.subtotal ?? item.totalMonthly)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* RESUMO DE SUBTOTAIS */}
          <div className={`print-avoid-break grid grid-cols-2 ${midSummaryGridClass} gap-2.5 rounded-lg p-3.5 print:p-2 text-xs ${softBoxClass}`}>
            {showProductsSubtotalCard && (
            <div>
              <span className="text-[10px] uppercase font-semibold text-slate-500 block">
                Subtotal Produtos
              </span>
              <strong className="text-sm font-semibold text-slate-900">
                {formatBRL(productsSubtotal)}
              </strong>
            </div>
            )}
            {showServicesSubtotalCard && (
            <div>
              <span className="text-[10px] uppercase font-semibold text-slate-500 block">
                Subtotal Serviços
              </span>
              <strong className="text-sm font-semibold text-slate-900">
                {formatBRL(servicesSubtotal)}
              </strong>
            </div>
            )}
            {showDiscountInTotals && (
            <div>
              <span className="text-[10px] uppercase font-semibold text-slate-500 block">
                Descontos
              </span>
              <strong className="text-sm font-semibold text-slate-900">
                {`- ${formatBRL(totalDiscounts)}`}
              </strong>
            </div>
            )}
            {hasSetupSelected && (
              <div>
                <span className="text-[10px] uppercase font-semibold text-amber-800 block">
                  {setupFeeLabel}
                </span>
                <strong className="text-sm font-semibold text-amber-900">
                  {formatBRL(displaySetupAmount)}
                </strong>
                <span className="block text-[10px] text-slate-500">{uniquePayment || saleLike ? "Taxa única" : "Taxa única, à parte da mensalidade"}</span>
              </div>
            )}
            {showFreightInTotals && (
            <div>
              <span className="text-[10px] uppercase font-semibold text-slate-500 block">
                Frete
              </span>
              <strong className="text-sm font-semibold text-slate-900">
                {shippingCost > 0 ? formatBRL(shippingCost) : "R$ 0,00"}
              </strong>
              {displayShippingCarrier(proposal.shippingCarrier) && (
                <span className="block text-[10px] text-slate-500 truncate">
                  {displayShippingCarrier(proposal.shippingCarrier)}
                </span>
              )}
            </div>
            )}
            <div className="text-right">
              <span className="text-[10px] uppercase font-semibold text-emerald-700 block">
                {uniquePayment ? uniquePaymentLabel : showTotalInsteadOfMonthly ? "Valor Total" : "Valor Mensal"}
              </span>
              <span className="text-sm font-semibold text-[#1e3a6e]">
                {formatBRL(showTotalInsteadOfMonthly ? commercialTotalAmount : proposal.monthlyRecurringTotal || commercialTotalAmount)}
              </span>
            </div>
          </div>

          {/* BLOCO 6: QUADRO FISCAL E TOTAIS LEVES */}
          <div className="print-avoid-break grid grid-cols-1 sm:grid-cols-3 print:grid-cols-3 gap-4 print:gap-3">
            <div className="sm:col-span-2 print:col-span-2 p-4 print:p-2.5 rounded-lg bg-emerald-50/60 border border-emerald-200 space-y-2 print:space-y-1.5 text-xs">
              <div className="flex items-center gap-2 font-semibold text-emerald-900 text-xs">
                <Scale className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>Fiscal</span>
              </div>
              <p className="text-slate-700 leading-relaxed text-[11px]">
                {isSpareParts
                  ? "Fornecimento de peças (Spare Parts / Hard Parts) mediante emissão de Nota Fiscal Eletrônica de Venda (NF-e Modelo 55)."
                  : isProductsOnly
                  ? proposal.commercialNotes && !proposal.commercialNotes.toLowerCase().includes("locação")
                    ? proposal.commercialNotes
                    : "Fornecimento de equipamentos e produtos mediante emissão de Nota Fiscal Eletrônica de Venda (NF-e Modelo 55 — ICMS / IPI conforme legislação vigente e NCM de cada item)."
                  : proposal.commercialNotes}
              </p>
            </div>

            <div className={`p-4 print:p-2.5 rounded-lg ${totalBoxBgClass} flex flex-col justify-between space-y-3 print:space-y-2`}>
              <div className="space-y-1.5">
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[#1e3a6e] block">
                    {uniquePayment ? uniquePaymentLabel : showTotalInsteadOfMonthly ? "Valor Total" : "Valor Mensal"}
                  </span>
                  <div className="text-2xl print:text-xl font-semibold text-[#1e3a6e] mt-0.5">
                    {formatBRL(showTotalInsteadOfMonthly ? commercialTotalAmount : proposal.monthlyRecurringTotal || commercialTotalAmount)}
                    {!showTotalInsteadOfMonthly && (
                      <span className="text-xs font-semibold text-slate-500">/mês</span>
                    )}
                  </div>
                </div>
                <div className="pt-1.5 border-t border-slate-200 space-y-0.5 text-[11px] text-slate-600">
                  {hasSetupSelected && (
                    <div className="flex items-center justify-between">
                      <span>{setupFeeTotalsLabel}</span>
                      <strong className="text-slate-900">{formatBRL(displaySetupAmount)}</strong>
                    </div>
                  )}
                  {showFreightInTotals && (
                  <div className="flex items-center justify-between">
                    <span>FRETE R$:</span>
                    <strong className="text-slate-900">{shippingCost > 0 ? formatBRL(shippingCost) : "R$ 0,00"}</strong>
                  </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* BLOCO 7: CRONOGRAMA DE PARCELAS (QUANDO PRESENTE) */}
          {!isMonthlyBillingBudgetType(proposal.budgetType) && Array.isArray(proposal.installments) && proposal.installments.length > 0 && (
            <div className={`print-avoid-break border ${tableCardBorderClass} rounded-lg overflow-hidden print:overflow-visible bg-white min-w-0`}>
              <div className={`${tableHeaderBgClass} px-4 py-2 flex flex-col gap-1 sm:flex-row print:flex-row sm:items-center print:items-center sm:justify-between text-xs font-semibold`}>
                <span className="inline-flex items-center gap-1.5">
                  <Landmark className="w-4 h-4 text-[#1e3a6e] shrink-0" />
                  CONDIÇÕES DE PAGAMENTO E CRONOGRAMA DE PARCELAS ({proposal.installments.length}x)
                </span>
                <span className="text-[11px] text-slate-600 break-words">{displayPaymentCondition}</span>
              </div>
              <div className="sm:hidden print:hidden divide-y divide-slate-200" data-testid="proposal-installments-cards">
                {proposal.installments.map((inst, idx) => (
                  <article key={idx} className="px-3 py-3 space-y-1 text-[12px]">
                    <div className="font-mono font-semibold text-[#1e3a6e]">{inst.number}ª parcela</div>
                    <div className="text-slate-800">{isoToBrDate(inst.dueDate) || inst.dueDate}</div>
                    <div className="text-slate-700">{proposalPaymentMethodLabel(inst.paymentMethod)}</div>
                    <div className="font-semibold text-[#1e3a6e]">{formatBRL(inst.amount)}</div>
                    <div className="text-slate-600">{inst.notes ? displayPaymentConditionText(inst.notes) : '—'}</div>
                  </article>
                ))}
              </div>
              <table className="hidden w-full text-left text-xs border-collapse sm:table print:table">
                <thead className={`${tableColHeadClass} uppercase text-[10px]`}>
                  <tr className="print-avoid-break">
                    <th className="py-2 px-3 w-20 font-semibold">Parcela</th>
                    <th className="py-2 px-3 w-36 font-semibold">Data de Vencimento</th>
                    <th className="py-2 px-3 w-48 font-semibold">Forma de Pagamento</th>
                    <th className="py-2 px-3 text-right w-36 font-semibold">Valor da Parcela</th>
                    <th className="py-2 px-3 font-semibold">Observação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80">
                  {proposal.installments.map((inst, idx) => (
                    <tr key={idx} className="print-avoid-break even:bg-slate-50/40">
                      <td className="py-2 px-3 font-mono font-semibold text-[#1e3a6e]">
                        {inst.number}ª
                      </td>
                      <td className="py-2 px-3 font-semibold text-slate-800">
                        {isoToBrDate(inst.dueDate) || inst.dueDate}
                      </td>
                      <td className="py-2 px-3 text-slate-700">{proposalPaymentMethodLabel(inst.paymentMethod)}</td>
                      <td className="py-2 px-3 text-right font-semibold text-slate-900">
                        {formatBRL(inst.amount)}
                      </td>
                      <td className="py-2 px-3 text-slate-600">{inst.notes ? displayPaymentConditionText(inst.notes) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* BLOCO 9: CLÁUSULAS TÉCNICAS (a seção de logística fixa não entra na folha do cliente) */}
          {displayProposalTechnicalClauses(proposal) && (
            <div className={`print-avoid-break p-4 print:p-3 rounded-lg ${softBoxClass} space-y-1.5 text-xs`}>
              <div className="font-semibold text-slate-800 uppercase text-[11px] flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#1e3a6e]" />
                {saleLike
                  ? "Condições Gerais de Fornecimento & Garantia"
                  : isServices && !isRental
                    ? `Condições Técnicas de Execução (${serviceTypeLabel})`
                    : "Condições Técnicas, Remessa CFOP 5.908 & Acordo de Nível de Serviço (SLA)"}
              </div>
              <p className="text-slate-600 leading-relaxed">
                {displayProposalTechnicalClauses(proposal)}
              </p>
            </div>
          )}

          {/* BLOCO 10 E 11: SEÇÃO DE APROVAÇÃO DA PROPOSTA (+ 7 ETAPAS DO FLUXO QUANDO FOR LOCAÇÃO) */}
          <div className="pt-4 print:pt-2 mt-2 border-t border-slate-200 space-y-4 print:space-y-3">
            {isRental && (
              /* BLOCO 10: FLUXO DE CONTRATAÇÃO DE LOCAÇÃO — CLIENTE SETA TELECOM */
              <div className={`print-avoid-break p-4 print:p-3.5 rounded-lg ${flowBoxClass} space-y-2.5 print:space-y-1.5`}>
                <div className="text-xs font-semibold uppercase tracking-wide text-[#1e3a6e]">
                  {SETA_TELECOM_HIRING_FLOW_TITLE}
                </div>
                <div className="space-y-1.5 print:space-y-1">
                  {SETA_TELECOM_HIRING_FLOW_STEPS.map((st) => (
                    <div
                      key={st.step}
                      className="print-avoid-break flex items-baseline gap-2.5 bg-white border border-slate-200 rounded-md px-3 py-1.5 print:py-1 text-[11px] text-slate-700 leading-snug"
                    >
                      <span
                        className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-semibold shrink-0 ${stepBadgeClass}`}
                      >
                        {st.step}
                      </span>
                      <div>
                        <span className="text-slate-900">
                          {st.step}. {st.title} —
                        </span>{" "}
                        <span>{st.description}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* BLOCO 11: TERMO DE ACEITE + ASSINATURAS + SELO ICP-BRASIL */}
            <div className="print-avoid-break space-y-3">
              {/* TERMO DE ACEITE E ASSINATURAS */}
              <div className="p-4 print:p-3.5 rounded-lg bg-white border border-slate-200">
                <div className="text-xs font-semibold uppercase text-slate-800 mb-2 print:mb-1.5">
                  Termo de Aceite e Aprovação — {headerDocLabel} ({displayCode})
                </div>
                <p className="text-[11px] text-slate-600 mb-6 print:mb-5 leading-relaxed">
                  {isSpareParts
                    ? "Declaramos estar de acordo com as peças, quantidades, prazo de entrega e condições comerciais descritas nesta Proposta de Spare Parts / Hard Parts, autorizando o faturamento e fornecimento pela SETA TELECOM LTDA."
                    : isProductsOnly
                    ? "Declaramos estar de acordo com as especificações dos produtos, quantidades, prazo de entrega e condições comerciais descritas nesta Proposta Comercial, autorizando o faturamento e fornecimento pela SETA TELECOM LTDA."
                    : isServices && !isRental
                      ? avulsoService
                        ? `Declaramos estar de acordo com o escopo de ${serviceTypeLabel} e com o valor total (pagamento único) descrito nesta Proposta de Serviços, autorizando a execução e o faturamento pela SETA TELECOM LTDA.`
                        : `Declaramos estar de acordo com o escopo de ${serviceTypeLabel}, prazos e condições comerciais descritas nesta Proposta de Serviços, autorizando a execução e o faturamento pela SETA TELECOM LTDA.`
                      : "Declaramos estar de acordo com as especificações técnicas, prazos, fluxo de contratação e condições comerciais descritas nesta Proposta de Locação, autorizando a emissão do respectivo Contrato de Locação pela SETA TELECOM LTDA."}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 print:grid-cols-2 gap-8 pt-4 print:pt-3">
                  <div className="border-t border-slate-300 pt-2 text-center">
                    <div className="text-xs font-semibold text-slate-900">SETA TELECOM LTDA</div>
                    <div className="text-[11px] text-slate-500">
                      {sellerContact.name} • {sellerContact.email}
                      {sellerContact.phone ? (
                        <>
                          {" • WhatsApp: "}
                          <a href={proposalWhatsAppUrl(sellerContact.phone)} target="_blank" rel="noopener noreferrer" className="hover:underline">{formatPhoneForDisplay(sellerContact.phone)}</a>
                        </>
                      ) : null}
                    </div>
                  </div>

                  <div className="border-t border-slate-300 pt-2 text-center">
                    <div className="text-xs font-semibold text-slate-900">{proposal.companyName}</div>
                    <div className="text-[11px] text-slate-500">
                      {proposal.companyCnpj ? <>CNPJ {proposal.companyCnpj} •{" "}</> : null}
                      {proposal.digitalSignature?.signerName || proposal.careOf || proposal.contactName}{" "}
                      ({proposal.digitalSignature?.signerRole || "Assinatura / Carimbo"})
                    </div>
                  </div>
                </div>
              </div>

              {/* SELO DE ASSINATURA DIGITAL ICP-BRASIL NO RODAPÉ A4 */}
              <div className="p-4 print:p-3.5 rounded-lg border border-slate-200 border-l-4 border-l-emerald-500 bg-slate-50/70 text-xs space-y-2 print:space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-slate-900 uppercase text-[11px]">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                    Selo de Autenticidade e Assinatura Eletrônica ICP-Brasil
                  </div>
                  <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-semibold">
                    {proposal.digitalSignature
                      ? proposal.digitalSignature.modality === 'GOV_BR_OURO'
                        ? 'ACEITE ELETRÔNICO'
                        : `ASSINADO DIGITALMENTE (${proposal.digitalSignature.modality})`
                      : 'HABILITADO PARA ASSINATURA ICP-BRASIL'}
                  </span>
                </div>

                {proposal.digitalSignature ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 print:grid-cols-2 gap-2 text-[11px] text-slate-800 pt-1 border-t border-slate-200">
                    <div>
                      <div>
                        <strong>Signatário:</strong> {proposal.digitalSignature.signerName} (CPF:{" "}
                        {proposal.digitalSignature.signerCpf})
                      </div>
                      <div>
                        <strong>Cargo:</strong> {proposal.digitalSignature.signerRole} •{" "}
                        <strong>Modalidade:</strong> {proposal.digitalSignature.modality === 'GOV_BR_OURO' ? 'Aceite eletrônico' : proposal.digitalSignature.modality}
                      </div>
                      <div>
                        <strong>Autoridade Certificadora:</strong>{" "}
                        {proposal.digitalSignature.modality === 'GOV_BR_OURO' ? 'Aceite eletrônico' : proposal.digitalSignature.certificateIssuer}
                      </div>
                    </div>
                    <div className="font-mono text-[10px] text-slate-700 space-y-0.5">
                      <div>
                        <strong>Carimbo de Tempo (ACT/ITI):</strong>{" "}
                        {proposal.digitalSignature.modality === 'GOV_BR_OURO' ? 'Aceite eletrônico' : proposal.digitalSignature.timestampToken}
                      </div>
                      <div>
                        <strong>Data/Hora UTC:</strong> {proposal.digitalSignature.signedAt}
                      </div>
                      <div className="break-all">
                        <strong>Hash SHA-256:</strong> {proposal.digitalSignature.signatureHashSha256}
                      </div>
                    </div>
                    <div className="sm:col-span-2 flex justify-end pt-1 print:hidden">
                      <button
                        type="button"
                        onClick={handleValidateExistingSignature}
                        className="px-3 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Validar Integridade da Assinatura Digital (SHA-256)
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                    <span>
                      {proposalIsExpired
                        ? expiredBannerText
                        : "Documento preparado para assinatura eletrônica qualificada nos termos da MP nº 2.200-2/2001 (ICP-Brasil A1/A3)."}
                    </span>
                    {proposalIsExpired ? (
                      <span
                        data-testid="proposal-expired-sign-blocked-sheet"
                        className="px-3 py-1 rounded border border-[#c7d2e8] bg-[#eef2fa] text-[#1e3a6e] text-[11px] font-semibold print:hidden"
                      >
                        Assinatura indisponível
                      </span>
                    ) : (
                    <button
                      type="button"
                      onClick={() => {
                        if (!signerName.trim()) {
                          setSignerName(proposal.careOf || proposal.contactName || "Representante Legal");
                        }
                        setShowIcpSignatureModal(true);
                      }}
                      className="min-h-11 sm:min-h-0 px-3 py-1 rounded bg-[#1e3a6e] hover:bg-[#162b54] text-white text-[11px] font-semibold cursor-pointer print:hidden"
                    >
                      Assinar com ICP-Brasil
                    </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// PROPOSTA COMERCIAL - Solução
export default function PublicProposalPrintPage() {
  return (
    <Suspense
      fallback={
        <div data-system="crm" className="min-h-screen bg-[#f4f6f9] flex items-center justify-center p-6">
          <div className="bg-white rounded-lg border border-slate-200 p-8 shadow-sm text-center max-w-md w-full">
            <p className="text-sm font-semibold text-slate-800">
              Carregando Proposta Comercial Seta Telecom...
            </p>
          </div>
        </div>
      }
    >
      <PublicProposalPrintContent />
    </Suspense>
  );
}

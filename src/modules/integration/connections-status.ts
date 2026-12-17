// ============================================================================
// STI-hub — Configurações > Integrações: status das conexões com outros apps.
//
// Monta, a partir de fatos já apurados no servidor, a lista de conexões que o painel mostra.
// Nunca devolve segredo: só "configurado ou não", contagens e datas.
// ============================================================================

export type ConnectionState = 'CONECTADO' | 'PARCIAL' | 'DESLIGADO' | 'ATENCAO' | 'DISPONIVEL';

export interface ConnectionDetail {
  label: string;
  value: string;
}

export interface ConnectionStatus {
  id: 'GESTAOCLICK' | 'HUBSPOT' | 'CHATWOOT' | 'MICROSOFT_365' | 'EMAIL_ENVIO' | 'MCP_API';
  name: string;
  description: string;
  state: ConnectionState;
  /** Frase curta do estado (ex.: "Conectado", "Falta configurar o token"). */
  summary: string;
  details: ConnectionDetail[];
  /** Item de Configurações onde a conexão é gerenciada (quando houver). */
  manageSettingsItemId?: string;
  /** Onde gerenciar, em texto, quando não é um item de Configurações. */
  manageHint?: string;
}

export interface ConnectionFacts {
  gestaoClick: {
    credentialsConfigured: boolean;
    storeName?: string;
    lastSyncAt?: string;
    proposalExportEnabled: boolean;
  };
  hubspot: {
    tokenConfigured: boolean;
    importedActivities?: number;
  };
  chatwoot: {
    configured: boolean;
    origin?: string | null;
  };
  microsoft365: {
    appConfigured: boolean;
    encKeyConfigured: boolean;
    calendarSync: boolean;
    mailboxesActive: number;
    mailboxesReconnect: number;
  };
  emailSending: {
    resendConfigured: boolean;
    smtpConfigured: boolean;
    fromEmail?: string;
  };
}

function fmtDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;
}

export function buildConnectionsStatus(f: ConnectionFacts): ConnectionStatus[] {
  const out: ConnectionStatus[] = [];

  // GestãoClick (ERP)
  {
    const g = f.gestaoClick;
    const details: ConnectionDetail[] = [];
    if (g.storeName) details.push({ label: 'Loja', value: g.storeName });
    const last = fmtDate(g.lastSyncAt);
    details.push({ label: 'Última sincronização', value: last || 'Nenhuma registrada' });
    details.push({ label: 'Envio de propostas', value: g.proposalExportEnabled ? 'Ligado' : 'Desligado' });
    out.push({
      id: 'GESTAOCLICK',
      name: 'GestãoClick (ERP)',
      description: 'Clientes, produtos, orçamentos, contratos e financeiro do ERP.',
      state: g.credentialsConfigured ? 'CONECTADO' : 'DESLIGADO',
      summary: g.credentialsConfigured ? 'Credenciais configuradas' : 'Credenciais do GestãoClick não configuradas',
      details,
      manageHint: 'Sincronização em ERP > Configurações.',
    });
  }

  // HubSpot
  {
    const h = f.hubspot;
    const details: ConnectionDetail[] = [];
    if (typeof h.importedActivities === 'number') {
      details.push({ label: 'Histórico importado', value: plural(h.importedActivities, 'atividade', 'atividades') });
    }
    out.push({
      id: 'HUBSPOT',
      name: 'HubSpot',
      description: 'Importação de contatos, empresas, negócios e do histórico de atividades.',
      state: h.tokenConfigured ? 'CONECTADO' : 'DESLIGADO',
      summary: h.tokenConfigured ? 'Token configurado' : 'Token do HubSpot não configurado',
      details,
      manageHint: 'Importação do histórico em Data Health do CRM.',
    });
  }

  // Chatwoot
  {
    const c = f.chatwoot;
    const details: ConnectionDetail[] = [];
    if (c.origin) details.push({ label: 'Endereço', value: c.origin.replace(/^https:\/\//, '') });
    out.push({
      id: 'CHATWOOT',
      name: 'Chatwoot',
      description: 'Painel do STI-hub dentro das conversas para criar e enviar propostas.',
      state: c.configured ? 'CONECTADO' : 'DESLIGADO',
      summary: c.configured ? 'Conta e token configurados' : 'Chatwoot não configurado',
      details,
      manageHint: 'O painel é cadastrado no Chatwoot como Dashboard App.',
    });
  }

  // Microsoft 365
  {
    const m = f.microsoft365;
    const ready = m.appConfigured && m.encKeyConfigured;
    const details: ConnectionDetail[] = [
      { label: 'Caixas conectadas', value: plural(m.mailboxesActive, 'caixa', 'caixas') },
    ];
    if (m.mailboxesReconnect > 0) {
      details.push({ label: 'Precisam reconectar', value: plural(m.mailboxesReconnect, 'caixa', 'caixas') });
    }
    details.push({ label: 'Agenda', value: m.calendarSync ? 'Sincronizando reuniões' : 'Desligada' });
    let state: ConnectionState = 'DESLIGADO';
    let summary = 'Aplicativo do Microsoft 365 não configurado';
    if (ready) {
      if (m.mailboxesReconnect > 0) {
        state = 'ATENCAO';
        summary = 'Há caixas que precisam reconectar';
      } else if (m.mailboxesActive > 0) {
        state = 'CONECTADO';
        summary = 'Caixas de e-mail conectadas';
      } else {
        state = 'PARCIAL';
        summary = 'Pronto, mas nenhuma caixa conectada ainda';
      }
    } else if (m.appConfigured) {
      state = 'ATENCAO';
      summary = 'Falta a chave de criptografia das caixas';
    }
    out.push({
      id: 'MICROSOFT_365',
      name: 'Microsoft 365 (Outlook)',
      description: 'Caixas de e-mail de cada vendedor e agenda de reuniões.',
      state,
      summary,
      details,
      manageSettingsItemId: 'tools-inbox',
    });
  }

  // Envio de e-mail (transacional)
  {
    const e = f.emailSending;
    const providers = [e.resendConfigured ? 'Resend' : '', e.smtpConfigured ? 'SMTP' : ''].filter(Boolean);
    const details: ConnectionDetail[] = [{ label: 'Provedor', value: providers.join(' + ') || 'Nenhum' }];
    if (e.fromEmail) details.push({ label: 'Remetente', value: e.fromEmail });
    out.push({
      id: 'EMAIL_ENVIO',
      name: 'Envio de e-mail do sistema',
      description: 'Códigos de acesso, convites e avisos enviados pelo STI-hub.',
      state: providers.length > 0 ? 'CONECTADO' : 'DESLIGADO',
      summary: providers.length > 0 ? `Enviando por ${providers.join(' e ')}` : 'Nenhum provedor de envio configurado',
      details,
      manageSettingsItemId: 'account-security',
    });
  }

  // MCP e chaves de API (as contagens vêm do próprio painel, que já lê /api/iam/integration-keys)
  out.push({
    id: 'MCP_API',
    name: 'API e MCP',
    description: 'Acesso do Claude, ChatGPT e outros sistemas ao STI-hub por chave de API.',
    state: 'DISPONIVEL',
    summary: 'Servidor MCP ativo. Crie e revogue as chaves em API e MCP.',
    details: [],
    manageSettingsItemId: 'account-mcp',
  });

  return out;
}

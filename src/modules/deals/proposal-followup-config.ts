// STI-hub — Sequência automática de follow-up por e-mail após "Proposta Enviada".
// Toda a agenda, as etapas-gatilho, a janela comercial e os modelos padrão ficam neste arquivo.

/** Flag desligada por padrão: nada é inscrito nem enviado até o Marcéllo ligar. */
export const FOLLOWUP_SEQUENCE_FLAG = 'FOLLOWUP_SEQUENCE_ENABLED';

export function isProposalFollowupEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = String(env[FOLLOWUP_SEQUENCE_FLAG] || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'on' || v === 'yes';
}

export const FOLLOWUP_TIMEZONE = 'America/Sao_Paulo';
export const FOLLOWUP_BUSINESS_START = '08:30';
export const FOLLOWUP_BUSINESS_END = '18:00';
/** Máximo de envios por execução do cron (idempotente: nunca 2 da mesma etapa). */
/** Teto por execução diária (cron 09:00 Brasília, seg–sex). Um envio por inscrição/dia; 50 cobre o lote de segunda e atrasos. */
export const FOLLOWUP_MAX_SENDS_PER_RUN = 50;

/**
 * Dias após a entrada na etapa-gatilho. 9 e-mails em 7 semanas, com o intervalo
 * aumentando (semana 1: D2 e D5; depois 3, 5, 7, 8 e 9 dias).
 */
export const FOLLOWUP_SCHEDULE_OFFSET_DAYS: readonly number[] = [2, 5, 9, 12, 17, 24, 32, 40, 49];

export const FOLLOWUP_TEMPLATE_IDS: readonly string[] = FOLLOWUP_SCHEDULE_OFFSET_DAYS.map(
  (d) => `tpl-proposta-followup-d${String(d).padStart(2, '0')}`
);

/** Feriados nacionais (e SP) usados para pular o envio. */
export const FOLLOWUP_HOLIDAYS: readonly string[] = [
  '2026-01-01', '2026-02-16', '2026-02-17', '2026-04-03', '2026-04-21', '2026-05-01',
  '2026-06-04', '2026-09-07', '2026-10-12', '2026-11-02', '2026-11-15', '2026-11-20', '2026-12-25',
  '2027-01-01', '2027-02-08', '2027-02-09', '2027-03-26', '2027-04-21', '2027-05-01',
  '2027-06-17', '2027-09-07', '2027-10-12', '2027-11-02', '2027-11-15', '2027-11-20', '2027-12-25',
];

export interface FollowupTriggerStage {
  pipelineId: string;
  pipelineName: string;
  stageId: string;
  stageName: string;
  /** 'exact' = o nome pede "Proposta Enviada"; 'equivalent' = etapa equivalente do funil. */
  match: 'exact' | 'equivalent';
}

/**
 * Pipeline 2 tem "Proposta Enviada" (id stage-proposal); Pipeline 1 (Locação) tem a mesma etapa
 * com id stage-loc-proposal (funis unificados, 11/12/2026).
 * Pipeline 3 não tem esse nome: usamos a etapa equivalente de proposta.
 * Pipeline 4 (Cotações & Compras / fornecedores) não tem etapa de proposta ao cliente — fora da sequência.
 * FUP e Final FuP não inscrevem: só mantêm a sequência já iniciada em Proposta Enviada.
 */
export const FOLLOWUP_TRIGGER_STAGES: readonly FollowupTriggerStage[] = [
  {
    pipelineId: 'pipe-enterprise-b2b',
    pipelineName: 'Pipeline 2: Venda de Equipamentos',
    stageId: 'stage-proposal',
    stageName: 'Proposta Enviada',
    match: 'exact',
  },
  {
    pipelineId: 'pipeline-locacao-equipamentos',
    pipelineName: 'Pipeline 1: Locação & Serviços',
    // Unificação 11/12/2026: Locação tem as mesmas 9 etapas de Vendas (IDs stage-loc-*).
    stageId: 'stage-loc-proposal',
    stageName: 'Proposta Enviada',
    match: 'exact',
  },
  {
    pipelineId: 'pipeline-expansao-renovacao',
    pipelineName: 'Pipeline 3: Expansão, Aditivos & Renovação',
    stageId: 'stage-exp-proposta',
    stageName: '2. Proposta de Aditivo / Upgrade',
    match: 'equivalent',
  },
];

export interface FollowupTemplateDraft {
  id: string;
  name: string;
  subject: string;
  body: string;
}

export const FOLLOWUP_DEFAULT_TEMPLATES: readonly FollowupTemplateDraft[] = [
  {
    id: 'tpl-proposta-followup-d02',
    name: 'Follow-up proposta — D2 (1ª semana)',
    subject: 'Proposta comercial — {empresa}',
    body: `Olá, {contato}. Tudo bem?

Enviei no dia {data_envio} a proposta comercial da Seta Telecom | Seta IT referente a {solucao}. Queremos só confirmar se recebeu e se podemos ajudar em alguma dúvida.

A proposta está neste link: {link_proposta}

Fico à disposição.

Abraço,
{vendedor}`,
  },
  {
    id: 'tpl-proposta-followup-d05',
    name: 'Follow-up proposta — D5 (1ª semana)',
    subject: 'Conseguiu analisar a proposta de {solucao}?',
    body: `Olá, {contato}.

Passando para saber se você ou o time já tiveram a chance de analisar a proposta de {solucao}.

Caso necessite, posso esclarecer algum ponto ou ajustar o escopo.

Link: {link_proposta}

Abraço,
{vendedor}`,
  },
  {
    id: 'tpl-proposta-followup-d09',
    name: 'Follow-up proposta — D9 (2ª semana)',
    subject: 'Posso ajudar com a proposta da {empresa}?',
    body: `Olá, {contato}, tudo bem?

Imaginei que a agenda esteja corrida, então deixo de novo o link da proposta de {solucao}: {link_proposta}

Se preferir, marcamos 15 minutos para revisar juntos.

Abraço,
{vendedor}`,
  },
  {
    id: 'tpl-proposta-followup-d12',
    name: 'Follow-up proposta — D12 (2ª semana)',
    subject: 'Proposta Seta Telecom | Seta IT — {empresa}',
    body: `Olá, {contato}.

Só confirmando se a proposta de {solucao} segue em avaliação. Há algum ponto técnico ou comercial em que eu possa ajudar?

Link: {link_proposta}

Abraço,
{vendedor}`,
  },
  {
    id: 'tpl-proposta-followup-d17',
    name: 'Follow-up proposta — D17 (3ª semana)',
    subject: 'Atualização da proposta — {empresa}',
    body: `Olá, {contato}.

A proposta de {solucao} continua válida. Se o contexto mudou, podemos revisar valores, prazo ou escopo sem compromisso.

Link: {link_proposta}

Abraço,
{vendedor}`,
  },
  {
    id: 'tpl-proposta-followup-d24',
    name: 'Follow-up proposta — D24 (4ª semana)',
    subject: '{contato}, como está a decisão sobre {solucao}?',
    body: `Olá, {contato}.

Queria saber se {solucao} ainda está no radar da {empresa}. Se sim, sigo à disposição para os próximos passos. Se não for o momento, também agradeço o retorno.

Link: {link_proposta}

Abraço,
{vendedor}`,
  },
  {
    id: 'tpl-proposta-followup-d32',
    name: 'Follow-up proposta — D32 (5ª semana)',
    subject: 'Proposta Seta Telecom | Seta IT — {solucao}',
    body: `Olá, {contato}.

{vantagem}

A proposta de {solucao} segue disponível em {link_proposta}. Quando fizer sentido retomar, é só responder este e-mail.

Abraço,
{vendedor}`,
  },
  {
    id: 'tpl-proposta-followup-d40',
    name: 'Follow-up proposta — D40 (6ª semana)',
    subject: '{solucao} — {empresa}',
    body: `Olá, {contato}.

{vantagem_2}

Passando só para não deixar a conversa sem um fechamento. Se a {empresa} quiser retomar a proposta, estou à disposição.

Link: {link_proposta}

Abraço,
{vendedor}`,
  },
  {
    id: 'tpl-proposta-followup-d49',
    name: 'Follow-up proposta — D49 (encerramento)',
    subject: 'Último contato sobre a proposta — {empresa}',
    body: `Olá, {contato}.

Este é o último e-mail automático sobre a proposta de {solucao}. Caso o tema volte à pauta, pode me escrever quando quiser.

Se vocês já fecharam com outra empresa, agradeço se puder me contar o motivo em poucas palavras. Isso nos ajuda a melhorar nosso processo comercial e a ficar mais competitivos.

Link: {link_proposta}

Obrigado pelo tempo e um abraço,
{vendedor}`,
  },
];

/**
 * E-mail de feedback (único): sai na próxima execução do cron depois que um negócio
 * com a sequência ativa ou pausada é marcado como perdido.
 */
export const FOLLOWUP_LOST_FEEDBACK_TEMPLATE: FollowupTemplateDraft = {
  id: 'tpl-proposta-feedback-perdido',
  name: 'Follow-up proposta — feedback de negócio perdido',
  subject: 'Um pedido rápido sobre a proposta de {solucao}',
  body: `Olá, {contato}.

Vi que a proposta de {solucao} não seguiu adiante. Obrigado pela oportunidade de apresentá-la.

Se puder, me conte em poucas palavras por que não fomos a escolha: preço, prazo, escopo ou outro motivo. Esse retorno nos ajuda a melhorar nosso processo comercial e a ficar mais competitivos.

Abraço,
{vendedor}`,
};

/** Frases de vantagem por Solução do negócio ({vantagem} no D32, {vantagem_2} no D40). */
export interface FollowupSolutionAdvantage {
  /** Trechos (sem acento, minúsculos) que casam com o valor ou o rótulo da Solução. */
  match: readonly string[];
  vantagem: string;
  vantagem2: string;
}

export const FOLLOWUP_SOLUTION_ADVANTAGES: readonly FollowupSolutionAdvantage[] = [
  {
    match: ['seminov'],
    vantagem: 'Os equipamentos seminovos têm 1 ano de garantia e custam bem menos que os novos.',
    vantagem2: 'É uma forma de ampliar ou repor a rede com economia, usando equipamento testado.',
  },
  {
    match: ['locacao', 'cisco'],
    vantagem: 'Na locação, a {empresa} tem os equipamentos sem investimento inicial, com uma mensalidade fixa que entra no orçamento operacional.',
    vantagem2: 'Com a locação, renovar a tecnologia fica simples: ao fim do contrato, dá para trocar por equipamentos mais novos sem uma nova compra.',
  },
  {
    match: ['venda de equipamentos novos', 'venda de switches', 'venda de produtos'],
    vantagem: 'Os equipamentos novos vêm com a garantia do fabricante.',
    vantagem2: 'Garantimos a procedência dos equipamentos e acompanhamos a entrega até a instalação.',
  },
  {
    match: ['smartnet', 'juniper', 'licenca', 'garantia'],
    vantagem: 'Com o contrato de suporte em dia, a {empresa} tem troca de peças e atualizações do fabricante quando precisar.',
    vantagem2: 'Evita que um equipamento crítico da rede fique sem cobertura.',
  },
  {
    match: ['spare'],
    vantagem: 'Ter a peça de reposição à mão reduz o tempo de parada se um equipamento falhar.',
    vantagem2: 'Sai mais barato manter a peça reserva do que parar a operação esperando a compra.',
  },
  {
    match: ['servico', 'professional'],
    vantagem: 'Nossa equipe técnica executa o projeto com escopo e prazo definidos na proposta.',
    vantagem2: 'A {empresa} ganha uma equipe especializada sem precisar contratar para um projeto pontual.',
  },
  {
    match: ['aws'],
    vantagem: 'Na AWS, a {empresa} paga pelo que usa e cresce sem comprar servidores.',
    vantagem2: 'Nossa equipe ajuda a dimensionar o ambiente para não pagar por capacidade parada.',
  },
];

export const FOLLOWUP_DEFAULT_ADVANTAGE: Omit<FollowupSolutionAdvantage, 'match'> = {
  vantagem: 'A proposta foi montada para o cenário da {empresa} e podemos ajustá-la se algo mudou.',
  vantagem2: 'Mantemos as condições da proposta e podemos rever prazo ou escopo se precisar.',
};

/**
 * Lista de negócios de teste (ids separados por vírgula ou espaço). Com ela definida, só
 * esses negócios entram na sequência; vazia = todos os elegíveis.
 */
export const FOLLOWUP_ONLY_DEALS_FLAG = 'FOLLOWUP_ONLY_DEAL_IDS';

export function followupOnlyDealIds(env: NodeJS.ProcessEnv = process.env): Set<string> | null {
  const list = String(env[FOLLOWUP_ONLY_DEALS_FLAG] || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? new Set(list) : null;
}

export type FollowupStopReason =
  | 'EMAIL_REPLY'
  | 'EMAIL_CLICK'
  | 'PROPOSAL_VIEW'
  | 'PROPOSAL_ACCEPT'
  | 'STAGE_CHANGED'
  | 'DEAL_WON'
  | 'DEAL_LOST'
  | 'MANUAL_PAUSE'
  | 'UNSUBSCRIBED'
  | 'NO_VALID_EMAIL'
  | 'OWNER_MAILBOX_UNAVAILABLE'
  | 'COMPLETED';

export const FOLLOWUP_STOP_LABEL: Record<FollowupStopReason, string> = {
  EMAIL_REPLY: 'O cliente respondeu ao e-mail',
  EMAIL_CLICK: 'O cliente clicou em um link do e-mail',
  PROPOSAL_VIEW: 'O cliente visualizou a proposta pelo link (não para a sequência)',
  PROPOSAL_ACCEPT: 'O cliente aceitou a proposta',
  STAGE_CHANGED: 'O negócio mudou de etapa',
  DEAL_WON: 'O negócio foi ganho',
  DEAL_LOST: 'O negócio foi perdido',
  MANUAL_PAUSE: 'O vendedor pausou a sequência',
  UNSUBSCRIBED: 'O contato cancelou a inscrição ou o consentimento LGPD',
  NO_VALID_EMAIL: 'Contato sem e-mail válido',
  OWNER_MAILBOX_UNAVAILABLE: 'Dono sem caixa conectada ou não identificado',
  COMPLETED: 'A sequência de 9 e-mails foi concluída',
};

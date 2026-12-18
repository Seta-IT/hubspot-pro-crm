// Textos padrão do e-mail de proposta por tipo de orçamento (aprovados pelo Marcelo em 17/12/2026).
// Sem dependências: o servidor usa para gravar os modelos em Configurações > Modelos de e-mail.
export type ProposalEmailBudgetType = 'PRODUTOS' | 'SPARE_PARTS' | 'LOCACAO' | 'SERVICOS' | 'CONJUNTO';

export interface ProposalEmailTemplateDef {
  id: string;
  budgetType: ProposalEmailBudgetType;
  name: string;
  subject: string;
  body: string;
}

const SIGNATURE = `Atenciosamente,
{{sender.name}}
Seta Telecom | Seta IT
{{sender.phone}} | {{sender.email}}`;

export const PROPOSAL_EMAIL_TEMPLATES: readonly ProposalEmailTemplateDef[] = [
  {
    id: 'tpl-proposta-produtos',
    budgetType: 'PRODUTOS',
    name: 'Proposta: Produtos (venda)',
    subject: 'Proposta Seta Telecom nº {{proposal.code}}: fornecimento de equipamentos | {{company.name}}',
    body: `Olá, {{contact.firstName}},

Conforme conversamos, segue a proposta da Seta Telecom para o fornecimento dos equipamentos da {{company.name}}.

• Proposta: nº {{proposal.code}}
• Valor total: {{proposal.total}}
• Prazo de entrega: {{proposal.deliveryLeadTime}}
• Validade da proposta: {{proposal.validUntil}}

No link abaixo estão os itens, as condições de pagamento e o frete. Por ele você também pode aprovar a proposta on-line:
{{proposal.link}}

Os equipamentos são faturados com NF-e e têm garantia do fabricante. Se precisar ajustar modelo ou quantidade, é só responder este e-mail.

${SIGNATURE}`,
  },
  {
    id: 'tpl-proposta-spare-parts',
    budgetType: 'SPARE_PARTS',
    name: 'Proposta: Spare Parts',
    subject: 'Proposta Seta Telecom nº {{proposal.code}}: spare parts | {{company.name}}',
    body: `Olá, {{contact.firstName}},

Segue a proposta de spare parts para manter o ambiente da {{company.name}} com peças de reposição à mão e reduzir o tempo de parada em caso de falha.

• Proposta: nº {{proposal.code}}
• Valor total: {{proposal.total}}
• Prazo de entrega: {{proposal.deliveryLeadTime}}
• Validade da proposta: {{proposal.validUntil}}

A lista de peças, as quantidades e as condições estão no link, onde você também pode aprovar a proposta:
{{proposal.link}}

Se quiser revisar a lista com o nosso time técnico antes de aprovar, marcamos uma conversa rápida.

${SIGNATURE}`,
  },
  {
    id: 'tpl-proposta-locacao',
    budgetType: 'LOCACAO',
    name: 'Proposta: Locação',
    subject: 'Proposta Seta Telecom nº {{proposal.code}}: locação de equipamentos | {{company.name}}',
    body: `Olá, {{contact.firstName}},

Segue a proposta de locação de equipamentos da Seta Telecom para a {{company.name}}.

• Proposta: nº {{proposal.code}}
• Mensalidade: {{proposal.monthly}}
• Taxa de implantação: {{proposal.setup}}
• Prazo do contrato: {{proposal.contractMonths}} meses
• Validade da proposta: {{proposal.validUntil}}

Na locação, os equipamentos, o suporte e a substituição em caso de defeito seguem o SLA descrito na proposta, sem investimento inicial em compra de hardware. Por ser locação de bens móveis, não há incidência de ISS (LC 116/2003 e Súmula Vinculante 31 do STF).

Os detalhes e o aceite on-line estão no link:
{{proposal.link}}

Fico à disposição para qualquer dúvida.

${SIGNATURE}`,
  },
  {
    id: 'tpl-proposta-servicos',
    budgetType: 'SERVICOS',
    name: 'Proposta: Serviços',
    subject: 'Proposta Seta Telecom nº {{proposal.code}}: {{proposal.serviceType}} | {{company.name}}',
    body: `Olá, {{contact.firstName}},

Segue a proposta de {{proposal.serviceType}} da Seta Telecom para a {{company.name}}.

• Proposta: nº {{proposal.code}}
• Valor: {{proposal.total}}
• Validade da proposta: {{proposal.validUntil}}

No link estão o escopo, as etapas e as condições comerciais, e por ele você pode aprovar a proposta on-line:
{{proposal.link}}

O serviço é faturado com NFS-e. Se quiser alinhar o escopo ou a agenda de execução com o nosso time técnico, é só responder este e-mail.

${SIGNATURE}`,
  },
  {
    id: 'tpl-proposta-conjunto',
    budgetType: 'CONJUNTO',
    name: 'Proposta: Conjunto (equipamentos + serviços)',
    subject: 'Proposta Seta Telecom nº {{proposal.code}}: solução completa | {{company.name}}',
    body: `Olá, {{contact.firstName}},

Segue a proposta da Seta Telecom para a {{company.name}}, reunindo equipamentos e serviços numa única solução.

• Proposta: nº {{proposal.code}}
• Mensalidade: {{proposal.monthly}}
• Valor único (equipamentos e implantação): {{proposal.setup}}
• Prazo do contrato: {{proposal.contractMonths}} meses
• Validade da proposta: {{proposal.validUntil}}

No link você vê cada parte da solução separada, com a sua forma de faturamento, e pode aprovar a proposta on-line:
{{proposal.link}}

Fico à disposição para apresentar a proposta à sua equipe, se ajudar.

${SIGNATURE}`,
  },
];

export const PROPOSAL_EMAIL_TEMPLATE_IDS: readonly string[] = PROPOSAL_EMAIL_TEMPLATES.map((t) => t.id);

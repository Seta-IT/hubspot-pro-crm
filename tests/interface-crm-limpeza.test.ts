// Interface do CRM, fases 1 e 2 (17/12): casca azul-escuro com laranja só de destaque,
// barra de contexto limpa, frase normal em vez de CAIXA ALTA e tipos de atividade em português.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { activityTypeLabel } from '../src/app/lib/contact-record';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const css = read('src/app/globals.css');
const page = read('src/app/page.tsx');
const sidebar = read('src/app/components/CrmSidebar.tsx');
const feed = read('src/app/components/record-page/RecordActivityFeed.tsx');
const contactDrawer = read('src/app/components/ContactDetailDrawer.tsx');
const tasksPanel = read('src/app/components/HubSpotEmailAndTasksPanel.tsx');
const home = read('src/app/components/OverviewAiCopilotTab.tsx');

describe('Interface do CRM: casca (fase 1)', () => {
  it('menu lateral usa token próprio e o item ativo é marcado pelo accent', () => {
    assert.match(sidebar, /bg-\[var\(--sti-sidebar-crm\)\]/);
    assert.ok(!sidebar.includes('bg-[image:var(--sti-header-crm)]'));
    assert.match(sidebar, /shadow-\[inset_3px_0_0_var\(--sti-accent\)\]/);
  });
  it('barra do CRM sem selos de contagem, KPIs no topo, e-mail de exemplo ou seletor global', () => {
    for (const t of ['Contatos CRM\n', 'Empresas CRM\n', 'Negócios Ativos', 'Data Health CRM:', 'Forecast CRM:', 'Saúde CRM:', 'Enviar E-mail ao Cliente', 'Seletor Global de Pipeline', 'MUNDIVOX']) {
      assert.ok(!page.includes(t), `não deveria ter "${t.trim()}"`);
    }
    assert.ok(page.includes('+ Novo negócio'));
  });
  it('caminho da página sem jargão', () => {
    assert.ok(page.includes("? 'Início'"));
    assert.ok(!page.includes("'Dashboard CRM'"));
    assert.ok(!page.includes("'Sales Hub (Pipelines)'"));
  });
});

describe('Interface do CRM: textos e tipografia (fase 2)', () => {
  it('frase normal só dentro da área do CRM', () => {
    assert.ok(page.includes('data-crm-workspace'));
    assert.match(css, /\[data-crm-workspace\] \.uppercase \{\s*text-transform: none;/);
    assert.ok(!/^\.uppercase/m.test(css), 'não mexe no ERP nem em documentos impressos');
  });
  it('peso 600 só em títulos; botões, rótulos e abas em 500', () => {
    assert.match(css, /h1, h2, h3, h4, h5, h6, strong, b \{\s*font-weight: 600;/);
    assert.match(css, /\[role="option"\] \{\s*font-weight: 500;/);
  });
  it('títulos do Início e das tarefas sem "(CRM)", "(Sales Hub)" ou "STI HUB CRM"', () => {
    assert.ok(!home.includes('Dashboard Exclusivo CRM'));
    assert.ok(!/>[^<]*\((CRM|Sales Hub)\)\s*</.test(home));
    assert.ok(!tasksPanel.includes('Follow-ups STI HUB CRM'));
  });
  it('linha do tempo usa rótulo em português, não o código do tipo', () => {
    assert.ok(feed.includes('activityTypeLabel('));
    assert.ok(!feed.includes('|| it.sourceType}'));
    assert.ok(contactDrawer.includes('{activityTypeLabel(evt.type)}'));
  });
  it('activityTypeLabel traduz os tipos conhecidos e humaniza os desconhecidos', () => {
    assert.equal(activityTypeLabel('HEALTH_ALERT'), 'Alerta de qualidade de dados');
    assert.equal(activityTypeLabel('STAGE_CHANGE'), 'Mudança de etapa');
    assert.equal(activityTypeLabel('meeting'), 'Reunião');
    assert.equal(activityTypeLabel('TICKET_EVENT'), 'Chamado');
    assert.equal(activityTypeLabel('ALGUM_TIPO_NOVO'), 'Algum tipo novo');
    assert.equal(activityTypeLabel(''), 'Atividade');
    assert.equal(activityTypeLabel(undefined), 'Atividade');
  });
});

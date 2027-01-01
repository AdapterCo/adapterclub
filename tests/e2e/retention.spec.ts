import { DEFAULT_POINTS_RULES } from '@club/contracts';
import { expect, type Page, test } from '@playwright/test';
import { ADMIN, audit, confirmEmail, confirmInStore, join, mobile, send } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

let owner: Page;
let accepts: Page;
let refuses: Page;
let link: string;
const dialog = () => owner.getByRole('dialog');
const panel = (title: string) => owner.locator('section').filter({ has: owner.getByRole('heading', { name: title, exact: true }) });
const view = (name: string) => owner.getByRole('button', { name, exact: true }).click();

test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext({ locale: 'pt-BR' })).newPage();
  [accepts, refuses] = [await mobile(browser), await mobile(browser)];
  await send(owner, ADMIN, 'POST', '/auth/staff/register', { name: 'Dona das Campanhas', email: 'dona.campanhas@exemplo.test', password: 'senha-ficticia-123' });
  await confirmEmail(owner, 'dona.campanhas@exemplo.test');
  await send(owner, ADMIN, 'POST', '/tenants', { name: 'Pet Modelo', segment: 'Pet shop', unitName: 'Matriz' });
  const { id } = await send<{ id: string }>(owner, ADMIN, 'POST', '/tenant/programs', { type: 'points', name: 'Pontos', rules: DEFAULT_POINTS_RULES });
  await send(owner, ADMIN, 'POST', `/tenant/programs/${id}/publish`);
  await send(owner, ADMIN, 'POST', '/tenant/branding/publish');
  await send(owner, ADMIN, 'POST', '/tenant/publication', { status: 'published' });
  link = (await send<{ url: string }>(owner, ADMIN, 'GET', '/tenant/capture-link')).url;
});
test.afterAll(async () => {
  for (const page of [owner, accepts, refuses]) await page.context().close();
});

test('proprietário conecta o simulador e ajusta as regras de envio', async () => {
  await owner.goto(`${ADMIN}/campanhas`);
  await expect(owner.getByText('Simulador de WhatsApp: nenhuma mensagem chega a um telefone.')).toBeVisible();
  await audit(owner, 'painel-campanhas-vazio');
  await view('WhatsApp e regras');
  await owner.getByRole('button', { name: 'Conectar simulador' }).click();
  await expect(owner.getByText('Conectada', { exact: true })).toBeVisible();
  // Sem horário de silêncio, o teste passa a qualquer hora do dia.
  await owner.getByLabel('Não enviar ofertas a partir de').fill('08:00');
  await owner.getByLabel('Voltar a enviar às').fill('08:00');
  await owner.getByRole('button', { name: 'Salvar regras' }).click();
  await expect(owner.getByText('Regras salvas.')).toBeVisible();
  await audit(owner, 'painel-campanhas-regras');
});

test('modelo passa por análise antes de poder ser enviado', async () => {
  await view('Modelos de mensagem');
  await owner.getByRole('button', { name: 'Usar texto Sentimos sua falta' }).click();
  await audit(owner, 'painel-modelo-editor');
  await owner.getByRole('button', { name: 'Salvar modelo' }).click();
  await owner.getByRole('button', { name: 'Enviar para análise' }).click();
  await expect(owner.getByText('Em análise', { exact: true })).toBeVisible();
  await owner.getByRole('button', { name: 'Verificar agora' }).click();
  await expect(owner.getByText('Aprovado', { exact: true })).toBeVisible();
  await audit(owner, 'painel-modelos');
});

test('automação ativa dá as boas-vindas a quem entra', async () => {
  await owner.goto(`${ADMIN}/automacoes`);
  await owner.getByRole('button', { name: 'Usar ideia Boas-vindas' }).click();
  await expect(owner.getByRole('button', { name: 'Salvar automação' })).toBeDisabled();
  await owner.getByRole('group', { name: 'Benefício' }).getByLabel('Benefício').selectOption('points');
  await owner.getByRole('group', { name: 'Benefício' }).getByLabel('Quantidade').fill('15');
  await owner.getByLabel('Mensagem', { exact: true }).selectOption({ index: 1 });
  await audit(owner, 'painel-automacao-editor');
  await owner.getByRole('button', { name: 'Salvar automação' }).click();
  await owner.getByRole('button', { name: 'Simular', exact: true }).click();
  await dialog().getByRole('button', { name: 'Simular agora' }).click();
  await expect(dialog().getByText('Nos últimos 30 dias')).toBeVisible();
  await dialog().getByRole('button', { name: 'Fechar' }).click();
  await owner.getByRole('button', { name: 'Ativar' }).click();
  await expect(owner.getByText('Ativa', { exact: true })).toBeVisible();

  await accepts.goto(link);
  await accepts.getByLabel(/promoções|ofertas/i).check();
  await join(accepts, 'Olga Aceita', '11900000101');
  await confirmInStore(owner, accepts);
  await refuses.goto(link);
  await join(refuses, 'Raul Recusa', '11900000102');
  await confirmInStore(owner, refuses);

  await expect(async () => {
    await owner.reload();
    await expect(owner.getByText(/Executou 2 vezes/)).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 30_000 });
  await owner.getByRole('button', { name: 'Histórico' }).click();
  // Quem não aceita ofertas ganha o benefício do mesmo jeito, só não recebe a mensagem.
  await expect(dialog().getByText(/Ganhou 15 pontos/)).toHaveCount(2);
  await expect(dialog().getByText('Não enviada')).toHaveCount(1);
  await audit(owner, 'painel-automacao-historico');
  await dialog().getByRole('button', { name: 'Fechar' }).click();
  await audit(owner, 'painel-automacoes');
});

test('campanha mostra o público, exige aprovação e chega só a quem aceitou', async () => {
  await owner.goto(`${ADMIN}/campanhas`);
  await owner.getByRole('button', { name: 'Criar campanha' }).click();
  await owner.getByLabel('Nome da campanha').fill('Volta de janeiro');
  await owner.getByRole('button', { name: 'Ver público e mensagem' }).click();
  await expect(owner.getByText(/2 clientes no público, 1 sem aceitar promoções/)).toBeVisible();
  await audit(owner, 'painel-campanha-editor');
  await owner.getByRole('button', { name: 'Salvar rascunho' }).click();
  await owner.getByRole('button', { name: 'Revisar e enviar' }).click();
  await expect(dialog().getByText('Mensagem enviada não pode ser recolhida.')).toBeVisible();
  await audit(owner, 'painel-campanha-aprovacao');
  await dialog().getByRole('button', { name: 'Aprovar e enviar para 1 cliente' }).click();
  await expect(panel('Volta de janeiro').getByText('Concluída', { exact: true })).toBeVisible({ timeout: 40_000 });
  await owner.getByRole('button', { name: 'Ver clientes' }).click();
  await expect(dialog().getByRole('link', { name: 'Olga Aceita' })).toBeVisible();
  await expect(dialog().getByRole('link', { name: 'Raul Recusa' })).toHaveCount(0);
  await dialog().getByRole('button', { name: 'Fechar' }).click();
  await audit(owner, 'painel-campanhas');
  await owner.setViewportSize({ width: 375, height: 812 });
  await audit(owner, 'painel-campanhas-celular');
  await owner.setViewportSize({ width: 1280, height: 720 });
});

test('cliente vê as mensagens e muda as preferências no cartão', async () => {
  await accepts.reload();
  await accepts.getByText('Mensagens que recebi').click();
  await expect(accepts.getByText(/Olá Olga, faz tempo/).first()).toBeVisible();
  await audit(accepts, 'cartao-mensagens');
  await accepts.getByLabel('Receber promoções de Pet Modelo pelo WhatsApp').click();
  await expect(accepts.getByLabel('Receber promoções de Pet Modelo pelo WhatsApp')).not.toBeChecked();
  await expect(accepts.getByLabel('Receber avisos sobre meus benefícios')).toBeChecked();
  await accepts.reload();
  await expect(accepts.getByLabel('Receber promoções de Pet Modelo pelo WhatsApp')).not.toBeChecked();
});

test('perfil e relatório mostram o que foi enviado', async () => {
  await owner.goto(`${ADMIN}/clientes`);
  await owner.getByRole('link', { name: 'Olga Aceita' }).click();
  await view('Mensagens');
  await expect(owner.getByText(/Não aceita promoções e recebe avisos/)).toBeVisible();
  await expect(owner.getByText('Volta de janeiro')).toBeVisible();
  await audit(owner, 'painel-cliente-mensagens');
  await owner.goto(`${ADMIN}/relatorios`);
  await view('Campanhas');
  await expect(owner.getByRole('rowheader', { name: 'Volta de janeiro' })).toBeVisible();
  await audit(owner, 'painel-relatorio-campanhas');
});

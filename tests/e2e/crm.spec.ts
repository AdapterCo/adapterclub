import { DEFAULT_POINTS_RULES } from '@club/contracts';
import { expect, type Page, test } from '@playwright/test';
import { ADMIN, audit, confirmEmail, confirmInStore, join, mobile, send } from './helpers.ts';

const [REFERRER, INVITED] = ['11900000088', '11900000089'];

test.describe.configure({ mode: 'serial' });

let owner: Page;
let referrer: Page;
let invited: Page;
let link: string;
let invite: string;

const dialog = () => owner.getByRole('dialog');

test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext({ locale: 'pt-BR' })).newPage();
  [referrer, invited] = [await mobile(browser), await mobile(browser)];
  await send(owner, ADMIN, 'POST', '/auth/staff/register', { name: 'Dona do CRM', email: 'dona.crm@exemplo.test', password: 'senha-ficticia-123' });
  await confirmEmail(owner, 'dona.crm@exemplo.test');
  await send(owner, ADMIN, 'POST', '/tenants', { name: 'Salão Modelo', segment: 'Salão de beleza', unitName: 'Matriz' });
  const { id } = await send<{ id: string }>(owner, ADMIN, 'POST', '/tenant/programs', { type: 'points', name: 'Pontos', rules: DEFAULT_POINTS_RULES });
  await send(owner, ADMIN, 'POST', `/tenant/programs/${id}/publish`);
  await send(owner, ADMIN, 'POST', '/tenant/branding/publish');
  await send(owner, ADMIN, 'POST', '/tenant/publication', { status: 'published' });
  link = (await send<{ url: string }>(owner, ADMIN, 'GET', '/tenant/capture-link')).url;
});
test.afterAll(async () => {
  for (const page of [owner, referrer, invited]) await page.context().close();
});

test('proprietário cria o programa de indicações', async () => {
  await owner.goto(`${ADMIN}/indicacoes`);
  await audit(owner, 'painel-indicacoes-vazio');
  await owner.getByRole('button', { name: 'Criar programa de indicações' }).click();
  await expect(owner.getByRole('button', { name: 'Publicar regras' })).toBeDisabled();
  const benefit = (title: string) => owner.getByRole('group', { name: title });
  await benefit('Quem indica ganha').getByLabel('Benefício').selectOption('points');
  await benefit('Quem é indicado ganha').getByLabel('Benefício').selectOption('points');
  await benefit('Quem é indicado ganha').getByLabel('Quantidade').fill('20');
  await audit(owner, 'painel-indicacoes-regras');
  await owner.getByRole('button', { name: 'Publicar regras' }).click();
  await expect(owner.getByText('Quem indica ganha: 50 pontos em Pontos.')).toBeVisible();
});

test('cliente compartilha o link e o convidado se cadastra, sem ganhar nada ainda', async () => {
  await referrer.goto(link);
  await join(referrer, 'Quem Convida', REFERRER);
  invite = await referrer.getByLabel('Seu link').inputValue();
  expect(invite.startsWith(`${link}?ref=`)).toBe(true);
  await expect(referrer.getByText('Ninguém se cadastrou pelo seu link ainda.')).toBeVisible();
  await audit(referrer, 'cliente-indicar');

  await invited.goto(invite);
  await expect(invited.getByText('Você abriu um convite.')).toBeVisible();
  await audit(invited, 'cliente-convite');
  await join(invited, 'Pessoa Convidada', INVITED);
  await confirmInStore(owner, invited);
  await expect(invited.getByText('0 pontos', { exact: true })).toBeVisible();
  await referrer.reload();
  await expect(referrer.getByText('1 pessoa se cadastrou pelo seu link, 0 com benefício liberado.')).toBeVisible();
});

test('a primeira visita libera os dois benefícios', async () => {
  await owner.goto(`${ADMIN}/indicacoes`);
  await expect(owner.getByRole('listitem').getByText('Cadastro feito', { exact: true })).toBeVisible();
  const { items } = await send<{ items: { id: string; name: string }[] }>(owner, ADMIN, 'GET', '/tenant/customers?q=Convidada');
  const [unit] = await send<{ id: string }[]>(owner, ADMIN, 'GET', '/tenant/units');
  await send(owner, ADMIN, 'POST', '/tenant/visits', { customerId: items[0]!.id, unitId: unit!.id });
  await owner.reload();
  await expect(owner.getByRole('listitem').getByText('Benefício concedido', { exact: true })).toBeVisible();
  await audit(owner, 'painel-indicacoes');
  await referrer.reload();
  await expect(referrer.getByText('50 pontos', { exact: true })).toBeVisible();
  await expect(referrer.getByText(/Bônus por indicação/)).toBeVisible();
  await invited.reload();
  await expect(invited.getByText('20 pontos', { exact: true })).toBeVisible();
});

test('segmento, etiqueta e filtros encontram os clientes certos', async () => {
  await owner.goto(`${ADMIN}/segmentos`);
  await owner.getByRole('button', { name: 'Criar segmento' }).click();
  await owner.getByLabel('Nome').fill('Já vieram');
  await owner.getByLabel('Condição', { exact: true }).selectOption('frequency');
  await owner.getByLabel('Quantidade').fill('');
  await expect(owner.getByRole('button', { name: 'Ver quem entra' })).toBeDisabled();
  await owner.getByLabel('Quantidade').fill('1');
  await owner.getByRole('button', { name: 'Ver quem entra' }).click();
  await expect(owner.getByText('1 cliente de 2, agora.')).toBeVisible();
  await expect(owner.getByRole('link', { name: 'Pessoa Convidada' })).toBeVisible();
  await owner.getByRole('button', { name: 'Adicionar condição' }).click();
  await audit(owner, 'painel-segmento-editor');
  await owner.getByRole('button', { name: /Remover condição Dias sem/ }).click();
  await owner.getByRole('button', { name: 'Salvar segmento' }).click();
  await owner.getByRole('button', { name: 'Criar etiqueta' }).click();
  await owner.getByLabel('Nome da etiqueta').fill('Prefere sábado');
  await owner.getByRole('button', { name: 'Salvar etiqueta' }).click();
  await expect(owner.getByText('Prefere sábado')).toBeVisible();
  await audit(owner, 'painel-segmentos');

  await owner.getByRole('link', { name: 'Ver clientes' }).click();
  await expect(owner.getByRole('link', { name: 'Pessoa Convidada' })).toBeVisible();
  await expect(owner.getByRole('link', { name: 'Quem Convida' })).toBeHidden();
  await audit(owner, 'painel-clientes-filtros');
  await owner.getByRole('link', { name: 'Pessoa Convidada' }).click();
  await owner.getByLabel('Colocar etiqueta').selectOption({ label: 'Prefere sábado' });
  await expect(owner.getByRole('button', { name: 'Retirar etiqueta Prefere sábado' })).toBeVisible();
  await owner.getByLabel('Nova nota').fill('Gosta de ser atendida cedo.');
  await owner.getByRole('button', { name: 'Salvar nota' }).click();
  await expect(owner.getByText('Gosta de ser atendida cedo.')).toBeVisible();
  await expect(owner.getByRole('definition').filter({ hasText: 'Indicação de' })).toContainText('Quem Convida');
  await audit(owner, 'painel-cliente-crm');
  await owner.getByRole('button', { name: 'Atividades' }).click();
  await expect(owner.getByText('Visita confirmada')).toBeVisible();
  await owner.getByRole('button', { name: 'Preferências' }).click();
  await owner.getByLabel('O que lembrar no atendimento').fill('Atendimento em silêncio');
  await owner.getByRole('button', { name: 'Salvar preferências' }).click();
  await expect(owner.getByText('Preferências salvas.')).toBeVisible();
  await audit(owner, 'painel-cliente-preferencias');
});

test('relatórios e exportação', async () => {
  await owner.goto(`${ADMIN}/relatorios`);
  await expect(owner.getByRole('row', { name: /Clientes ativos 1 0/ })).toBeVisible();
  await audit(owner, 'painel-relatorio-desempenho');
  await owner.getByRole('button', { name: 'Retenção' }).click();
  await expect(owner.getByRole('row', { name: /\(atual\) 1/ })).toBeVisible();
  await audit(owner, 'painel-relatorio-retencao');
  await owner.getByRole('button', { name: 'Indicações' }).click();
  await expect(owner.getByRole('row', { name: 'Geraram benefício 1 (100%)' })).toBeVisible();
  await expect(owner.getByText('70 pontos', { exact: true })).toBeVisible();
  await audit(owner, 'painel-relatorio-indicacoes');
  await owner.getByRole('button', { name: 'Exportar' }).click();
  await owner.getByRole('button', { name: 'Gerar arquivo' }).click();
  await expect(owner.getByText('Pronto', { exact: true })).toBeVisible();
  const [file] = await Promise.all([owner.waitForEvent('download'), owner.getByRole('link', { name: 'Baixar' }).click()]);
  expect(file.suggestedFilename()).toMatch(/^clientes-.*\.csv$/);
  await audit(owner, 'painel-exportar');
});

test('pedido de exclusão é atendido e o cliente perde o acesso ao cartão', async () => {
  await invited.getByText('Fazer um pedido sobre meus dados').click();
  await invited.getByLabel('O que você precisa').selectOption('deletion');
  await invited.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(invited.getByText('Em análise')).toBeVisible();
  await audit(invited, 'cliente-pedido-privacidade');

  await owner.goto(`${ADMIN}/pendencias`);
  await expect(owner.getByText('Exclusão de dados')).toBeVisible();
  await audit(owner, 'painel-pendencias');
  await owner.getByRole('link', { name: 'Pessoa Convidada' }).click();
  await owner.getByRole('button', { name: 'Excluir dados pessoais' }).click();
  await dialog().getByLabel('Motivo').fill('Pedido do titular');
  await dialog().getByLabel('Digite EXCLUIR para confirmar').fill('excluir');
  await dialog().getByRole('button', { name: 'Excluir dados' }).click();
  await expect(dialog().getByText('Digite EXCLUIR para confirmar').last()).toBeVisible();
  await audit(owner, 'painel-excluir-dados');
  await dialog().getByLabel('Digite EXCLUIR para confirmar').fill('EXCLUIR');
  await dialog().getByRole('button', { name: 'Excluir dados' }).click();
  await expect(owner.getByRole('heading', { name: 'Cliente removido' })).toBeVisible();
  await expect(owner.getByText('Pessoa Convidada')).toBeHidden();
  await audit(owner, 'painel-cliente-removido');
  await owner.goto(`${ADMIN}/pendencias`);
  await expect(owner.getByText('Nenhum pedido aberto.')).toBeVisible();
  await invited.reload();
  await expect(invited.getByText('Pessoa', { exact: false })).toBeHidden();
});

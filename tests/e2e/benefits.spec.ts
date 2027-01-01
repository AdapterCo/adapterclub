import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { PORTS } from '../../playwright.config.ts';
import { confirmEmail, PHONE as DEVICE } from './helpers.ts';

const ADMIN = `http://localhost:${PORTS.site}`;
const CARD = `http://localhost:${PORTS.site}`;
const API = `http://localhost:${PORTS.site}/v1`;
const PHONE = '11900000077';

test.describe.configure({ mode: 'serial' });

let owner: Page;
let customer: Page;
let link: string;

async function audit(page: Page, name: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`), name).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name}: rolagem horizontal`).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `test-results/telas/${name}.png`, fullPage: true });
}
/** Preparação pela API com a sessão da própria página. O que a fase 2 entrega é feito pela tela. */
async function send<T>(page: Page, origin: string, method: string, path: string, data?: unknown): Promise<T> {
  const res = await page.context().request.fetch(`${API}${path}`, { method, headers: { Origin: origin, 'Idempotency-Key': crypto.randomUUID() }, ...(data !== undefined && { data }) });
  expect(res.ok(), `${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json().catch(() => null)) as T;
}
async function find() {
  await owner.goto(`${ADMIN}/atendimento`);
  await owner.getByLabel('Código do cartão ou telefone').fill(PHONE);
  await owner.getByRole('button', { name: 'Buscar cliente' }).click();
  await expect(owner.getByRole('heading', { name: 'Bia Fictícia' })).toBeVisible();
}
const dialog = () => owner.getByRole('dialog');

test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext({ locale: 'pt-BR' })).newPage();
  customer = await (await browser.newContext(DEVICE)).newPage();
  await send(owner, ADMIN, 'POST', '/auth/staff/register', { name: 'Dono Fictício', email: 'dono.beneficios@exemplo.test', password: 'senha-ficticia-123' });
  await confirmEmail(owner, 'dono.beneficios@exemplo.test');
  await send(owner, ADMIN, 'POST', '/tenants', { name: 'Café Modelo', segment: 'Cafeteria', unitName: 'Praça' });
  await send(owner, ADMIN, 'POST', '/tenant/branding/publish');
  link = (await send<{ url: string }>(owner, ADMIN, 'GET', '/tenant/capture-link')).url;
});
test.afterAll(async () => {
  await owner.context().close();
  await customer.context().close();
});

test('proprietário publica pontos e cashback, oferece troca e cria cupom', async () => {
  await owner.goto(`${ADMIN}/programas`);
  for (const kind of ['pontos', 'cashback']) {
    await owner.getByRole('button', { name: `Criar programa de ${kind}` }).click();
    await owner.getByLabel('Acumular junto com outros programas').check();
    await expect(owner.getByText(kind === 'pontos' ? '100 pontos' : 'R$ 5,00', { exact: true })).toBeVisible();
    if (kind === 'cashback') {
      await owner.getByLabel('Percentual devolvido').fill('abc');
      await expect(owner.getByText('Use o formato 10,00')).toBeVisible();
      await expect(owner.getByRole('button', { name: 'Revisar e publicar' })).toBeDisabled();
      await owner.getByLabel('Percentual devolvido').fill('5');
    }
    await audit(owner, `painel-programa-${kind}`);
    await owner.getByRole('button', { name: 'Revisar e publicar' }).click();
    await dialog().getByRole('button', { name: 'Publicar programa' }).click();
    await expect(owner.getByRole('heading', { name: 'Programas de fidelidade' })).toBeVisible();
  }
  await expect(owner.getByText('Publicado', { exact: true })).toHaveCount(2);

  await owner.goto(`${ADMIN}/recompensas`);
  await owner.getByRole('button', { name: 'Cadastrar recompensa' }).click();
  await owner.getByLabel('Nome').fill('Café coado');
  await owner.getByLabel('Troca por pontos').selectOption({ label: 'Pontos' });
  await owner.getByLabel('Custo em pontos').fill('60');
  await owner.getByLabel('Estoque para troca').fill('3');
  await owner.getByLabel('Imagem (opcional)').setInputFiles({
    name: 'cafe.png', mimeType: 'image/png', buffer: await owner.screenshot({ clip: { x: 0, y: 0, width: 200, height: 200 } }),
  });
  await audit(owner, 'painel-recompensa-troca');
  await owner.getByRole('button', { name: 'Salvar recompensa' }).click();
  await expect(owner.getByText('Troca por 60 pontos, 3 em estoque')).toBeVisible();

  await owner.goto(`${ADMIN}/cupons`);
  await owner.getByRole('button', { name: 'Criar cupom' }).click();
  await owner.getByLabel('Nome da campanha').fill('Boas-vindas');
  await owner.getByLabel('Código', { exact: true }).fill('bemvindo');
  await owner.getByLabel('Permitir usar junto com cashback').check();
  await audit(owner, 'painel-cupom-editor');
  await owner.getByRole('button', { name: 'Salvar cupom' }).click();
  await owner.getByRole('button', { name: 'Ativar' }).click();
  await expect(owner.getByText('Ativo', { exact: true })).toBeVisible();
  await audit(owner, 'painel-cupons');
  await send(owner, ADMIN, 'POST', '/tenant/publication', { status: 'published' });
});

test('compra de R$ 100,00 gera 100 pontos e R$ 5,00 no cartão do cliente', async () => {
  await customer.goto(link);
  await expect(customer.getByText('Ganhe 1 ponto a cada R$ 1,00 em compras.')).toBeVisible();
  await audit(customer, 'cliente-entrada-pontos');
  const { cardId } = await send<{ cardId: string }>(customer, CARD, 'POST', `/public/establishments/${link.split('/c/')[1]}/join`, { name: 'Bia Fictícia', phone: PHONE, acceptTerms: true });
  const { code } = await send<{ code: string }>(customer, CARD, 'GET', `/me/cards/${cardId}/identification`);
  await send(owner, ADMIN, 'POST', `/tenant/customers/${cardId}/confirm`, { customerCode: code });

  await find();
  await owner.getByLabel('Valor da compra, em reais').fill('100,00');
  await owner.getByRole('button', { name: 'Conferir e registrar' }).click();
  await expect(dialog().getByText('Pontos: +100 pontos')).toBeVisible();
  await owner.getByRole('button', { name: 'Confirmar compra paga' }).dblclick();
  await expect(owner.getByText('Compra confirmada: R$ 100,00.')).toBeVisible();
  await expect(dialog()).toBeHidden();
  await audit(owner, 'painel-compra-confirmada');

  await customer.goto(`${CARD}/cartoes/${cardId}`);
  const balances = customer.getByRole('region', { name: 'Seus saldos' });
  await expect(balances.getByText('100 pontos', { exact: true })).toBeVisible();
  await expect(balances.getByText('R$ 5,00', { exact: true })).toBeVisible();
  await expect(customer.getByText('BEMVINDO')).toBeVisible();
  await expect(customer.getByText('Você já pode trocar')).toBeVisible();
  await expect(customer.getByRole('listitem').filter({ hasText: 'Compra confirmada' })).toContainText('R$ 100,00');
  await audit(customer, 'cliente-cartao-pontos');
  await customer.getByRole('link', { name: 'Meus cartões' }).click();
  await expect(customer.getByRole('link', { name: /^Café Modelo/ })).toContainText('Pontos: 100 pontos');
  await audit(customer, 'cliente-meus-cartoes-pontos');
  await customer.getByRole('link', { name: /^Café Modelo/ }).click();
  await expect(customer).toHaveURL(new RegExp(cardId));
});

test('cupom e cashback na mesma compra; corrigir libera a reserva', async () => {
  await find();
  await owner.getByLabel('Valor da compra, em reais').fill('20');
  await owner.getByRole('button', { name: 'Adicionar cupom' }).click();
  await owner.getByLabel('Código do cupom').fill('bemvindo');
  await owner.getByRole('button', { name: 'Usar R$ 5,00' }).click();
  await owner.getByRole('button', { name: 'Conferir e registrar' }).click();
  await expect(dialog().getByText('R$ 13,00', { exact: true })).toBeVisible();
  await audit(owner, 'painel-compra-revisao');
  await owner.getByRole('button', { name: 'Corrigir' }).click();
  await expect(owner.getByLabel('Valor da compra, em reais')).toHaveValue('20');
  // Reserva devolvida: o mesmo cupom de uso único passa de novo.
  await owner.getByRole('button', { name: 'Conferir e registrar' }).click();
  await owner.getByRole('button', { name: 'Confirmar compra paga' }).click();
  await expect(owner.getByText('Compra confirmada: R$ 13,00.')).toBeVisible();
});

test('troca pontos por recompensa com cancelamento e confirmação', async () => {
  await find();
  await owner.getByRole('button', { name: 'Trocar' }).click();
  await expect(dialog().getByText('Serão usados 60 pontos.')).toBeVisible();
  await owner.getByRole('button', { name: 'Cancelar resgate' }).click();
  await expect(dialog()).toBeHidden();
  await expect(owner.getByText('113 pontos', { exact: true })).toBeVisible();
  await owner.getByRole('button', { name: 'Trocar' }).click();
  await owner.getByRole('button', { name: 'Confirmar entrega' }).click();
  await expect(owner.getByText('Resgate confirmado: Café coado.')).toBeVisible();
  await expect(owner.getByText('53 pontos', { exact: true })).toBeVisible();
  await expect(owner.getByText('Faltam 7 pontos')).toBeVisible();
});

test('estorno reverte o benefício, mostra o que falta compensar e fecha no relatório', async () => {
  await owner.goto(`${ADMIN}/clientes`);
  await owner.getByRole('link', { name: /Bia Fictícia/ }).click();
  await owner.getByRole('button', { name: 'Benefícios' }).click();
  await owner.getByRole('button', { name: 'Estornar' }).last().click();
  await expect(owner.getByLabel('Valor a estornar, em reais')).toHaveValue('100,00');
  await owner.getByLabel('Motivo').fill('Produto devolvido');
  await audit(owner, 'painel-estorno');
  await owner.getByRole('button', { name: 'Confirmar estorno' }).click();
  await expect(owner.getByText('Estorno registrado. Devolva R$ 100,00 ao cliente.')).toBeVisible();
  await expect(owner.getByText('Pontos: 100 pontos revertidos, sendo 47 pontos a compensar')).toBeVisible();
  await expect(owner.getByText('Estornada', { exact: true })).toBeVisible();
  await audit(owner, 'painel-cliente-compras');

  await owner.goto(`${ADMIN}/relatorios`);
  await owner.getByRole('button', { name: 'Benefícios' }).click();
  await expect(owner.getByText('Saldos conferidos com o extrato em 1 conta.')).toHaveCount(2);
  await expect(owner.getByRole('row', { name: 'Revertido por estorno 100 pontos' })).toBeVisible();
  await audit(owner, 'painel-relatorio-beneficios');
  await owner.goto(ADMIN);
  await expect(owner.locator('dl > div', { hasText: 'Faturamento registrado' })).toContainText('R$ 13,00');
  await customer.reload();
  await expect(customer.getByText(/a compensar por uma compra devolvida/).first()).toBeVisible();
  await audit(customer, 'cliente-cartao-debito');
});

test('serviços da lista: um atendimento registra itens, valor e aparece no relatório', async () => {
  await owner.goto(`${ADMIN}/servicos`);
  for (const [name, price] of [['Café coado', '8,00'], ['Bolo do dia', '12,50']] as const) {
    await owner.getByRole('button', { name: 'Cadastrar item' }).click();
    await owner.getByLabel('Nome').fill(name);
    await owner.getByLabel('Preço em reais').fill(price);
    if (name === 'Bolo do dia') await audit(owner, 'painel-servico-editor');
    await owner.getByRole('button', { name: 'Salvar item' }).click();
    await expect(owner.getByRole('heading', { name })).toBeVisible();
  }
  await audit(owner, 'painel-servicos');

  await find();
  await owner.getByRole('button', { name: /^Café coado/ }).click();
  await owner.getByRole('button', { name: /^Café coado/ }).click();
  await owner.getByRole('button', { name: /^Bolo do dia/ }).click();
  await owner.getByRole('button', { name: 'Mudar preço de Bolo do dia' }).click();
  await owner.getByLabel('Preço de Bolo do dia, em reais').fill('10');
  await expect(owner.getByText('R$ 26,00', { exact: true })).toBeVisible();
  await audit(owner, 'painel-atendimento-itens');
  const desktop = owner.viewportSize()!;
  for (const width of [375, 320]) {
    await owner.setViewportSize({ width, height: 812 });
    await audit(owner, `painel-atendimento-itens-${width}`);
  }
  await owner.setViewportSize(desktop);
  await owner.getByRole('button', { name: 'Tirar um Café coado' }).click();
  await expect(owner.getByText('R$ 18,00', { exact: true })).toBeVisible();
  await owner.getByRole('button', { name: 'Conferir e registrar' }).click();
  await expect(dialog().getByRole('term').filter({ hasText: 'Bolo do dia' })).toBeVisible();
  await audit(owner, 'painel-atendimento-revisao-itens');
  await dialog().getByRole('button', { name: 'Confirmar compra paga' }).click();
  await expect(owner.getByText('Compra confirmada: R$ 18,00.')).toBeVisible();

  await owner.goto(`${ADMIN}/relatorios`);
  await owner.getByRole('button', { name: 'Itens vendidos' }).click();
  await expect(owner.getByRole('row', { name: /Bolo do dia.*R\$ 10,00/ })).toBeVisible();
  await audit(owner, 'painel-relatorio-itens');
  await customer.reload();
  await expect(customer.getByRole('listitem').filter({ hasText: 'Compra confirmada: Café coado, Bolo do dia' })).toContainText('R$ 18,00');
  await owner.goto(`${ADMIN}/clientes`);
  await owner.getByRole('link', { name: 'Bia Fictícia' }).click();
  await owner.getByRole('button', { name: 'Benefícios' }).click();
  await expect(owner.getByText('Café coado, Bolo do dia', { exact: true })).toBeVisible();
  await audit(owner, 'painel-cliente-compras-itens');
});

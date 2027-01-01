/** Conta protegida, auditoria, telas estreitas, teclado e rede instável. */
import { expect, type Page, test } from '@playwright/test';
import { stepAt, totp } from '../../packages/domain/src/totp.ts';
import { ADMIN, audit, send } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

const EMAIL = 'dona.segura@exemplo.test';
const PASSWORD = 'senha-ficticia-123';
const blocked: string[] = [];
let page: Page;
let recovery: string;

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ locale: 'pt-BR' })).newPage();
  page.on('console', (m) => { if (/Content.Security.Policy/i.test(m.text())) blocked.push(m.text()); });
  await send(page, ADMIN, 'POST', '/auth/staff/register', { name: 'Dona Segura', email: EMAIL, password: PASSWORD });
  await send(page, ADMIN, 'POST', '/tenants', { name: 'Ateliê Seguro', segment: 'Salão de beleza', unitName: 'Centro' });
});
test.afterAll(() => page.context().close());

const signIn = async () => {
  await page.goto(`${ADMIN}/entrar`);
  await page.getByLabel('E-mail').fill(EMAIL);
  await page.getByLabel('Senha').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Confirme que é você' })).toBeVisible();
};

test('dona liga a verificação em duas etapas e guarda os códigos', async () => {
  await page.goto(ADMIN);
  await page.getByRole('link', { name: 'Segurança da conta' }).click();
  await audit(page, 'conta-seguranca');
  await page.getByLabel('Confirme sua senha').fill('errada-errada');
  await page.getByRole('button', { name: 'Começar' }).click();
  await expect(page.getByText('Senha incorreta')).toBeVisible();
  await page.getByLabel('Confirme sua senha').fill(PASSWORD);
  await page.getByRole('button', { name: 'Começar' }).click();
  await expect(page.getByRole('img', { name: 'QR para o aplicativo autenticador' })).toBeVisible();
  const secret = (await page.getByText('Digite esta chave').locator('span').innerText()).replaceAll(' ', '');
  await page.getByLabel('Código que apareceu no aplicativo').fill(totp(secret, stepAt(Date.now())));
  await page.getByRole('button', { name: 'Ligar verificação' }).click();
  await expect(page.getByRole('heading', { name: 'Guarde os códigos de recuperação' })).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveCount(8);
  recovery = await page.getByRole('listitem').first().innerText();
  await audit(page, 'conta-codigos');
  await page.getByRole('button', { name: 'Já guardei' }).click();
  await expect(page.getByText('Restam 8 códigos')).toBeVisible();
});

test('dona troca a senha sem sair da conta', async () => {
  await page.getByLabel('Senha atual').fill('errada-errada');
  await page.getByLabel('Nova senha').fill('senha-provisoria-456');
  await page.getByRole('button', { name: 'Trocar senha' }).click();
  await expect(page.getByText('Senha incorreta')).toBeVisible();
  for (const [from, to] of [[PASSWORD, 'senha-provisoria-456'], ['senha-provisoria-456', PASSWORD]] as const) {
    await page.getByLabel('Senha atual').fill(from);
    await page.getByLabel('Nova senha').fill(to);
    await page.getByRole('button', { name: 'Trocar senha' }).click();
    await expect(page.getByLabel('Senha atual')).toHaveValue('');
    await expect(page.getByText('Senha trocada.')).toBeVisible();
  }
});

test('proprietário sem duas etapas é levado a ligar antes de abrir o painel', async () => {
  // O ambiente de teste não exige; a resposta é a que staging e produção dariam. A recusa no servidor está em account.test.ts.
  await page.route('**/v1/auth/staff/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), ownerNeedsMfa: true } });
  });
  await page.goto(ADMIN);
  await expect(page.getByRole('heading', { name: 'Proteja sua conta primeiro' })).toBeVisible();
  await audit(page, 'painel-exige-duas-etapas');
  await page.getByRole('link', { name: 'Ligar a verificação em duas etapas' }).click();
  await expect(page.getByRole('heading', { name: 'Segurança da conta' })).toBeVisible();
  await page.unroute('**/v1/auth/staff/me');
});

test('entrar pede o código, recusa o errado e aceita o de recuperação', async () => {
  await page.goto(ADMIN);
  await page.getByRole('button', { name: 'Sair' }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await signIn();
  await expect(page.getByLabel('Código de verificação')).toBeFocused();
  await audit(page, 'entrar-codigo');
  await page.keyboard.type('000000');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Código incorreto ou já usado')).toBeVisible();
  await page.getByLabel('Código de verificação').fill(recovery);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Visão geral' })).toBeVisible();
});

test('auditoria mostra quem agiu', async () => {
  await page.getByRole('link', { name: 'Auditoria' }).click();
  await expect(page.getByText('Empresa criada')).toBeVisible();
  await expect(page.getByText('Dona Segura,').first()).toBeVisible();
  await audit(page, 'painel-auditoria');
});

test('todas as telas do painel cabem em 320 px, sem violação de acessibilidade nem de CSP', async () => {
  test.setTimeout(180_000);
  await page.goto(ADMIN);
  const links = page.getByRole('navigation', { name: 'Principal' }).getByRole('link');
  await expect(links.first()).toBeVisible();
  const paths = await links.evaluateAll((all) => all.map((a) => a.getAttribute('href')!));
  expect(paths.length).toBeGreaterThan(18);
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of [...paths, '/seguranca']) {
    await page.goto(ADMIN + path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('Carregando…')).toHaveCount(0);
    await audit(page, `estreita${path === '/' ? '-inicio' : path.replaceAll('/', '-')}`);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  expect(blocked).toEqual([]);
});

test('teclado alcança o conteúdo e o menu, com foco visível', async () => {
  await page.goto(ADMIN);
  await expect(page.getByRole('heading', { name: 'Visão geral' })).toBeVisible();
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Ir para o conteúdo' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Tab');
  const outline = await page.evaluate(() => { const s = getComputedStyle(document.activeElement!); return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2; });
  expect(outline).toBe(true);
});

test('sem conexão, a tela aberta continua e os links esperam a rede', async () => {
  await page.goto(`${ADMIN}/recompensas`);
  await expect(page.getByRole('heading', { name: 'Recompensas' })).toBeVisible();
  await page.context().setOffline(true);
  await expect(page.getByText('Sem conexão. Esta tela continua aberta')).toBeVisible();
  await audit(page, 'sem-conexao');
  await page.getByRole('link', { name: 'Clientes', exact: true }).click();
  // Tempo para uma navegação indevida aparecer.
  await page.waitForTimeout(1500);
  await expect(page).toHaveURL(/\/recompensas$/);
  await expect(page.getByRole('heading', { name: 'Recompensas' })).toBeVisible();
  await page.context().setOffline(false);
  await expect(page.getByText('Sem conexão')).toHaveCount(0);
  await page.getByRole('link', { name: 'Clientes', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Clientes' })).toBeVisible();
});

test('se o navegador se engana sobre a rede, a tela volta sozinha', async () => {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    window.dispatchEvent(new Event('offline'));
  });
  await expect(page.getByText('Sem conexão')).toBeVisible();
  // Nenhum evento "online" chega: só a tentativa de falar com o servidor.
  await expect(page.getByText('Sem conexão')).toHaveCount(0);
  await page.getByRole('link', { name: 'Recompensas', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Recompensas' })).toBeVisible();
});

test('se a rede cai durante o carregamento, a tela carrega sozinha quando ela volta', async () => {
  const pending = Promise.withResolvers<void>();
  await page.route('**/v1/tenant/rewards', async (route) => { await pending.promise; await route.abort('internetdisconnected'); });
  await page.goto(`${ADMIN}/recompensas`);
  await expect(page.getByRole('heading', { name: 'Recompensas' })).toBeVisible();
  await page.context().setOffline(true);
  pending.resolve();
  await expect(page.getByText('Sem conexão. Verifique a internet')).toBeVisible();
  await page.unroute('**/v1/tenant/rewards');
  await page.context().setOffline(false);
  await expect(page.getByText('Sem conexão')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cadastrar recompensa' }).first()).toBeEnabled();
});

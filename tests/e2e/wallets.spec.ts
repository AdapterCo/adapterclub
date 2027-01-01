import { readFileSync } from 'node:fs';
import { DEFAULT_STAMP_RULES } from '@club/contracts';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { ADMIN, audit, CARD, confirmEmail, join, PHONE, send } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

let owner: Page;
let iphone: Page;
let android: Page;
let link: string;
const phone = async (browser: Browser, userAgent: string) => (await browser.newContext({ ...PHONE, userAgent })).newPage();
const cardId = (page: Page) => page.url().split('/').pop()!;

test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext({ locale: 'pt-BR' })).newPage();
  iphone = await phone(browser, 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1');
  android = await phone(browser, 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36');
  await send(owner, ADMIN, 'POST', '/auth/staff/register', { name: 'Dono das Carteiras', email: 'dono.carteiras@exemplo.test', password: 'senha-ficticia-123' });
  await confirmEmail(owner, 'dono.carteiras@exemplo.test');
  await send(owner, ADMIN, 'POST', '/tenants', { name: 'Padaria Modelo', segment: 'Padaria', unitName: 'Balcão' });
  const { id: rewardId } = await send<{ id: string }>(owner, ADMIN, 'POST', '/tenant/rewards', { kind: 'product', name: 'Café grátis' });
  const { id } = await send<{ id: string }>(owner, ADMIN, 'POST', '/tenant/programs', { type: 'stamp', name: 'Cartão do café', rewardId, rules: { ...DEFAULT_STAMP_RULES, minIntervalMinutes: 0 } });
  await send(owner, ADMIN, 'POST', `/tenant/programs/${id}/publish`);
  await send(owner, ADMIN, 'POST', '/tenant/branding/publish');
  await send(owner, ADMIN, 'POST', '/tenant/publication', { status: 'published' });
  link = (await send<{ url: string }>(owner, ADMIN, 'GET', '/tenant/capture-link')).url;
});
test.afterAll(async () => {
  for (const page of [owner, iphone, android]) await page.context().close();
});

test('iPhone baixa o passe assinado e vê que é um ambiente de teste', async () => {
  await iphone.goto(link);
  await join(iphone, 'Cliente Maçã', '11970000001');
  await expect(iphone.getByRole('button', { name: 'Adicionar à Apple Wallet' })).toBeVisible();
  await expect(iphone.getByRole('button', { name: /Google Wallet/ })).toHaveCount(0);
  const download = iphone.waitForEvent('download');
  await iphone.getByRole('button', { name: 'Adicionar à Apple Wallet' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('adapter-club.pkpass');
  expect(readFileSync(await file.path()).subarray(0, 2).toString()).toBe('PK');
  await expect(iphone.getByText('não tem certificado da Apple')).toBeVisible();
  await expect(iphone.getByRole('button', { name: 'Desativar cartão da Apple Wallet' })).toBeVisible();
  await audit(iphone, 'cliente-carteira-apple');
});

test('Android cria o cartão no simulador do Google', async () => {
  await android.goto(link);
  await join(android, 'Cliente Robô', '11970000002');
  await expect(android.getByRole('button', { name: /Apple Wallet/ })).toHaveCount(0);
  await android.getByRole('button', { name: 'Adicionar à Google Wallet' }).click();
  await expect(android.getByText('criado só no simulador')).toBeVisible();
  await audit(android, 'cliente-carteira-google');
});

test('proprietário vê a situação, e o worker atualiza depois da visita', async () => {
  const [unit] = await send<{ id: string }[]>(owner, ADMIN, 'GET', '/tenant/units');
  await send(owner, ADMIN, 'POST', '/tenant/visits', { customerId: cardId(android), unitId: unit!.id });
  await expect.poll(async () => (await send<{ pending: number }[]>(owner, ADMIN, 'GET', '/tenant/wallets')).map((w) => w.pending), { timeout: 15_000 }).toEqual([0, 0]);
  await owner.goto(`${ADMIN}/configuracoes`);
  await expect(owner.getByText('Simulador: nenhum cartão chega à Apple nem ao Google.')).toBeVisible();
  await expect(owner.getByText('1 cartão emitido', { exact: true })).toHaveCount(2);
  await audit(owner, 'painel-carteiras');
});

test('cliente desativa o cartão da carteira e continua com o cartão web', async () => {
  await android.getByRole('button', { name: 'Desativar cartão da Google Wallet' }).click();
  await expect(android.getByText('foi desativado')).toBeVisible();
  await expect(android.getByRole('button', { name: 'Adicionar à Google Wallet' })).toBeVisible();
  await android.goto(`${CARD}/cartoes/${cardId(android)}`);
  await expect(android.getByRole('img', { name: '1 de 10 carimbos' })).toBeVisible();
  await expect(android.getByRole('button', { name: 'Mostrar código' })).toBeVisible();
});

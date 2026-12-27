import AxeBuilder from '@axe-core/playwright';
import { type Browser, expect, type Page } from '@playwright/test';
import { BROWSER, PORTS } from '../../playwright.config.ts';

export const ADMIN = `http://localhost:${PORTS.site}`;
export const CARD = `http://localhost:${PORTS.site}`;
const API = `http://localhost:${PORTS.site}/v1`;

/** WCAG, rolagem horizontal e foto da tela para revisão. */
export async function audit(page: Page, name: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`), name).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name}: rolagem horizontal`).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `test-results/telas/${name}.png`, fullPage: true });
}
export async function send<T>(page: Page, origin: string, method: string, path: string, data?: unknown): Promise<T> {
  const res = await page.context().request.fetch(`${API}${path}`, { method, headers: { Origin: origin, 'Idempotency-Key': crypto.randomUUID() }, ...(data !== undefined && { data }) });
  expect(res.ok(), `${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json().catch(() => null)) as T;
}
/** O Firefox não emula celular no Playwright: nele vale só o tamanho da tela. */
export const PHONE = { viewport: { width: 375, height: 812 }, ...(BROWSER !== 'firefox' && { isMobile: true }), hasTouch: true, locale: 'pt-BR' };
export const mobile = async (browser: Browser) => (await browser.newContext(PHONE)).newPage();

export async function login(page: Page, phone: string) {
  await page.getByLabel('Seu celular com DDD').fill(phone);
  await page.getByRole('button', { name: 'Receber código' }).click();
  await expect(page.getByText('Enviado para')).toBeVisible();
  const { code } = await send<{ code: string }>(page, CARD, 'GET', `/dev/messages?to=${encodeURIComponent(`+55${phone}`)}`);
  await page.getByLabel('Código recebido').fill(code);
  await page.getByRole('button', { name: 'Confirmar código' }).click();
}
export async function join(page: Page, name: string) {
  await page.getByLabel('Seu nome').fill(name);
  await page.getByLabel('Li e aceito os termos do programa').check();
  await page.getByRole('button', { name: 'Entrar no clube' }).click();
  await expect(page).toHaveURL(/\/cartoes\//);
}

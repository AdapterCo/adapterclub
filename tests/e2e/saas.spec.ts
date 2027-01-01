import { execFileSync } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { DEFAULT_POINTS_RULES } from '@club/contracts';
import { expect, type Page, test } from '@playwright/test';
import { PORTS } from '../../playwright.config.ts';
import { ADMIN, audit, confirmEmail, confirmInStore, join, mobile, send } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

const API = `http://localhost:${PORTS.site}/v1`;
const PHONE = '11955550601';
let owner: Page;
let admin: Page;
let customer: Page;
let testKey: string;
let liveKey: string;
const received: string[] = [];
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c: Buffer) => { raw += c.toString(); }).on('end', () => { received.push(raw); res.writeHead(204).end(); });
});
const view = (name: string) => owner.getByRole('button', { name, exact: true }).click();
const dialog = (page: Page) => page.getByRole('dialog');
const push = async (key: string, event: Record<string, unknown>) => {
  const res = await fetch(`${API}/integrations/events`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ version: '1', occurredAt: new Date().toISOString(), ...event }) });
  return await res.json() as { status: string; reason: string | null };
};
const sale = (id: string, phone: string) => ({ id, type: 'purchase.confirmed', customer: { phone }, data: { externalId: id, currency: 'BRL', amountCents: 10_000 } });

test.beforeAll(async ({ browser }) => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const page = async () => (await browser.newContext({ locale: 'pt-BR' })).newPage();
  [owner, admin, customer] = [await page(), await page(), await mobile(browser)];
  await send(owner, ADMIN, 'POST', '/auth/staff/register', { name: 'Dono das Integrações', email: 'dono.integra@exemplo.test', password: 'senha-ficticia-123' });
  await confirmEmail(owner, 'dono.integra@exemplo.test');
  await send(owner, ADMIN, 'POST', '/tenants', { name: 'Empório Modelo', segment: 'Mercado', unitName: 'Matriz' });
  const { id } = await send<{ id: string }>(owner, ADMIN, 'POST', '/tenant/programs', { type: 'points', name: 'Pontos', rules: { ...DEFAULT_POINTS_RULES, pendingDays: 0 } });
  await send(owner, ADMIN, 'POST', `/tenant/programs/${id}/publish`);
  await send(owner, ADMIN, 'POST', '/tenant/branding/publish');
  await send(owner, ADMIN, 'POST', '/tenant/publication', { status: 'published' });
  await send(admin, ADMIN, 'POST', '/auth/staff/register', { name: 'Pessoa da Plataforma', email: 'plataforma@exemplo.test', password: 'senha-ficticia-123' });
  // O mesmo comando que o proprietário do servidor usa.
  execFileSync(process.execPath, ['--import', 'tsx', 'apps/api/scripts/platform-admin.ts', 'plataforma@exemplo.test'], {
    cwd: path.resolve(import.meta.dirname, '../..'), env: { ...process.env, DATABASE_URL: `postgresql://club_runtime:club_runtime@localhost:${PORTS.db}/adapter_club` },
  });
  await customer.goto((await send<{ url: string }>(owner, ADMIN, 'GET', '/tenant/capture-link')).url);
  await join(customer, 'Rita Fictícia', PHONE);
  await confirmInStore(owner, customer);
});
test.afterAll(async () => {
  for (const page of [owner, admin, customer]) await page.context().close();
  server.close();
});

test('proprietário liga um PDV e testa um evento sem efeito', async () => {
  await owner.goto(`${ADMIN}/integracoes`);
  await owner.getByRole('button', { name: 'Nova integração' }).click();
  await dialog(owner).getByLabel('Tipo').selectOption('pos');
  await dialog(owner).getByLabel('Nome').fill('Caixa da frente');
  await dialog(owner).getByRole('button', { name: 'Salvar integração' }).click();
  await expect(owner.getByText('Sem chave', { exact: true })).toBeVisible();
  await expect(owner.getByText(/Não homologada/)).toBeVisible();
  for (const kind of ['test', 'live']) {
    await owner.getByRole('button', { name: 'Gerar chave' }).click();
    await dialog(owner).getByLabel('Uso').selectOption(kind);
    await dialog(owner).getByRole('button', { name: 'Gerar chave' }).click();
    const key = await dialog(owner).getByLabel('Chave', { exact: true }).inputValue();
    if (kind === 'test') testKey = key; else liveKey = key;
    await dialog(owner).getByRole('button', { name: 'Já guardei' }).click();
  }
  expect(testKey).toMatch(/^ack_test_/);
  await owner.getByRole('button', { name: 'Testar evento' }).click();
  const field = dialog(owner).getByLabel('Evento');
  await field.fill((await field.inputValue()).replace('11999990001', PHONE));
  await dialog(owner).getByRole('button', { name: 'Testar evento' }).click();
  await expect(dialog(owner).getByText('Seria aceito.')).toBeVisible();
  await expect(dialog(owner).getByText('Pontos: 100 pontos')).toBeVisible();
  await audit(owner, 'painel-integracao-teste');
  await dialog(owner).getByRole('button', { name: 'Fechar' }).click();
  await audit(owner, 'painel-integracoes');
});

test('venda do PDV credita uma vez, avisa outro sistema e a sem cliente é conciliada', async () => {
  await view('Webhooks');
  await owner.getByRole('button', { name: 'Novo webhook' }).click();
  await dialog(owner).getByLabel('Endereço').fill(`http://127.0.0.1:${(server.address() as AddressInfo).port}/club`);
  await dialog(owner).getByRole('button', { name: 'Salvar webhook' }).click();
  await expect(dialog(owner).getByLabel('Segredo de assinatura')).toHaveValue(/^whsec_/);
  await dialog(owner).getByRole('button', { name: 'Já guardei' }).click();

  expect((await push(liveKey, sale('v1', PHONE))).status).toBe('processed');
  expect((await push(liveKey, sale('v1', PHONE))).status).not.toBe('pending');
  expect((await push(liveKey, sale('v2', '11955559999'))).status).toBe('pending');
  await expect.poll(() => received.length, { timeout: 20_000 }).toBe(1);
  await expect(async () => { await owner.reload(); await view('Webhooks'); await expect(owner.getByText('Entregue', { exact: true })).toBeVisible({ timeout: 2_000 }); }).toPass({ timeout: 20_000 });
  await audit(owner, 'painel-webhooks');

  await view('Eventos recebidos');
  await owner.getByLabel('Situação').selectOption('pending');
  await expect(owner.getByText(/telefone final 9999/)).toBeVisible();
  await audit(owner, 'painel-eventos-pendentes');
  await owner.getByRole('button', { name: 'Escolher cliente' }).click();
  await dialog(owner).getByLabel('Nome ou telefone do cliente').fill('Rita');
  await dialog(owner).getByRole('button', { name: 'Buscar cliente' }).click();
  await dialog(owner).getByRole('button', { name: 'Aplicar a Rita Fictícia' }).click();
  await expect(owner.getByText('Nenhum evento aqui.')).toBeVisible();
  await owner.goto(`${ADMIN}/relatorios`);
  await expect(owner.getByRole('region', { name: 'Tabela de origem das vendas' }).getByText('Caixa da frente')).toBeVisible();
  await customer.reload();
  await expect(customer.getByText('200', { exact: false }).first()).toBeVisible();
});

test('administração cria um plano e a empresa o contrata na simulação', async () => {
  await admin.goto(ADMIN);
  await expect(admin).toHaveURL(/\/plataforma$/);
  await expect(admin.getByRole('link', { name: 'Empório Modelo' })).toBeVisible();
  await audit(admin, 'plataforma-empresas');
  await admin.getByRole('link', { name: 'Planos' }).click();
  await admin.getByRole('button', { name: 'Novo plano' }).click();
  await dialog(admin).getByLabel('Nome do plano').fill('Plano de teste');
  await dialog(admin).getByLabel('Descrição').fill('Só para a jornada automática.');
  await dialog(admin).getByLabel('Preço por mês, em reais').fill('49,90');
  await dialog(admin).getByLabel('Programa de pontos').check();
  await dialog(admin).getByLabel('Unidades ativas').fill('1');
  await audit(admin, 'plataforma-plano-editor');
  await dialog(admin).getByRole('button', { name: 'Salvar plano' }).click();
  await expect(admin.getByRole('heading', { name: 'Plano de teste' })).toBeVisible();
  await audit(admin, 'plataforma-planos');

  await owner.goto(`${ADMIN}/assinatura`);
  await expect(owner.getByText(/nada é cobrado/).first()).toBeVisible();
  await audit(owner, 'painel-assinatura');
  await owner.getByRole('button', { name: 'Escolher Plano de teste' }).click();
  await dialog(owner).getByRole('button', { name: 'Simular contratação' }).click();
  await expect(owner.getByText('1 de 1').first()).toBeVisible({ timeout: 15_000 });
  await owner.getByRole('link', { name: 'Integrações' }).click();
  await expect(owner.getByText(/O plano atual não inclui Integrações por API/)).toBeVisible();
  await expect(owner.getByText('Caixa da frente')).toBeVisible();
  expect((await push(liveKey, sale('v3', PHONE)) as unknown as { code: string }).code).toBe('PLAN_FEATURE');
});

test('suporte consulta com motivo e a administração suspende e reativa', async () => {
  await admin.getByRole('link', { name: 'Empresas' }).click();
  await admin.getByRole('link', { name: 'Empório Modelo' }).click();
  await expect(admin.getByText('Recursos externos')).toBeVisible();
  await audit(admin, 'plataforma-empresa');
  await admin.getByRole('button', { name: 'Consultar como suporte' }).click();
  await dialog(admin).getByLabel('Motivo da consulta').fill('Chamado fictício 42');
  await dialog(admin).getByRole('button', { name: 'Abrir consulta' }).click();
  await expect(admin.getByText(/Consulta de suporte até/)).toBeVisible();
  await admin.getByRole('link', { name: 'Clientes' }).click();
  await expect(admin.getByText('Rita Fictícia')).toBeVisible();
  await audit(admin, 'painel-suporte');
  await admin.getByRole('button', { name: 'Encerrar consulta' }).click();
  await expect(admin).toHaveURL(/\/plataforma$/);

  await admin.getByRole('link', { name: 'Empório Modelo' }).click();
  await admin.getByRole('button', { name: 'Suspender' }).click();
  await dialog(admin).getByLabel('Motivo').fill('Teste de suspensão');
  await dialog(admin).getByRole('button', { name: 'Suspender empresa' }).click();
  await expect(admin.getByText('Suspensa pela administração.')).toBeVisible();
  await owner.goto(`${ADMIN}/atendimento`);
  await expect(owner.getByText(/Esta empresa está suspensa/)).toBeVisible();
  await admin.getByRole('button', { name: 'Reativar' }).click();
  await dialog(admin).getByLabel('Motivo').fill('Fim do teste');
  await dialog(admin).getByRole('button', { name: 'Reativar empresa' }).click();
  await expect(admin.getByText('Em operação')).toBeVisible();

  await admin.getByRole('link', { name: 'Ver auditoria' }).click();
  await expect(admin.getByText('Consulta de suporte aberta')).toBeVisible();
  await audit(admin, 'plataforma-auditoria');
  await admin.getByRole('link', { name: 'Operação' }).click();
  await expect(admin.getByText('Provedores externos')).toBeVisible();
  await audit(admin, 'plataforma-operacao');
  await owner.goto(`${ADMIN}/plataforma`);
  await expect(owner.getByText('Acesso não liberado')).toBeVisible();
});

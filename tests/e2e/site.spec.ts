import { expect, test } from '@playwright/test';
import { ADMIN, audit } from './helpers.ts';

test('página inexistente responde em português e as telas pedem sempre https', async ({ page }) => {
  for (const [path, name] of [['/nao-existe', 'painel-404'], ['/cartoes/a/b/nao-existe', 'cartao-404']] as const) {
    const reply = await page.goto(`${ADMIN}${path}`);
    expect(reply!.status()).toBe(404);
    expect(reply!.headers()['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
    await expect(page.getByRole('heading', { name: 'Página não encontrada' })).toBeVisible();
    await audit(page, name);
  }
});

import { defineConfig, devices } from '@playwright/test';

/** Portas próprias para não disputar com o ambiente de desenvolvimento. */
/** Os testes usam só `site`, o endereço único que imita o Traefik. */
export const PORTS = { db: 55432, site: 3100, card: 3101, admin: 3102, api: 4100 };

// chromium (padrão), firefox, webkit, ou chrome e msedge já instalados na máquina.
export const BROWSER = process.env.E2E_BROWSER ?? 'chromium';
const engine = BROWSER === 'firefox' ? devices['Desktop Firefox'] : BROWSER === 'webkit' ? devices['Desktop Safari'] : devices['Desktop Chrome'];
const channel = ['chrome', 'msedge'].includes(BROWSER) ? { channel: BROWSER } : {};

// Usa um Chromium já instalado quando informado; senão, o do Playwright (pnpm exec playwright install chromium).
const executablePath = BROWSER === 'chromium' ? process.env.E2E_CHROMIUM : undefined;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  forbidOnly: Boolean(process.env.CI),
  reporter: [['list'], ['html', { open: 'never' }], ...(process.env.GITHUB_ACTIONS ? [['github'] as const] : [])],
  use: {
    ...engine, ...channel, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', trace: 'retain-on-failure', screenshot: 'only-on-failure',
    launchOptions: executablePath ? { executablePath } : {},
  },
  webServer: {
    command: 'pnpm exec tsx tests/e2e/server.ts', url: `http://localhost:${PORTS.site}/entrar`, timeout: 240_000, reuseExistingServer: !process.env.CI, stdout: 'pipe',
  },
});

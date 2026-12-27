import { loadEnv } from '@club/config';
import { contrast, DEFAULT_STAMP_RULES, effectivePermissions, normalizePhone, readableOn, stampRules, summarizeStampRules } from '@club/contracts';
import { describe, expect, it } from 'vitest';

describe('telefone', () => {
  it('normaliza para E.164 com Brasil como padrão', () => {
    expect(normalizePhone('(11) 90000-0001')).toBe('+5511900000001');
    expect(normalizePhone('+351 912 345 678')).toBe('+351912345678');
    expect(normalizePhone('123')).toBeNull();
  });
});

describe('permissões', () => {
  it('aplica exceções sobre o perfil', () => {
    const p = effectivePermissions('attendant', [{ permission: 'loyalty.adjust', granted: true }, { permission: 'reward.redeem', granted: false }]);
    expect(p).toContain('loyalty.adjust');
    expect(p).not.toContain('reward.redeem');
  });
  it('proprietário não perde permissões por exceção', () => {
    expect(effectivePermissions('owner', [{ permission: 'tenant.manage', granted: false }])).toContain('tenant.manage');
  });
  it('financeiro não altera saldos por padrão', () => {
    const p = effectivePermissions('analyst', []);
    expect(p).toEqual(['report.read']);
  });
});

describe('contraste', () => {
  it('garante 4.5:1 sobre qualquer cor da marca', () => {
    for (let i = 0; i < 4096; i++) {
      const color = `#${[...i.toString(16).padStart(3, '0')].map((c) => c + c).join('')}`;
      expect(contrast(color, readableOn(color)), color).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('regras de carimbo', () => {
  it('rejeita mais carimbos por visita que a meta', () => {
    expect(stampRules.safeParse({ ...DEFAULT_STAMP_RULES, target: 2, stampsPerVisit: 3 }).success).toBe(false);
  });
  it('descreve as regras em linguagem simples', () => {
    const lines = summarizeStampRules({ ...DEFAULT_STAMP_RULES, target: 5, minIntervalMinutes: 60 }, 'Corte grátis');
    expect(lines[0]).toBe('Junte 5 carimbos e ganhe: Corte grátis.');
    expect(lines).toContain('Intervalo mínimo de 1 hora entre visitas que valem carimbo.');
  });
});

describe('ambiente', () => {
  const production = {
    APP_ENV: 'production', DATABASE_URL: 'postgresql://x', REDIS_URL: 'redis://x', API_URL: 'https://api.test', ADMIN_URL: 'https://a.test',
    CARD_URL: 'https://c.test', SESSION_SECRET: 'x'.repeat(40), OTP_PROVIDER: 'dev', EMAIL_PROVIDER: 'dev',
  };
  it('recusa simuladores em produção', () => {
    expect(() => loadEnv(production)).toThrow(/OTP_PROVIDER: simulador proibido/);
    // Sem código por mensagem, a loja confirma o cliente: nenhum provedor é necessário.
    expect(() => loadEnv({ ...production, OTP_PROVIDER: 'off' })).toThrow(/^(?![\s\S]*OTP_PROVIDER)/);
  });
  it('exige segredos do WhatsApp e recusa o simulador em produção', () => {
    expect(() => loadEnv({ ...production, WHATSAPP_PROVIDER: 'dev' })).toThrow(/WHATSAPP_PROVIDER: simulador proibido/);
    expect(() => loadEnv({ ...production, APP_ENV: 'staging', WHATSAPP_PROVIDER: 'cloud' })).toThrow(/WHATSAPP_APP_SECRET[\s\S]*CREDENTIALS_KEY/);
    const cloud = { ...production, APP_ENV: 'staging', WHATSAPP_PROVIDER: 'cloud', WHATSAPP_APP_SECRET: 'a'.repeat(32), WHATSAPP_VERIFY_TOKEN: 'b'.repeat(32), CREDENTIALS_KEY: 'c'.repeat(64) };
    expect(loadEnv(cloud).WHATSAPP_PROVIDER).toBe('cloud');
    expect(() => loadEnv({ ...cloud, CREDENTIALS_KEY: 'dev-only-'.repeat(8) })).toThrow(/CREDENTIALS_KEY: segredo de desenvolvimento/);
  });
  it('recusa segredo de desenvolvimento e http, sem revelar valores', () => {
    const secret = 'dev-only-secret-change-me-dev-only-secret';
    const run = () => loadEnv({ ...production, APP_ENV: 'staging', SESSION_SECRET: secret, API_URL: 'http://api.test' });
    expect(run).toThrow(/SESSION_SECRET/);
    expect(run).toThrow(/API_URL: exige https/);
    expect(run).not.toThrow(new RegExp(secret));
  });
});

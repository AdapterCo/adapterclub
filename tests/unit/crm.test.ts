import { DEFAULT_REFERRAL_RULES, exportCreate, referralRules, SEGMENT_TEMPLATES, segmentFilter, summarizeReferral, tagInput } from '@club/contracts';
import { csvCell, toCsv } from '@club/domain';
import { describe, expect, it } from 'vitest';

const programId = '01890000-0000-7000-8000-000000000001';

describe('filtros de segmento', () => {
  const one = (condition: unknown) => segmentFilter.safeParse({ match: 'all', groups: [{ match: 'any', conditions: [condition] }] }).success;
  it('aceita só campos, operadores e tipos previstos', () => {
    expect(one({ field: 'frequency', op: 'gte', value: 3, withinDays: 30 })).toBe(true);
    expect(one({ field: 'frequency', op: '> 0; DROP TABLE x', value: 3, withinDays: 30 })).toBe(false);
    expect(one({ field: 'password', op: 'gte', value: 3 })).toBe(false);
    expect(one({ field: 'frequency', op: 'gte', value: '3 OR 1=1', withinDays: 30 })).toBe(false);
    expect(one({ field: 'unit', op: 'in', value: ["' OR 1=1"] })).toBe(false);
    expect(one({ field: 'frequency', op: 'gte', value: 1.5, withinDays: 30 })).toBe(false);
  });
  it('recusa filtro vazio, e os modelos prontos são válidos', () => {
    expect(segmentFilter.safeParse({ match: 'all', groups: [] }).success).toBe(false);
    expect(segmentFilter.safeParse({ match: 'all', groups: [{ match: 'all', conditions: [] }] }).success).toBe(false);
    for (const t of SEGMENT_TEMPLATES) expect(segmentFilter.parse(t.filter)).toEqual(t.filter);
  });
  it('etiqueta automática não depende de outra etiqueta', () => {
    const rule = (condition: unknown) => tagInput.safeParse({ name: 'Teste', rule: { match: 'all', groups: [{ match: 'all', conditions: [condition] }] } }).success;
    expect(rule({ field: 'membershipDays', op: 'lte', value: 3 })).toBe(true);
    expect(rule({ field: 'tag', op: 'in', value: [programId] })).toBe(false);
  });
});

describe('regras de indicação', () => {
  const benefit = { kind: 'points' as const, programId, amount: 50 };
  it('exige um benefício e só aceita valor mínimo com compra', () => {
    expect(referralRules.safeParse(DEFAULT_REFERRAL_RULES).success).toBe(false);
    expect(referralRules.safeParse({ ...DEFAULT_REFERRAL_RULES, referrer: benefit }).success).toBe(true);
    expect(referralRules.safeParse({ ...DEFAULT_REFERRAL_RULES, referrer: benefit, minPurchaseCents: 1000 }).success).toBe(false);
    expect(referralRules.safeParse({ ...DEFAULT_REFERRAL_RULES, referrer: benefit, event: 'purchase', minPurchaseCents: 1000 }).success).toBe(true);
  });
  it('resume as condições que valem', () => {
    const text = summarizeReferral({ ...DEFAULT_REFERRAL_RULES, referrer: benefit, event: 'purchase', minPurchaseCents: 5000, holdDays: 7 }, { referrer: '50 pontos', referred: null }).join(' ');
    expect(text).toContain('Quem indica ganha: 50 pontos.');
    expect(text).toContain('compra a partir de R$ 50,00');
    expect(text).toContain('liberado 7 dias depois');
    expect(text).not.toContain('Quem é indicado ganha');
  });
});

describe('CSV', () => {
  it('não deixa a planilha executar fórmula e escapa separadores', () => {
    expect(['=1+1', '+5511', '-2', '@x', '\tx'].map(csvCell)).toEqual(["'=1+1", "'+5511", "'-2", "'@x", "'\tx"]);
    expect([csvCell('a;b'), csvCell('diz "oi"'), csvCell('duas\nlinhas'), csvCell(null), csvCell(-3)]).toEqual(['"a;b"', '"diz ""oi"""', '"duas\nlinhas"', '', '-3']);
    expect(toCsv({ header: ['A', 'B'], rows: [['x', 1]] })).toBe('\uFEFFA;B\r\nx;1\r\n');
  });
  it('limita o período', () => {
    expect(exportCreate.safeParse({ kind: 'purchases', from: '2025-01-01', to: '2026-12-31' }).success).toBe(false);
    expect(exportCreate.safeParse({ kind: 'purchases', from: '2026-02-01', to: '2026-01-01' }).success).toBe(false);
    expect(exportCreate.safeParse({ kind: 'customers' }).success).toBe(true);
  });
});

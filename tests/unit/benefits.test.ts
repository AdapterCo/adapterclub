import {
  calculateDiscount, calculateEarning, cashbackRules, couponCreate, DEFAULT_CASHBACK_RULES, DEFAULT_COUPON_RULES, DEFAULT_POINTS_RULES, formatCents, formatPercent,
  parseHundredths, purchaseCreate, refundedShare, summarizeValueRules,
} from '@club/contracts';
import { describe, expect, it } from 'vitest';

describe('dinheiro em centavos', () => {
  it('converte sem ponto flutuante', () => {
    expect([formatCents(0), formatCents(5), formatCents(123_456_789), formatCents(-1050)]).toEqual(['R$ 0,00', 'R$ 0,05', 'R$ 1.234.567,89', 'R$ -10,50']);
    expect([formatPercent(500), formatPercent(1250), formatPercent(10_000)]).toEqual(['5%', '12,5%', '100%']);
    expect(['10', '10,5', 'R$ 1.234,56', '0,29', '19.90'].map(parseHundredths)).toEqual([1000, 1050, 123_456, 29, 1990]);
    expect(['', '-1', '1,234', '12.34,5', 'abc'].map(parseHundredths)).toEqual([null, null, null, null, null]);
  });
});

describe('pontos e cashback', () => {
  it('R$ 100,00 geram 100 pontos e R$ 5,00', () => {
    expect(calculateEarning(DEFAULT_POINTS_RULES, 10_000, 1)).toBe(100);
    expect(calculateEarning(DEFAULT_CASHBACK_RULES, 10_000, 1)).toBe(500);
  });
  it('arredonda conforme a regra e respeita dia de bônus e limite', () => {
    expect(calculateEarning(DEFAULT_POINTS_RULES, 1_999, 1)).toBe(19);
    expect(calculateEarning({ ...DEFAULT_POINTS_RULES, rounding: 'nearest' }, 1_950, 1)).toBe(20);
    expect(calculateEarning({ ...DEFAULT_POINTS_RULES, bonusWeekdays: [2], bonusMultiplier: 3 }, 1_000, 2)).toBe(30);
    expect(calculateEarning({ ...DEFAULT_POINTS_RULES, bonusWeekdays: [2], bonusMultiplier: 3 }, 1_000, 3)).toBe(10);
    expect(calculateEarning({ ...DEFAULT_CASHBACK_RULES, maxPerPurchase: 300 }, 10_000, 1)).toBe(300);
    expect(calculateEarning({ ...DEFAULT_CASHBACK_RULES, mode: 'fixed', value: 700 }, 1, 1)).toBe(700);
    expect(calculateEarning({ ...DEFAULT_CASHBACK_RULES, mode: 'fixed', value: 700 }, 0, 1)).toBe(0);
  });
  it('permanece exato no maior valor permitido', () => {
    expect(calculateEarning({ ...DEFAULT_POINTS_RULES, points: 1000, perCents: 1, bonusWeekdays: [0], bonusMultiplier: 10, rounding: 'nearest' }, 99_999_999, 0)).toBe(999_999_990_000);
  });
  it('resumo deixa claro que o crédito não é dinheiro', () => {
    expect(summarizeValueRules(DEFAULT_CASHBACK_RULES)).toContain('Vale só neste estabelecimento e não pode ser sacado.');
    expect(cashbackRules.safeParse({ ...DEFAULT_CASHBACK_RULES, value: 10_001 }).success).toBe(false);
  });
});

describe('estorno proporcional', () => {
  it('parcelas somam exatamente o total', () => {
    for (const amount of [1, 7, 500, 999]) {
      let before = 0;
      let sum = 0;
      for (const done of [333, 666, 999]) {
        const share = refundedShare(amount, done, 999);
        sum += share - before;
        before = share;
      }
      expect(sum).toBe(amount);
    }
    expect(refundedShare(500, 0, 0)).toBe(500);
  });
});

describe('cupons', () => {
  it('desconto nunca passa do valor elegível nem do teto', () => {
    expect(calculateDiscount({ ...DEFAULT_COUPON_RULES, kind: 'discount_fixed', value: 5_000 }, 3_000)).toBe(3_000);
    expect(calculateDiscount({ ...DEFAULT_COUPON_RULES, value: 2_000, maxDiscountCents: 1_500 }, 10_000)).toBe(1_500);
    expect(calculateDiscount({ ...DEFAULT_COUPON_RULES, kind: 'product', value: null, item: 'Café' }, 10_000)).toBe(0);
  });
  it('normaliza o código e exige período coerente', () => {
    const base = { name: 'Verão', mode: 'public', code: 'verão', startsOn: null, endsOn: null, maxUses: null, rules: DEFAULT_COUPON_RULES };
    expect(couponCreate.safeParse(base).success).toBe(false);
    expect(couponCreate.parse({ ...base, code: ' verao-10 ' }).code).toBe('VERAO10');
    expect(couponCreate.safeParse({ ...base, code: 'VERAO', startsOn: '2027-02-01', endsOn: '2027-01-01' }).success).toBe(false);
  });
});

describe('compra', () => {
  const ids = { customerId: '0190a000-0000-7000-8000-000000000001', unitId: '0190a000-0000-7000-8000-000000000002' };
  it('aceita valor total ou itens, nunca os dois', () => {
    const items = [{ name: 'Corte', quantity: 1, unitCents: 5_000 }];
    expect(purchaseCreate.safeParse({ ...ids, grossCents: 5_000 }).success).toBe(true);
    expect(purchaseCreate.safeParse({ ...ids, items }).success).toBe(true);
    expect(purchaseCreate.safeParse({ ...ids, items, grossCents: 5_000 }).success).toBe(false);
    expect(purchaseCreate.safeParse({ ...ids, grossCents: 10.5 }).success).toBe(false);
    expect(purchaseCreate.safeParse({ ...ids, grossCents: 100, ineligibleCents: 101 }).success).toBe(false);
  });
});

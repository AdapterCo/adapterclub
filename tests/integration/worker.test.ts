import { randomUUID } from 'node:crypto';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { settleSubscriptions, sweep } from '@club/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, expireDue, relayOutbox, settleReferrals } from '../../apps/worker/src/jobs.ts';
import { type Api, ok, type Shop, startApi } from '../support.ts';

let api: Api;
beforeAll(async () => {
  api = await startApi();
});
afterAll(async () => {
  await api.assertReconciled();
  await api.stop();
});

describe('vencimentos', () => {
  it('libera reserva, vence recompensa e zera cartão; repetir não muda nada', async () => {
    const shop = await api.shop('Vencimentos', { target: 3, stampsPerVisit: 2, cycleValidityDays: 5 });
    const member = await api.member(shop.code);
    const visit = () => shop.http.post('/tenant/visits', { customerId: member.cardId, unitId: shop.unitId });
    ok(await visit());
    ok(await visit()); // uma recompensa e 1 carimbo no cartão seguinte
    const [grant] = ok(await member.http.get(`/me/cards/${member.cardId}`)).grants;
    const { id } = ok(await shop.http.post('/tenant/redemptions/reserve', { grantId: grant.id, unitId: shop.unitId }));

    await api.sql(`UPDATE redemptions SET expires_at = now() - interval '1 second'`);
    expect(await expireDue(api.db)).toMatchObject({ reservations: 1, cycles: 0, grants: 0 });
    expect((await api.sql('SELECT status FROM reward_grants WHERE id = $1', [grant.id]))[0].status).toBe('available');
    expect((await shop.http.post(`/tenant/redemptions/${id}/confirm`)).body.code).toBe('REDEMPTION_CLOSED');

    await api.sql(`UPDATE reward_grants SET expires_at = now() - interval '1 second'`);
    await api.sql(`UPDATE stamp_cycles SET expires_at = now() - interval '1 second' WHERE status = 'open'`);
    // Duas instâncias ao mesmo tempo processam cada item uma vez.
    const runs = await Promise.all([expireDue(api.db), expireDue(api.db)]);
    expect(runs[0].cycles + runs[1].cycles).toBe(1);
    expect(runs[0].grants + runs[1].grants).toBe(1);
    expect(await expireDue(api.db)).toMatchObject({ reservations: 0, cycles: 0, grants: 0 });
    await api.assertReconciled();
  });

  it('não vence de novo o direito que outra instância encerrou enquanto esta esperava', async () => {
    const shop = await api.shop('Vencimento disputado', { target: 2, stampsPerVisit: 2 });
    const member = await api.member(shop.code);
    ok(await shop.http.post('/tenant/visits', { customerId: member.cardId, unitId: shop.unitId }));
    const [grant] = await api.sql("UPDATE reward_grants SET expires_at = now() - interval '1 second' WHERE status = 'available' RETURNING id");
    const events = async () => (await api.sql("SELECT count(*)::int AS n FROM outbox_events WHERE type = 'reward.expired'"))[0].n as number;
    const before = await events();

    await api.sql('BEGIN');
    await api.sql("UPDATE reward_grants SET status = 'expired', closed_at = now() WHERE id = $1", [grant.id]);
    const run = expireDue(api.db);
    await new Promise((r) => setTimeout(r, 500));
    await api.sql('COMMIT');
    expect((await run).grants).toBe(0);
    expect(await events()).toBe(before);
  });
});

describe('rotina com um item que falha', () => {
  /** Faz o banco recusar uma mudança só na empresa `tenantId`. */
  async function refusing(table: string, tenantId: string, run: () => Promise<void>) {
    await api.sql(`CREATE OR REPLACE FUNCTION recusa_item() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falha com dado sensível'; END $$`);
    await api.sql(`CREATE TRIGGER recusa_item BEFORE UPDATE ON ${table} FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}') EXECUTE FUNCTION recusa_item()`);
    try {
      await run();
    } finally {
      await api.sql(`DROP TRIGGER recusa_item ON ${table}`);
    }
  }
  const failure = expect.objectContaining({ name: 'PartialFailure', code: expect.stringMatching(/^1x /) });

  it('vencimentos: o resto vence, a falha aparece e o item volta na próxima passada', async () => {
    const shops: Shop[] = [];
    for (const label of ['Ruim', 'Boa A', 'Boa B']) {
      const shop = await api.shop(`Vence ${label}`, { target: 2, stampsPerVisit: 2 });
      const member = await api.member(shop.code);
      ok(await shop.http.post('/tenant/visits', { customerId: member.cardId, unitId: shop.unitId }));
      shops.push(shop);
    }
    const left = async () => (await api.sql("SELECT tenant_id FROM reward_grants WHERE status = 'available' AND expires_at <= now()")).map((r) => r.tenant_id as string);
    await api.sql("UPDATE reward_grants SET expires_at = now() - interval '1 second' WHERE tenant_id = ANY($1::uuid[])", [shops.map((s) => s.tenantId)]);
    await refusing('reward_grants', shops[0]!.tenantId, async () => {
      await expect(expireDue(api.db)).rejects.toEqual(failure);
      expect(await left()).toEqual([shops[0]!.tenantId]);
    });
    expect((await expireDue(api.db)).grants).toBe(1);
  });

  it('indicações e assinaturas: a mesma proteção', async () => {
    const shops: string[] = [];
    for (const label of ['Ruim', 'Boa A', 'Boa B']) {
      const shop = await api.shop(`Indicação ${label}`, { target: 10 });
      const points = await api.valueProgram(shop.http, 'points');
      await api.referralProgram(shop.http, { qualifyDays: 5, referrer: { kind: 'points', programId: points, amount: 10 }, referred: { kind: 'points', programId: points, amount: 10 } });
      await api.invited(shop.code, await api.refCode(await api.member(shop.code)));
      shops.push(shop.tenantId);
    }
    await api.sql("UPDATE referrals SET associated_at = now() - interval '6 days' WHERE tenant_id = ANY($1::uuid[])", [shops]);
    await refusing('referrals', shops[0]!, async () => {
      await expect(settleReferrals(api.db)).rejects.toEqual(failure);
    });
    expect((await settleReferrals(api.db)).expired).toBe(1);

    await api.sql("UPDATE subscriptions SET period_end = now() - interval '1 second' WHERE tenant_id = ANY($1::uuid[])", [shops]);
    await refusing('subscriptions', shops[0]!, async () => {
      await expect(settleSubscriptions(api.db)).rejects.toEqual(failure);
      expect((await api.sql("SELECT tenant_id FROM subscriptions WHERE status = 'overdue' ORDER BY tenant_id")).map((r) => r.tenant_id)).toEqual(shops.slice(1).toSorted());
    });
    expect(await settleSubscriptions(api.db)).toBe(1);
  });

  it('percorre todas as páginas, mesmo com a primeira inteira falhando', async () => {
    const ids = Array.from({ length: 450 }, () => randomUUID()).toSorted();
    const done: string[] = [];
    const { each, finish } = sweep();
    await each((after, take) => Promise.resolve(ids.filter((i) => i > after).slice(0, take)), (i) => i, (i) => (ids.indexOf(i) < 200 ? Promise.reject(new TypeError('segredo')) : Promise.resolve(done.push(i))));
    expect(done).toHaveLength(250);
    expect(finish).toThrow(expect.objectContaining({ code: '200x TypeError' }));
  });
});

describe('outbox', () => {
  it('entrega uma vez aos assinantes, reagenda falhas e termina em "failed"', async () => {
    const shop = await api.shop('Outbox');
    await api.member(shop.code);
    const sent: string[] = [];
    const subscriptions = { 'customer.joined': ['teste'] };
    const runs = await Promise.all([1, 2].map(() => relayOutbox(api.db, subscriptions, async (_q, e) => void sent.push(e.id))));
    expect(runs.reduce((n, r) => n + r.failed, 0)).toBe(0);
    expect(new Set(sent).size).toBe(sent.length);
    expect(sent.length).toBeGreaterThan(0);
    expect(await api.sql(`SELECT 1 FROM outbox_events WHERE status = 'pending'`)).toEqual([]);

    await api.member(shop.code);
    const down = () => relayOutbox(api.db, subscriptions, async () => { throw new Error('fila fora do ar com dado sensível'); });
    expect(await down()).toEqual({ published: 0, failed: 1 });
    expect(await down()).toEqual({ published: 0, failed: 0 }); // aguardando o backoff
    const [event] = await api.sql(`SELECT * FROM outbox_events WHERE status = 'pending'`);
    expect(event).toMatchObject({ attempts: 1, last_error: 'Error' });
    await api.sql(`UPDATE outbox_events SET attempts = 9, available_at = now() WHERE id = $1`, [event.id]);
    await down();
    expect((await api.sql('SELECT status FROM outbox_events WHERE id = $1', [event.id]))[0].status).toBe('failed');
  });
});

describe('evento que falha no banco', () => {
  it('é reagendado sozinho e não segura os outros', async () => {
    const [bad, good] = [await api.shop('Evento ruim'), await api.shop('Evento bom')];
    await relayOutbox(api.db, {}, async () => undefined);
    await api.sql(`CREATE FUNCTION recusa() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falha simulada'; END $$`);
    await api.sql(`CREATE TRIGGER recusa BEFORE UPDATE ON outbox_events FOR EACH ROW WHEN (NEW.status = 'published' AND NEW.tenant_id = '${bad.tenantId}') EXECUTE FUNCTION recusa()`);
    try {
      await api.member(bad.code);
      await api.member(good.code);
      const result = await relayOutbox(api.db, {}, async () => undefined);
      expect(result.failed).toBeGreaterThan(0);
      expect(result.published).toBeGreaterThan(0);
      expect(await api.sql(`SELECT 1 FROM outbox_events WHERE tenant_id = $1 AND status = 'pending'`, [good.tenantId])).toEqual([]);
      const stuck = await api.sql(`SELECT attempts, available_at > now() AS later FROM outbox_events WHERE tenant_id = $1 AND status = 'pending'`, [bad.tenantId]);
      expect(stuck.length).toBeGreaterThan(0);
      for (const e of stuck) expect(e).toEqual({ attempts: 1, later: true });
    } finally {
      await api.sql('DROP TRIGGER recusa ON outbox_events');
      await api.sql('DROP FUNCTION recusa()');
    }
  });
});

describe('limpeza', () => {
  it('remove só dados técnicos vencidos', async () => {
    await api.customer();
    await api.sql(`UPDATE otp_challenges SET expires_at = now() - interval '2 days'`);
    await api.sql(`UPDATE rate_limits SET expires_at = now() - interval '1 second'`);
    const before = (await api.sql('SELECT count(*)::int AS n FROM benefit_ledger'))[0].n;
    const result = await cleanup(api.db);
    expect(result.otp).toBeGreaterThan(0);
    expect(result.rateLimits).toBeGreaterThan(0);
    expect(result.sessions).toBe(0);
    expect((await api.sql('SELECT count(*)::int AS n FROM benefit_ledger'))[0].n).toBe(before);
  });
});

const redisUrl = process.env.TEST_REDIS_URL;
describe.skipIf(!redisUrl)('BullMQ com Redis real', () => {
  it('o mesmo evento entregue duas vezes à fila é processado uma vez', async () => {
    const connection = new Redis(redisUrl!, { maxRetriesPerRequest: null });
    const name = `teste-${randomUUID()}`;
    const queue = new Queue(name, { connection });
    const processed: string[] = [];
    const worker = new Worker(name, async (job) => void processed.push(job.id!), { connection });
    try {
      const id = randomUUID();
      await queue.add('evento', {}, { jobId: id });
      await queue.add('evento', {}, { jobId: id });
      await expect.poll(() => processed.length, { timeout: 10_000 }).toBe(1);
      await new Promise((r) => setTimeout(r, 300));
      expect(processed).toEqual([id]);
    } finally {
      await worker.close();
      await queue.obliterate({ force: true });
      await queue.close();
      connection.disconnect();
    }
  });
});

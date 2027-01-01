import { randomUUID } from 'node:crypto';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, expireDue, relayOutbox } from '../../apps/worker/src/jobs.ts';
import { type Api, ok, startApi } from '../support.ts';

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

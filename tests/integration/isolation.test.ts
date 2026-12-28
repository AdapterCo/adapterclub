import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Api, ADMIN, CARD, ok, PASSWORD, type Shop, startApi } from '../support.ts';

let api: Api;
let a: Shop;
let b: Shop;
let memberB: { cardId: string; phone: string };

beforeAll(async () => {
  api = await startApi();
  [a, b] = [await api.shop('A'), await api.shop('B')];
  memberB = await api.member(b.code);
});
afterAll(() => api.stop());

describe('RLS no banco', () => {
  it('cobre toda tabela com tenant_id, com FORCE', async () => {
    const missing = await api.sql(`
      SELECT c.relname FROM pg_class c JOIN pg_attribute t ON t.attrelid = c.oid AND t.attname = 'tenant_id'
      WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND NOT (c.relrowsecurity AND c.relforcerowsecurity)`);
    // staff_tokens é consultada antes de haver tenant e só por hash de token secreto.
    expect(missing.map((r) => r.relname)).toEqual(['staff_tokens']);
  });
  it('API conecta sem superusuário nem BYPASSRLS', async () => {
    const [role] = await api.db.client.$queryRaw<any[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
  });
  it('sem contexto não enxerga nada; com contexto, só o próprio tenant', async () => {
    expect(await api.db.client.tenant_customers.count()).toBe(0);
    expect(await api.db.client.programs.count()).toBe(0);
    expect(await api.db.tenant(a.tenantId, (tx) => tx.tenant_customers.count())).toBe(0);
    expect(await api.db.tenant(b.tenantId, (tx) => tx.tenant_customers.count())).toBe(1);
  });
  it('recusa gravar em outro tenant', async () => {
    await expect(api.db.tenant(a.tenantId, (tx) => tx.units.create({ data: { tenant_id: b.tenantId, name: 'Invasora' } }))).rejects.toThrow();
  });
  it('FK composta recusa vínculo cruzado mesmo para o dono do banco', async () => {
    await expect(api.sql('INSERT INTO visits (id, tenant_id, unit_id, tenant_customer_id) VALUES ($1, $2, $3, $4)',
      [randomUUID(), a.tenantId, a.unitId, memberB.cardId])).rejects.toThrow(/foreign key/);
  });
  it('horário gravado pela aplicação coincide com o relógio do banco em qualquer fuso do servidor', async () => {
    const [row] = await api.sql(`SELECT abs(extract(epoch FROM now() - max(created_at)))::int AS drift, current_setting('timezone') AS tz FROM outbox_events`);
    expect(row.tz).not.toBe('UTC'); // sem isto o teste não provaria nada
    expect(row.drift).toBeLessThan(60);
  });
  it('ledger e auditoria são append-only', async () => {
    await expect(api.sql('UPDATE audit_logs SET action = $1', ['x'])).rejects.toThrow(/append-only/);
    await expect(api.sql('DELETE FROM audit_logs')).rejects.toThrow(/append-only/);
  });
});

describe('isolamento pela API', () => {
  it('operador do tenant A não lista, lê, edita, identifica nem atende cliente do B', async () => {
    const { http } = a;
    expect(ok(await http.get('/tenant/customers')).items).toEqual([]);
    expect((await http.get(`/tenant/customers/${memberB.cardId}`)).status).toBe(404);
    expect((await http.get(`/tenant/customers/${memberB.cardId}/history`)).status).toBe(404);
    expect((await http.patch(`/tenant/customers/${memberB.cardId}`, { name: 'Outro nome' })).status).toBe(404);
    expect((await http.post('/tenant/visits', { customerId: memberB.cardId, unitId: a.unitId })).status).toBe(404);
    expect((await http.post('/tenant/loyalty/adjustments', { customerId: memberB.cardId, unitId: a.unitId, programId: a.programId, quantity: 1, reason: 'teste' })).status).toBe(404);
  });
  it('telefone de outro clube responde igual a telefone inexistente', async () => {
    const other = await a.http.post('/tenant/customers/identify', { phone: memberB.phone });
    const nobody = await a.http.post('/tenant/customers/identify', { phone: '+5511988887777' });
    expect(other.status).toBe(404);
    expect({ ...other.body, requestId: '' }).toEqual({ ...nobody.body, requestId: '' });
  });
  it('não usa unidade, programa, recompensa ou colaborador de outro tenant', async () => {
    const member = await api.member(a.code);
    expect((await a.http.post('/tenant/visits', { customerId: member.cardId, unitId: b.unitId })).status).toBe(404);
    expect((await a.http.patch(`/tenant/units/${b.unitId}`, { name: 'X1' })).status).toBe(404);
    expect((await a.http.post(`/tenant/programs/${b.programId}/publish`)).status).toBe(404);
    expect((await a.http.patch(`/tenant/rewards/${b.rewardId}/status`, { status: 'inactive' })).status).toBe(404);
    const [ownerB] = ok(await b.http.get('/tenant/members'));
    expect((await a.http.patch(`/tenant/members/${ownerB.id}`, { role: 'attendant', allUnits: true, status: 'disabled' })).status).toBe(404);
  });
  it('não ativa empresa da qual não participa', async () => {
    expect((await a.http.post('/auth/staff/select-tenant', { tenantId: b.tenantId })).status).toBe(403);
  });
  it('cliente não abre cartão de outra pessoa', async () => {
    const other = await api.member(b.code);
    for (const path of ['', '/history', '/identification']) {
      expect((await other.http.get(`/me/cards/${memberB.cardId}${path}`)).status).toBe(404);
    }
    expect((await other.http.patch('/me/preferences', { cardId: memberB.cardId, marketing: true })).status).toBe(404);
  });
  it('o mesmo cliente em dois clubes tem vínculos e nomes independentes', async () => {
    const phone = api.newPhone();
    const first = await api.member(a.code, 'Nome no A', phone);
    const second = await api.member(b.code, 'Nome no B', phone);
    expect(first.cardId).not.toBe(second.cardId);
    expect(ok(await second.http.get('/me/cards'))).toHaveLength(2);
    ok(await a.http.post('/tenant/visits', { customerId: first.cardId, unitId: a.unitId }));
    const inB = ok(await b.http.get(`/tenant/customers/${second.cardId}`));
    expect(inB).toMatchObject({ name: 'Nome no B', visits: 0 });
  });
});

describe('perfis e unidades', () => {
  it('atendente de uma unidade não atua em outra nem fora das próprias permissões', async () => {
    const other = ok(await a.http.post('/tenant/units', { name: 'Filial Norte' }));
    const staff = await api.staff(a.http, { role: 'attendant', unitIds: [a.unitId] });
    const member = await api.member(a.code);
    expect(ok(await staff.http.get('/tenant/units')).map((u: any) => u.id)).toEqual([a.unitId]);
    expect((await staff.http.post('/tenant/visits', { customerId: member.cardId, unitId: other.id })).status).toBe(403);
    ok(await staff.http.post('/tenant/visits', { customerId: member.cardId, unitId: a.unitId }));

    const adjustment = { customerId: member.cardId, unitId: a.unitId, programId: a.programId, quantity: 1, reason: 'cortesia' };
    expect((await staff.http.post('/tenant/loyalty/adjustments', adjustment)).status).toBe(403);
    expect((await staff.http.get('/tenant/members')).status).toBe(403);
    expect((await staff.http.get('/tenant/reports/overview?from=2026-01-01&to=2026-01-02')).status).toBe(403);
    expect((await staff.http.patch('/tenant', { name: 'Tomada' })).status).toBe(403);
    expect(ok(await staff.http.get('/tenant/customers')).items[0].phone).toContain('••••');
  });
  it('resgate reservado em uma unidade não é confirmado por quem só atua em outra', async () => {
    const shop = await api.shop('C', { target: 2, stampsPerVisit: 2 });
    const north = ok(await shop.http.post('/tenant/units', { name: 'Norte' }));
    const staff = await api.staff(shop.http, { role: 'attendant', unitIds: [north.id] });
    const member = await api.member(shop.code);
    ok(await shop.http.post('/tenant/visits', { customerId: member.cardId, unitId: shop.unitId }));
    const [grant] = ok(await member.http.get(`/me/cards/${member.cardId}`)).grants;
    const redemption = ok(await shop.http.post('/tenant/redemptions/reserve', { grantId: grant.id, unitId: shop.unitId }));
    expect((await staff.http.post(`/tenant/redemptions/${redemption.id}/confirm`)).status).toBe(403);
    expect((await staff.http.post(`/tenant/redemptions/${redemption.id}/cancel`)).status).toBe(403);
  });
  it('gerente com gestão de equipe não concede mais do que possui', async () => {
    const manager = await api.staff(a.http, { role: 'manager', unitIds: [a.unitId], permissions: [{ permission: 'members.manage', granted: true }] });
    const add = (scope: object) => manager.http.post('/tenant/members', { name: 'Pessoa Nova', password: PASSWORD, email: `x${randomUUID().slice(0, 6)}@exemplo.test`, allUnits: false, unitIds: [a.unitId], ...scope });
    expect((await add({ role: 'owner', allUnits: true })).status).toBe(403);
    expect((await add({ role: 'attendant', permissions: [{ permission: 'loyalty.adjust', granted: true }] })).status).toBe(403);
    expect((await add({ role: 'attendant', allUnits: true })).status).toBe(403);
    expect((await add({ role: 'attendant' })).status).toBe(201);
    const owner = ok(await a.http.get('/tenant/members')).find((m: any) => m.role === 'owner');
    expect((await manager.http.patch(`/tenant/members/${owner.id}`, { role: 'attendant', allUnits: true, status: 'disabled' })).status).toBe(403);
  });
  it('desativar colaborador corta o acesso da sessão aberta', async () => {
    const staff = await api.staff(a.http, { role: 'attendant', allUnits: true });
    ok(await staff.http.get('/tenant/customers'));
    ok(await a.http.patch(`/tenant/members/${staff.id}`, { role: 'attendant', allUnits: true, status: 'disabled' }));
    expect((await staff.http.get('/tenant/customers')).status).toBe(403);
  });
});

describe('fronteiras entre tipos de acesso', () => {
  it('sessão de cliente não vale para operador e vice-versa', async () => {
    const member = await api.member(a.code);
    const asStaff = api.http(ADMIN);
    asStaff.cookie('club_staff', member.http.cookie('club_customer'));
    expect((await asStaff.get('/tenant/customers')).status).toBe(401);
    const asCustomer = api.http(CARD);
    asCustomer.cookie('club_customer', a.http.cookie('club_staff'));
    expect((await asCustomer.get('/me/cards')).status).toBe(401);
  });
  it('proprietário não acessa a administração da plataforma', async () => {
    expect((await a.http.get('/platform/tenants')).status).toBe(403);
    expect((await a.http.patch(`/platform/tenants/${b.tenantId}/status`, { status: 'closed', reason: 'teste' })).status).toBe(403);
  });
  it('suspensão bloqueia novas operações, preserva leitura e fica auditada', async () => {
    const shop = await api.shop('Suspensa');
    const member = await api.member(shop.code);
    const admin = await api.owner('Plataforma');
    await api.sql('UPDATE staff_users SET is_platform_admin = true WHERE login = $1', [admin.email]);
    ok(await admin.http.patch(`/platform/tenants/${shop.tenantId}/status`, { status: 'suspended', reason: 'teste de suspensão' }));
    expect((await shop.http.post('/tenant/visits', { customerId: member.cardId, unitId: shop.unitId })).body.code).toBe('TENANT_SUSPENDED');
    expect(ok(await shop.http.get('/tenant/customers')).items).toHaveLength(1);
    expect(ok(await member.http.get(`/me/cards/${member.cardId}`)).id).toBe(member.cardId);
    expect((await api.http(CARD).get(`/public/establishments/${shop.code}`)).status).toBe(404);
    const [log] = await api.sql(`SELECT * FROM audit_logs WHERE action = 'platform.tenant_status'`);
    expect(log).toMatchObject({ actor_type: 'platform', tenant_id: shop.tenantId, data: { before: 'active', after: 'suspended' } });
  });
});

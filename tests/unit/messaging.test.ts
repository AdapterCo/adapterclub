import { automationDefinition, renderTemplate, templateInput } from '@club/contracts';
import { classify, CloudWhatsApp, nextAllowed, phoneForms, seal, signWebhook, unseal, verifyWebhook } from '@club/domain';
import { describe, expect, it } from 'vitest';

const ZONE = 'America/Sao_Paulo';
describe('horário de silêncio', () => {
  const at = (iso: string) => new Date(iso);
  it('empurra para o fim do silêncio no fuso da empresa, atravessando a meia-noite', () => {
    // 22h30 em São Paulo.
    expect(nextAllowed(at('2027-01-11T01:30:20Z'), ZONE, 1200, 540)).toEqual(at('2027-01-11T12:00:00Z'));
    expect(nextAllowed(at('2027-01-11T08:59:00Z'), ZONE, 1200, 540)).toEqual(at('2027-01-11T12:00:00Z'));
    expect(nextAllowed(at('2027-01-11T12:00:00Z'), ZONE, 1200, 540)).toEqual(at('2027-01-11T12:00:00Z'));
    // Mesmo instante, outro fuso.
    expect(nextAllowed(at('2027-01-11T12:00:00Z'), 'America/Rio_Branco', 1200, 540)).toEqual(at('2027-01-11T14:00:00Z'));
  });
  it('aceita silêncio no mesmo dia e silêncio desligado', () => {
    expect(nextAllowed(at('2027-01-11T15:30:00Z'), ZONE, 720, 840)).toEqual(at('2027-01-11T17:00:00Z'));
    expect(nextAllowed(at('2027-01-11T03:30:00Z'), ZONE, 0, 0)).toEqual(at('2027-01-11T03:30:00Z'));
  });
});

describe('modelos e regras', () => {
  const check = (body: string) => templateInput.safeParse({ name: 'Teste', category: 'marketing', body }).success;
  it('aceita só variáveis conhecidas e bem colocadas', () => {
    expect(check('Oi {{nome}}, sentimos sua falta.')).toBe(true);
    for (const body of ['Oi {{cpf}}, tudo bem?', 'Oi {{nome}, tudo bem?', '{{nome}}, sentimos sua falta', 'Sentimos sua falta {{nome}}', 'Oi {{nome}} {{empresa}} aqui']) expect(check(body), body).toBe(false);
  });
  it('não interpreta o valor preenchido como modelo', () => {
    expect(renderTemplate('Oi {{nome}}!', { nome: '{{cupom}} $& $1', cupom: 'SEGREDO' })).toBe('Oi {{cupom}} $& $1!');
  });
  it('recusa automação que dispararia a si mesma ou sem ação', () => {
    const base = { conditions: null, templateId: null, benefit: { kind: 'none' }, tagId: null, cooldownDays: 0, startsOn: null, endsOn: null, maxPerCustomer: null, maxPerMonth: null };
    const id = '01980000-0000-7000-8000-000000000000';
    expect(automationDefinition.safeParse({ ...base, trigger: { type: 'reward_earned' }, benefit: { kind: 'stamps', programId: id, amount: 1 } }).success).toBe(false);
    expect(automationDefinition.safeParse({ ...base, trigger: { type: 'customer_joined' } }).success).toBe(false);
    expect(automationDefinition.safeParse({ ...base, trigger: { type: 'customer_joined' }, tagId: id }).success).toBe(true);
  });
});

describe('WhatsApp Cloud API', () => {
  const account = { phoneNumberId: '111', wabaId: '222', token: 'token-ficticio' };
  const message = { id: 'm1', to: '+5511900000001', template: 'volte_v1', language: 'pt_BR', parameters: [{ name: 'nome', text: 'Ana' }] };
  const reply = (status: number, body: unknown) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const api = new CloudWhatsApp('v27.0', ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));
    }) as typeof fetch);
    return { api, calls };
  };
  it('monta o envio de modelo e guarda o identificador', async () => {
    const { api, calls } = reply(200, { messages: [{ id: 'wamid.1' }] });
    expect(await api.send(account, message)).toEqual({ kind: 'accepted', providerId: 'wamid.1' });
    expect(calls[0]!.url).toBe('https://graph.facebook.com/v27.0/111/messages');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      messaging_product: 'whatsapp', recipient_type: 'individual', to: '+5511900000001', type: 'template', biz_opaque_callback_data: 'm1',
      template: { name: 'volte_v1', language: { code: 'pt_BR' }, components: [{ type: 'body', parameters: [{ type: 'text', parameter_name: 'nome', text: 'Ana' }] }] },
    });
  });
  it('envia o modelo para análise com exemplos e rodapé de saída', async () => {
    const { api, calls } = reply(200, { id: '99', status: 'PENDING', category: 'MARKETING' });
    expect(await api.submitTemplate(account, { name: 'volte_v1', language: 'pt_BR', category: 'marketing', body: 'Oi {{nome}}, volte logo.' })).toEqual({ ref: '99', status: 'pending', category: 'marketing', reason: null });
    expect(calls[0]!.url).toBe('https://graph.facebook.com/v27.0/222/message_templates');
    expect(JSON.parse(calls[0]!.init.body as string).components).toEqual([
      { type: 'body', text: 'Oi {{nome}}, volte logo.', example: { body_text_named_params: [{ param_name: 'nome', example: 'Ana' }] } }, { type: 'footer', text: 'Para não receber ofertas, responda SAIR.' },
    ]);
  });
  it('separa falha temporária, definitiva, da conta e sem confirmação', async () => {
    const error = (code: number) => reply(400, { error: { code, message: 'x' } }).api.send(account, message);
    expect(await error(130429)).toEqual({ kind: 'temporary', code: 130429 });
    expect(await error(131026)).toEqual({ kind: 'rejected', code: 131026, reason: 'unreachable' });
    expect(await error(131050)).toEqual({ kind: 'rejected', code: 131050, reason: 'provider_opt_out' });
    expect(await error(190)).toEqual({ kind: 'account', code: 190 });
    expect(classify(200)).toEqual({ kind: 'account', code: 200 });
    // Sem resposta legível ou com tempo esgotado, a mensagem pode ter saído.
    expect(await reply(502, '<html>').api.send(account, message)).toEqual({ kind: 'unconfirmed' });
    const failing = (cause: unknown) => new CloudWhatsApp('v27.0', () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause }))).send(account, message);
    expect(await failing({ code: 'ECONNRESET' })).toEqual({ kind: 'unconfirmed' });
    expect(await failing({ code: 'ECONNREFUSED' })).toEqual({ kind: 'temporary', code: null });
  });
  it('assina e confere webhooks e guarda o token cifrado por empresa', () => {
    const raw = Buffer.from('{"a":1}');
    expect(verifyWebhook('segredo', raw, signWebhook('segredo', raw))).toBe(true);
    expect(verifyWebhook('segredo', Buffer.from('{"a":2}'), signWebhook('segredo', raw))).toBe(false);
    expect(verifyWebhook('segredo', raw, undefined)).toBe(false);
    const sealed = seal('chave', 'empresa-a', 'token-ficticio');
    expect(sealed).not.toContain('token-ficticio');
    expect(unseal('chave', 'empresa-a', sealed)).toBe('token-ficticio');
    expect(() => unseal('chave', 'empresa-b', sealed)).toThrow();
  });
  it('reconhece o celular com e sem o nono dígito', () => {
    expect(phoneForms('551112345678')).toEqual(['+5511912345678', '+551112345678']);
    expect(phoneForms('5511912345678')).toEqual(['+5511912345678', '+551112345678']);
    expect(phoneForms('14155550100')).toEqual(['+14155550100']);
  });
});

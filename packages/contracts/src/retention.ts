/** Mensagens, modelos, campanhas e automações. */
import { z } from 'zod';
import { type ReferralBenefit, referralBenefit, segmentFilter } from './crm.ts';
import { isoDate, text, uuid } from './primitives.ts';

// ---------- Variáveis e modelos ----------
/** Lista fechada: o texto só recebe estes valores, preenchidos pelo servidor. */
export const VARIABLES = {
  nome: { label: 'Primeiro nome do cliente', example: 'Ana' },
  empresa: { label: 'Nome da empresa', example: 'Barbearia Modelo' },
  link: { label: 'Link do cartão', example: 'https://exemplo.com/c/abc123' },
  cupom: { label: 'Código do cupom', example: 'VOLTE10' },
  beneficio: { label: 'Benefício ou recompensa', example: 'Corte grátis' },
  data: { label: 'Data do vencimento, resgate ou estorno', example: '31/12/2026' },
  faltam: { label: 'Carimbos que faltam', example: '1 carimbo' },
  unidade: { label: 'Unidade do atendimento', example: 'Centro' },
} as const;
export type Variable = keyof typeof VARIABLES;
const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;
export const variablesIn = (body: string): string[] => [...new Set([...body.matchAll(PLACEHOLDER)].map((m) => m[1]!))];
const isVariable = (name: string): name is Variable => Object.hasOwn(VARIABLES, name);
export const renderTemplate = (body: string, values: Partial<Record<Variable, string>>) => body.replace(PLACEHOLDER, (all, name: string) => (isVariable(name) ? (values[name] ?? all) : all));
export const exampleValues = Object.fromEntries(Object.entries(VARIABLES).map(([k, v]) => [k, v.example])) as Record<Variable, string>;

/** Rodapé fixo de toda oferta. O cliente responde e deixa de receber. */
export const MARKETING_FOOTER = 'Para não receber ofertas, responda SAIR.';
export const templateInput = z.object({
  name: text(60, 2),
  category: z.enum(['marketing', 'utility']),
  // Regras do WhatsApp: variável não abre nem fecha o texto e o corpo tem até 1024 caracteres.
  body: text(1024, 10).superRefine((body, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    const unknown = variablesIn(body).filter((v) => !isVariable(v));
    if (unknown.length) issue(`Variável desconhecida: ${unknown.join(', ')}`);
    else if (/[{}]/.test(body.replace(PLACEHOLDER, ''))) issue('Escreva variáveis no formato {{nome}}');
    else if (/^\{\{|\}\}$/.test(body)) issue('O texto não pode começar nem terminar com uma variável');
    else if (/\}\}\s*\{\{/.test(body)) issue('Separe as variáveis com alguma palavra');
    else if (/\n{3,}/.test(body)) issue('Use no máximo uma linha em branco seguida');
  }),
});
export type TemplateInput = z.output<typeof templateInput>;
export type TemplateStatus = 'draft' | 'pending' | 'approved' | 'rejected' | 'paused' | 'disabled' | 'archived';
export type MessageTemplate = TemplateInput & { id: string; version: number; status: TemplateStatus; statusReason: string | null; variables: string[]; updatedAt: string };

// ---------- Configuração do canal ----------
const minuteOfDay = z.number().int().min(0).max(1439);
export const NOTIFICATIONS = {
  redemption_confirmed: { label: 'Recompensa entregue', variables: ['nome', 'empresa', 'link', 'beneficio', 'unidade', 'data'] },
  refund_confirmed: { label: 'Compra estornada', variables: ['nome', 'empresa', 'link', 'unidade', 'data'] },
} as const satisfies Record<string, { label: string; variables: readonly Variable[] }>;
export type NotificationKind = keyof typeof NOTIFICATIONS;
export const NOTIFICATION_KINDS = Object.keys(NOTIFICATIONS) as NotificationKind[];
export const messagingSettingsInput = z.object({
  quietStart: minuteOfDay,
  quietEnd: minuteOfDay,
  weeklyCap: z.number().int().min(1, 'Mínimo de 1').max(7, 'Máximo de 7'),
  perMinute: z.number().int().min(1, 'Mínimo de 1').max(1000, 'Máximo de 1000'),
  attributionDays: z.number().int().min(1, 'Mínimo de 1 dia').max(30, 'Máximo de 30 dias'),
  /** Modelo de cada aviso operacional. Nulo: desligado. */
  notifications: z.object({ redemption_confirmed: uuid.nullable(), refund_confirmed: uuid.nullable() }),
});
export type MessagingSettingsInput = z.output<typeof messagingSettingsInput>;
export const connectionInput = z.object({
  phoneNumberId: z.string().trim().regex(/^\d{5,30}$/, 'Informe só os números do identificador'),
  wabaId: z.string().trim().regex(/^\d{5,30}$/, 'Informe só os números do identificador'),
  displayPhone: text(30, 8),
  accessToken: z.string().trim().min(20, 'Token inválido').max(1000),
});
/** `simulated`: nada chega a um telefone real. `homologated` só muda depois de validar com uma conta oficial. */
export type MessagingChannel = {
  provider: 'dev' | 'cloud' | 'off'; simulated: boolean; homologated: false;
  connection: { displayPhone: string; status: 'active' | 'error' | 'disabled'; lastError: string | null } | null;
  settings: MessagingSettingsInput;
};

// ---------- Mensagens ----------
export type MessageStatus = 'pending' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'suppressed';
export type CommunicationItem = {
  id: string; purpose: 'marketing' | 'utility'; source: string; text: string; status: MessageStatus; reason: string | null; createdAt: string; sentAt: string | null; deliveredAt: string | null; readAt: string | null;
};
/** Versão do cliente: só o que saiu, sem motivos internos. */
export type OwnMessage = Pick<CommunicationItem, 'id' | 'purpose' | 'text'> & { sentAt: string };
export const REASONS: Record<string, string> = {
  no_consent: 'Não aceita ofertas', customer_unconfirmed: 'Celular ainda não confirmado na loja', notifications_off: 'Desligou os avisos', provider_opt_out: 'Parou as ofertas pelo WhatsApp', customer_inactive: 'Cadastro inativo', customer_removed: 'Dados removidos',
  frequency_cap: 'Já recebeu o máximo de ofertas da semana', campaign_cancelled: 'Campanha cancelada', automation_stopped: 'Automação pausada', expired: 'Passou do prazo útil', coupon_unavailable: 'Cupom indisponível',
  template_unavailable: 'Modelo não aprovado', temporary: 'WhatsApp fora do ar depois de várias tentativas', unconfirmed: 'Envio sem confirmação; não repetido para evitar duplicidade', rejected: 'Recusada pelo WhatsApp', unreachable: 'Número sem WhatsApp ou inalcançável',
  provider_limit: 'Limite de ofertas do WhatsApp para este cliente', no_channel: 'WhatsApp não conectado', segment_unavailable: 'Segmento arquivado', empty_audience: 'Nenhum cliente elegível', cooldown: 'Dentro do intervalo da automação', customer_limit: 'Limite por cliente atingido', monthly_limit: 'Limite mensal atingido',
  program_unavailable: 'Programa indisponível', program_completed: 'Cartão já concluído', reward_unavailable: 'Recompensa indisponível', tag_unavailable: 'Etiqueta arquivada',
};
export const reasonLabel = (reason: string | null) => (reason ? (REASONS[reason] ?? 'Falha inesperada') : null);

// ---------- Campanhas ----------
export const campaignInput = z.object({
  name: text(60, 2),
  objective: text(200).default(''),
  templateId: uuid,
  segmentId: uuid.nullable(),
  unitId: uuid.nullable(),
  couponCampaignId: uuid.nullable(),
  maxRecipients: z.number().int().min(1, 'Mínimo de 1').max(100_000).nullable(),
});
export type CampaignInput = z.output<typeof campaignInput>;
/** Nulo em `at`: enviar agora. */
export const campaignSchedule = z.object({ at: z.iso.datetime({ offset: true, error: 'Data inválida' }).nullable(), confirm: z.literal(true, 'Confirme o envio') });
/** `unschedule` volta ao rascunho para edição. `retry` repete só falhas temporárias. */
export const campaignAction = z.object({ action: z.enum(['unschedule', 'pause', 'resume', 'cancel', 'retry']) });
export type CampaignStatus = 'draft' | 'scheduled' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed';
export type CampaignAudience = { matched: number; withoutConsent: number; eligible: number; overLimit: number };
export type CampaignPreview = CampaignAudience & { minutes: number; text: string; footer: string | null; warnings: string[] };
/**
 * `returned`, `salesCents`, `couponUses` e `optOuts`: atividade depois do envio e dentro da janela, atribuída à última oferta recebida.
 * É correlação: parte dos clientes voltaria de qualquer forma.
 */
export type SendStats = {
  recipients: number; pending: number; sent: number; delivered: number; read: number; failed: number; suppressed: number;
  returned: number; salesCents: number; couponUses: number; discountCents: number; optOuts: number;
};
export type Campaign = CampaignInput & {
  id: string; status: CampaignStatus; statusReason: string | null; scheduleAt: string | null; startedAt: string | null; finishedAt: string | null; attributionDays: number; createdAt: string;
  templateName: string; segmentName: string | null; unitName: string | null; couponName: string | null; audience: Omit<CampaignAudience, 'eligible'> | null; stats: SendStats;
};
export const recipientQuery = z.object({ cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(25), status: z.enum(['pending', 'sent', 'delivered', 'read', 'failed', 'suppressed']).optional() });
export type CampaignRecipient = { id: string; customer: { id: string; name: string }; status: MessageStatus; reason: string | null; sentAt: string | null };

// ---------- Automações ----------
const days = (max: number) => z.number({ error: 'Informe os dias' }).int('Use um número inteiro').min(1, 'Mínimo de 1 dia').max(max, `Máximo de ${max} dias`);
export const automationTrigger = z.discriminatedUnion('type', [
  z.object({ type: z.literal('customer_joined') }),
  z.object({ type: z.literal('activity'), event: z.enum(['any', 'visit', 'purchase']) }),
  z.object({ type: z.literal('inactive'), days: days(730) }),
  z.object({ type: z.literal('returned'), days: days(730) }),
  z.object({ type: z.literal('near_reward'), programId: uuid, missing: z.number().int().min(1, 'Mínimo de 1').max(50, 'Máximo de 50') }),
  z.object({ type: z.literal('reward_earned') }),
  z.object({ type: z.literal('benefit_expiring'), days: days(90) }),
  z.object({ type: z.literal('referral_qualified') }),
  z.object({ type: z.literal('birthday'), daysBefore: z.number().int().min(0).max(30, 'Máximo de 30 dias') }),
]);
export type AutomationTrigger = z.output<typeof automationTrigger>;
export type TriggerType = AutomationTrigger['type'];
/** Convite para voltar ou comprar é oferta: exige modelo de marketing e, portanto, consentimento. */
export const PROMOTIONAL_TRIGGERS: readonly TriggerType[] = ['inactive', 'returned', 'near_reward', 'birthday'];
const BASE: Variable[] = ['nome', 'empresa', 'link'];
export const TRIGGER_VARIABLES: Record<TriggerType, Variable[]> = {
  customer_joined: BASE, activity: [...BASE, 'unidade'], inactive: BASE, returned: [...BASE, 'unidade'], near_reward: [...BASE, 'faltam', 'beneficio'], reward_earned: [...BASE, 'beneficio', 'data'],
  benefit_expiring: [...BASE, 'beneficio', 'data'], referral_qualified: BASE, birthday: BASE,
};
/** Gatilho sem benefício próprio usa `beneficio` para o que a automação concede. */
export const automationVariables = (trigger: TriggerType, benefit: ReferralBenefit['kind']): Variable[] => [
  ...TRIGGER_VARIABLES[trigger], ...(benefit !== 'none' && !TRIGGER_VARIABLES[trigger].includes('beneficio') ? ['beneficio' as const] : []), ...(benefit === 'coupon' ? ['cupom' as const] : []),
];

export const automationDefinition = z.object({
  trigger: automationTrigger,
  /** Nulo: qualquer cliente ativo. */
  conditions: segmentFilter.nullable(),
  templateId: uuid.nullable(),
  benefit: referralBenefit,
  tagId: uuid.nullable(),
  /** Dias até a mesma automação poder agir de novo para o mesmo cliente. */
  cooldownDays: z.number().int().min(0).max(730),
  startsOn: isoDate.nullable(),
  endsOn: isoDate.nullable(),
  maxPerCustomer: z.number().int().min(1).max(1000).nullable(),
  maxPerMonth: z.number().int().min(1).max(100_000).nullable(),
}).superRefine((a, ctx) => {
  const issue = (path: string[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  if (!a.templateId && a.benefit.kind === 'none' && !a.tagId) issue(['templateId'], 'Escolha ao menos uma ação: mensagem, benefício ou etiqueta');
  if (a.startsOn && a.endsOn && a.endsOn < a.startsOn) issue(['endsOn'], 'O fim deve ser depois do início');
  // Conceder aqui criaria o próprio acontecimento que dispara a regra.
  if (a.trigger.type === 'benefit_expiring' && a.benefit.kind !== 'none') issue(['benefit', 'kind'], 'Aviso de vencimento não concede benefício');
  if (['near_reward', 'reward_earned'].includes(a.trigger.type) && a.benefit.kind === 'stamps') issue(['benefit', 'kind'], 'Este gatilho não concede carimbos, para a automação não disparar a si mesma');
});
export type AutomationDefinition = z.output<typeof automationDefinition>;
export const automationInput = z.object({ name: text(60, 2), definition: automationDefinition });
export type AutomationInput = z.output<typeof automationInput>;
export const automationStatusInput = z.object({ status: z.enum(['active', 'paused', 'archived']) });
export type AutomationStatus = 'draft' | 'active' | 'paused' | 'archived';
export type Automation = AutomationInput & { id: string; version: number; status: AutomationStatus; activatedAt: string | null; templateName: string | null; benefitLabel: string | null; tagName: string | null; runs: number; lastRunAt: string | null; stats: SendStats };
/** `basis`: `now` conta quem dispararia agora; `history` conta os acontecimentos dos últimos 30 dias. Nada é enviado nem concedido. */
export type DryRun = { basis: 'now' | 'history'; matches: number; customers: number; withoutConsent: number; sample: { id: string; name: string; text: string | null; blocked: string | null }[]; warnings: string[] };
export type AutomationRun = { id: string; customer: { id: string; name: string }; status: 'done' | 'skipped' | 'failed'; reason: string | null; benefit: string | null; tag: boolean; message: MessageStatus | null; messageReason: string | null; at: string };
export const runQuery = z.object({ cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(25), status: z.enum(['done', 'skipped', 'failed']).optional() });

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export function describeTrigger(t: AutomationTrigger, programName = 'um programa'): string {
  switch (t.type) {
    case 'customer_joined': return 'Quando alguém entra no clube';
    case 'activity': return t.event === 'visit' ? 'A cada visita confirmada' : t.event === 'purchase' ? 'A cada compra confirmada' : 'A cada visita ou compra confirmada';
    case 'inactive': return `Quando o cliente completa ${plural(t.days, 'dia', 'dias')} sem visita nem compra. Repete só se ele voltar e parar de novo`;
    case 'returned': return `Quando o cliente volta depois de ${plural(t.days, 'dia', 'dias')} ou mais`;
    case 'near_reward': return `Quando falta no máximo ${plural(t.missing, 'carimbo', 'carimbos')} em ${programName}. Uma vez por cartão`;
    case 'reward_earned': return 'Quando o cliente conquista uma recompensa por carimbos';
    case 'benefit_expiring': return `${plural(t.days, 'dia', 'dias')} antes de vencer uma recompensa, pontos ou cashback`;
    case 'referral_qualified': return 'Quando a indicação do cliente é confirmada';
    case 'birthday': return `${t.daysBefore ? `${plural(t.daysBefore, 'dia', 'dias')} antes do` : 'No'} aniversário. Uma vez por ano; 29 de fevereiro conta como 28 nos anos comuns`;
  }
}

// ---------- Relatório ----------
export type SendReport = {
  windowNote: string; total: SendStats;
  campaigns: { id: string; name: string; status: CampaignStatus; attributionDays: number; stats: SendStats }[];
  automations: { id: string; name: string; status: AutomationStatus; runs: number; benefits: number; stats: SendStats }[];
};
export const formatMinute = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

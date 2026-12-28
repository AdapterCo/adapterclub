import type { AutomationStatus, CampaignStatus, Coupon, Grant, MessageStatus, Permission, PrivacyRequestItem, ReferralRewardView, ReferralStatus, Role, TemplateStatus } from '@club/contracts';

type Tone = 'neutral' | 'ok' | 'warn' | 'danger';
type Status = Record<string, { label: string; tone: Tone }>;

export const SEGMENTS = ['Barbearia', 'Salão de beleza', 'Estúdio de sobrancelhas', 'Cafeteria', 'Restaurante', 'Hamburgueria', 'Lava-rápido', 'Pet shop', 'Outro'];

export const TIMEZONES = [
  ['America/Sao_Paulo', 'Brasília, Sul, Sudeste e Goiás'], ['America/Bahia', 'Bahia'], ['America/Fortaleza', 'Ceará, Maranhão, Piauí, Paraíba e Rio Grande do Norte'],
  ['America/Recife', 'Pernambuco'], ['America/Maceio', 'Alagoas e Sergipe'], ['America/Belem', 'Pará (leste) e Amapá'], ['America/Santarem', 'Pará (oeste)'],
  ['America/Araguaina', 'Tocantins'], ['America/Campo_Grande', 'Mato Grosso do Sul'], ['America/Cuiaba', 'Mato Grosso'], ['America/Manaus', 'Amazonas'],
  ['America/Porto_Velho', 'Rondônia'], ['America/Boa_Vista', 'Roraima'], ['America/Rio_Branco', 'Acre'], ['America/Noronha', 'Fernando de Noronha'],
] as const;

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Proprietário', manager: 'Gerente', attendant: 'Atendente', marketing: 'Marketing', analyst: 'Financeiro e análise',
};

/** Só as permissões que já têm efeito. Assinatura entra na fase 6. */
export const PERMISSION_LABEL: Partial<Record<Permission, string>> = {
  'tenant.manage': 'Configurar empresa e marca', 'unit.manage': 'Gerenciar unidades', 'members.manage': 'Gerenciar equipe',
  'customer.read': 'Consultar clientes', 'customer.manage': 'Editar clientes', 'loyalty.issue': 'Confirmar visitas e compras', 'loyalty.adjust': 'Ajustar saldos, estornar compras e corrigir indicações',
  'reward.redeem': 'Fazer resgates, usar cupons e cashback', 'campaign.manage': 'Serviços e produtos, programas, recompensas, cupons, segmentos, indicações, campanhas e automações', 'integration.manage': 'Conectar o WhatsApp', 'report.read': 'Ver relatórios', 'audit.read': 'Ver auditoria',
};

export const REWARD_KIND: Record<string, string> = {
  service: 'Serviço', product: 'Produto', discount_fixed: 'Desconto em reais', discount_percent: 'Desconto percentual', benefit: 'Outro benefício',
};
export const PROGRAM_STATUS: Status = {
  draft: { label: 'Rascunho', tone: 'neutral' }, published: { label: 'Publicado', tone: 'ok' }, paused: { label: 'Pausado', tone: 'warn' },
};
export const COUPON_STATUS: Record<Coupon['status'], { label: string; tone: Tone }> = {
  draft: { label: 'Rascunho', tone: 'neutral' }, scheduled: { label: 'Agendado', tone: 'warn' }, active: { label: 'Ativo', tone: 'ok' },
  paused: { label: 'Pausado', tone: 'warn' }, expired: { label: 'Vencido', tone: 'neutral' }, ended: { label: 'Encerrado', tone: 'neutral' },
};
export const MEMBER_STATUS: Status = {
  invited: { label: 'Cadastro pendente', tone: 'warn' }, disabled: { label: 'Sem acesso', tone: 'neutral' },
};
export const REFERRAL_STATUS: Record<ReferralStatus, { label: string; tone: Tone }> = {
  captured: { label: 'Link aberto', tone: 'neutral' }, associated: { label: 'Cadastro feito', tone: 'warn' }, pending: { label: 'Aguardando prazo', tone: 'warn' }, qualified: { label: 'Qualificada sem benefício', tone: 'warn' },
  rewarded: { label: 'Benefício concedido', tone: 'ok' }, rejected: { label: 'Rejeitada', tone: 'neutral' }, reversed: { label: 'Revertida', tone: 'danger' },
};
export const REFERRAL_REWARD_STATUS: Record<ReferralRewardView['status'], { label: string; tone: Tone }> = {
  issued: { label: 'Concedido', tone: 'ok' }, skipped: { label: 'Não concedido', tone: 'warn' }, reversed: { label: 'Desfeito', tone: 'neutral' }, kept: { label: 'Mantido', tone: 'neutral' },
};
export const TEMPLATE_STATUS: Record<TemplateStatus, { label: string; tone: Tone }> = {
  draft: { label: 'Rascunho', tone: 'neutral' }, pending: { label: 'Em análise', tone: 'warn' }, approved: { label: 'Aprovado', tone: 'ok' }, rejected: { label: 'Reprovado', tone: 'danger' },
  paused: { label: 'Pausado pelo WhatsApp', tone: 'warn' }, disabled: { label: 'Desativado pelo WhatsApp', tone: 'danger' }, archived: { label: 'Arquivado', tone: 'neutral' },
};
export const CAMPAIGN_STATUS: Record<CampaignStatus, { label: string; tone: Tone }> = {
  draft: { label: 'Rascunho', tone: 'neutral' }, scheduled: { label: 'Agendada', tone: 'warn' }, running: { label: 'Enviando', tone: 'warn' }, paused: { label: 'Pausada', tone: 'warn' },
  completed: { label: 'Concluída', tone: 'ok' }, cancelled: { label: 'Cancelada', tone: 'neutral' }, failed: { label: 'Não iniciada', tone: 'danger' },
};
export const AUTOMATION_STATUS: Record<AutomationStatus, { label: string; tone: Tone }> = {
  draft: { label: 'Rascunho', tone: 'neutral' }, active: { label: 'Ativa', tone: 'ok' }, paused: { label: 'Pausada', tone: 'warn' }, archived: { label: 'Arquivada', tone: 'neutral' },
};
export const MESSAGE_STATUS: Record<MessageStatus, { label: string; tone: Tone }> = {
  pending: { label: 'Na fila', tone: 'neutral' }, sending: { label: 'Enviando', tone: 'neutral' }, sent: { label: 'Enviada', tone: 'neutral' }, delivered: { label: 'Entregue', tone: 'ok' },
  read: { label: 'Lida', tone: 'ok' }, failed: { label: 'Falhou', tone: 'danger' }, suppressed: { label: 'Não enviada', tone: 'warn' },
};
export const PRIVACY_TYPE: Record<PrivacyRequestItem['type'], string> = { access: 'Cópia dos dados', correction: 'Correção de dados', deletion: 'Exclusão de dados' };
export const GRANT_STATUS: Record<Grant['status'], { label: string; tone: Tone }> = {
  available: { label: 'Disponível', tone: 'ok' }, reserved: { label: 'Reservada', tone: 'warn' }, redeemed: { label: 'Resgatada', tone: 'neutral' },
  expired: { label: 'Vencida', tone: 'neutral' }, cancelled: { label: 'Cancelada', tone: 'neutral' },
};

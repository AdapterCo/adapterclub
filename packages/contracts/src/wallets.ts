/** Cartão nas carteiras do celular. */
import { z } from 'zod';

export const walletProvider = z.enum(['apple', 'google']);
export type WalletProvider = z.output<typeof walletProvider>;
export const WALLET_NAME: Record<WalletProvider, string> = { apple: 'Apple Wallet', google: 'Google Wallet' };

/** Só as carteiras configuradas aparecem. Lista vazia: vale o cartão web. */
export type CardWallet = { provider: WalletProvider; simulated: boolean; active: boolean };
/** `url` nula: simulador do Google, que não tem página para abrir. */
export type WalletIssued = { url: string | null; simulated: boolean };

/** Motivo seguro de a carteira ligada no ambiente não funcionar. */
export const WALLET_PROBLEM = {
  files: 'Os arquivos de credencial não foram encontrados ou não puderam ser lidos.',
  expired: 'O certificado está vencido.',
  identity: 'O certificado não corresponde ao identificador do passe ou à equipe configurados.',
  key: 'A chave não corresponde ao certificado.',
  chain: 'O certificado intermediário da Apple não é o emissor do certificado do passe.',
  account: 'O arquivo da conta de serviço do Google é inválido.',
} as const;
export type WalletProblem = keyof typeof WALLET_PROBLEM;
export type WalletStatus = {
  provider: WalletProvider; mode: 'off' | 'dev' | 'on'; problem: WalletProblem | null;
  /** Cartões ativos, quantos estão em um aparelho, quantos esperam atualização e quantos estão com falha. */
  active: number; saved: number; pending: number; failing: number;
};

/** Identificador do cartão da carteira. Mais longo que o código temporário do cartão, para não haver confusão. */
export const WALLET_CODE_LENGTH = 12;

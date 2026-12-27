export const plural = (n: number, one: string, many: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;
export const TENANT_STATUS: Record<string, [string, 'ok' | 'warn' | 'danger' | 'neutral']> = { trial: ['Em avaliação', 'neutral'], active: ['Em operação', 'ok'], suspended: ['Suspensa', 'danger'], closed: ['Encerrada', 'neutral'] };

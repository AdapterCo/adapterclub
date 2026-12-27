# 0001: Fundação técnica

Situação: aceita em 27/12/2026.

## Contexto

A especificação pede TypeScript em monorepo, NestJS, Next.js, PostgreSQL com Prisma, Redis com BullMQ e Docker Compose. O ambiente de desenvolvimento atual não tem Docker, PostgreSQL nem Redis instalados.

## Decisões

1. **Versões fixas, uma geração atrás quando a mais nova é recente.** TypeScript 5.9, NestJS 11, Prisma 7, ESLint 9 e Vitest 4. As versões maiores seguintes já existem, mas o conjunto escolhido é compatível entre si. Atualizar é uma tarefa própria, com a suíte completa.
2. **PostgreSQL real pelo npm (`embedded-postgres`)** em desenvolvimento e testes. Roda RLS, triggers e locks de verdade, sem Docker. Produção usa a imagem oficial.
3. **Pacotes internos exportam TypeScript.** API e worker viram um arquivo com esbuild; os frontends usam `transpilePackages`. O esbuild não emite metadados de decorators, então a injeção no NestJS usa `@Inject()` explícito.
4. **DTOs em Zod em `packages/contracts`**, usados na validação, no OpenAPI e nos tipos dos frontends.
5. **Limite de tentativas no PostgreSQL**, não no Redis. A API continua protegida e disponível sem Redis.
6. **Sessão opaca em cookie HttpOnly**, guardada como hash e rotacionada. Permite revogar na hora, o que um JWT não permite. Detalhes em [segurança](../security/README.md).
7. **Outbox transacional.** Eventos são gravados com a operação e entregues depois pelo worker, no mínimo uma vez.
8. **Sem biblioteca de componentes.** `packages/ui` tem poucos componentes sobre elementos nativos (`dialog`, `details`, `input`), com Tailwind para tokens.

## Consequências

- O banco local usa um fuso diferente de UTC de propósito. Isso revelou datas gravadas com 3 horas de diferença, corrigidas ao fixar a conexão em UTC.
- O Compose existe, mas precisa ser validado em uma máquina com Docker.

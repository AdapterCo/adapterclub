# Adapter Club: regras para quem desenvolve

A especificação completa é [`instrucao.md`](instrucao.md). Em caso de dúvida, ela prevalece sobre este resumo.
O andamento está em [`docs/plano.md`](docs/plano.md) e as decisões técnicas em [`docs/adr/`](docs/adr/).

## Produto

- Produto único: Adapter Club. Idioma pt-BR. Não inventar produtos, módulos ou hardware (nada de "Adapter Tap").
- QR Code e NFC usam **a mesma URL permanente**: `{CARD_URL}/c/{codigoPublico}`. Não usar Web NFC, UID, inventário ou gravação de tags. Não inferir se o acesso veio de NFC ou QR.
- Abrir o link **nunca** concede benefício nem comprova visita.
- Todos os módulos da seção 3 são obrigatórios. As fases definem ordem, não exclusão.
- Tela sem backend real não entra na navegação. Módulo de fase futura não aparece como pronto.
- Integração com o Adapter One está fora do escopo, por decisão do proprietário em 27/12/2026, mesmo que a especificação a cite.
- Deploy atrás do Traefik existente, em um só domínio (`club.adapterco.com.br`), por decisão do proprietário em 27/12/2026. Substitui o Nginx e os subdomínios da especificação. Ver [ADR 0009](docs/adr/0009-traefik-dominio-unico.md).
- O cliente entra sem código por mensagem e a equipe o confirma na loja, por decisão do proprietário em 27/12/2026. Antes disso ele acumula, mas não usa benefícios nem recebe mensagens. Ver [ADR 0010](docs/adr/0010-confirmacao-na-loja.md).
- A equipe é cadastrada direto, com senha inicial e sem convite, e o e-mail só recupera senha, por decisão do proprietário em 27/12/2026. Ver [ADR 0012](docs/adr/0012-equipe-sem-convite.md).
- Desde 01/01/2027, o e-mail também confirma quem cria a empresa, exigido para publicar, e proprietários precisam de duas etapas em staging e produção. Ver [ADR 0013](docs/adr/0013-conta-e-cancelamento-de-visita.md).

## Invariantes (não quebrar)

1. **Tenant** vem da sessão ou de recurso público validado, nunca de ID enviado pelo frontend. Toda query de negócio roda em `db.tenant(tenantId, tx => ...)`, que ativa o RLS. A API conecta com um papel sem `BYPASSRLS`.
2. FKs críticas são compostas com `tenant_id`.
3. Validar permissão **e** unidade no serviço, além do guard. Rota sem decorator de acesso é negada.
4. `benefit_ledger` e `audit_logs` são append-only (trigger no banco). Correção é lançamento compensatório.
5. Emissão, consumo, reserva, concessão, auditoria e outbox ficam na **mesma transação**, com lock da conta.
6. Mutações de visita, compra, ajuste, reserva e resgate exigem `Idempotency-Key`. Mesma chave com payload diferente retorna 409.
7. Regras de programa são versionadas. O ciclo aberto mantém a versão com que começou, e direito conquistado não muda.
8. Validade é conferida na operação, mesmo com o job de expiração atrasado.
9. Dinheiro em centavos inteiros. Carimbos, pontos e dinheiro são dimensões separadas. Sem ponto flutuante.
10. Consentimento de marketing é separado do aceite dos termos e nunca condiciona a fidelidade.
11. Respostas de OTP, login e busca não revelam se um contato existe em outro tenant.
12. Nunca registrar OTP, token, senha, cookie ou `Authorization` em log, auditoria ou outbox.
13. Tokens de operador, cliente e integração não são intercambiáveis.

## Integrações externas

Sem credenciais: contrato, adaptador, simulador de desenvolvimento e testes, com status "não homologada" na documentação e no painel. Simulador é proibido em produção (validação de ambiente). Consultar a documentação oficial vigente antes de implementar SDKs.

## Limites de autonomia

Exigem autorização do proprietário: deploy em produção, migração destrutiva, DNS, certificados, compras, contas de terceiros. Nunca recriar ou alterar gateway, redes, volumes ou containers de outros projetos no VPS. Proibido `docker system prune` e `docker compose down -v` em produção.

## Código

- Monorepo pnpm: `apps/{api,worker,admin,card}`, `packages/{db,domain,contracts,config,ui}`.
- DTOs são schemas Zod em `packages/contracts`, compartilhados com os frontends e usados no OpenAPI.
- NestJS com `@Inject()` explícito (o build usa esbuild, que não emite metadados de decorators).
- Migration nova em `packages/db/prisma/migrations/`. Nunca editar migration já aplicada fora do ambiente local. Toda tabela com `tenant_id` precisa de RLS (há teste que verifica).
- Frontend, backend, migration, testes e documentação evoluem juntos.

## Verificação ao fim de cada fase

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

Os testes usam PostgreSQL real e isolado (binários via npm, sem Docker). Testes que exigem Redis rodam quando `TEST_REDIS_URL` está definida. Se forem pulados, dizer isso no relatório da fase. Registrar pendências, riscos e resultados em `docs/plano.md`.

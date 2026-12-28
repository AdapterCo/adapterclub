# Adapter Club

Plataforma de fidelidade para estabelecimentos. O cliente entra pelo QR Code, pela tag NFC ou pelo link (é a mesma URL permanente), ganha carimbos por visita confirmada, pontos ou cashback por compra paga, usa cupons, resgata recompensas, indica amigos e pode guardar o cartão na carteira do celular. A empresa traz o cliente de volta com campanhas e automações pelo WhatsApp.

- Especificação: [`instrucao.md`](instrucao.md)
- Andamento, pendências e riscos: [`docs/plano.md`](docs/plano.md)
- Regras para quem desenvolve: [`AGENTS.md`](AGENTS.md)

Estão prontas as fases 0 (fundação), 1 (captação e carimbos), 2 (pontos, cashback, cupons e estornos), 3 (CRM, segmentos, indicações e relatórios), 4 (mensagens, campanhas e automações), 5 (Apple Wallet e Google Wallet), 6 (integrações, planos e administração da plataforma) e a parte local da 7 (preparação do lançamento). WhatsApp, carteiras e cobrança ainda não foram homologados com contas reais. **O sistema ainda não pode ir para produção**: o que falta está no [roteiro de lançamento](docs/launch/README.md).

## Rodar localmente

Requisitos: Node 24 ou superior e pnpm 10. O PostgreSQL local vem pelo npm; Docker é opcional.

```bash
cp .env.example .env
pnpm install --frozen-lockfile
pnpm db:start      # deixe aberto em um terminal
pnpm db:migrate
pnpm db:seed
pnpm dev
```

| Endereço | O que é |
|---|---|
| http://localhost:3000 | Painel do estabelecimento; a administração fica em `/plataforma` |
| http://localhost:3001 | Cartões do cliente |
| http://localhost:4000/v1/docs | Documentação da API (não existe em produção) |

`pnpm db:start` também aplica as migrations ao subir. Os dados ficam em `.dev/postgres`.

O worker roda junto com `pnpm dev`. Sem `REDIS_URL`, em desenvolvimento, ele usa temporizadores no próprio processo; nos demais ambientes o Redis é obrigatório. Sem o worker, campanhas e automações não saem, mas visitas, compras e resgates continuam.

Se o seu `.env` é de uma fase anterior, copie de `.env.example` as variáveis que começam com `WHATSAPP_`, `APPLE_`, `GOOGLE_` e `BILLING_`. Na fase 7 entraram `PLATFORM_MFA` e `METRICS_TOKEN`, ambas opcionais no ambiente local.

### Contas fictícias

A seed cria duas empresas isoladas, `barbearia` e `cafe`, cada uma com duas unidades, programas de carimbos, pontos e cashback, uma troca por pontos, o cupom `BEMVINDO10`, segmentos, etiquetas, um programa de indicações, um modelo de mensagem, uma campanha e uma automação em rascunho, uma integração de PDV sem chave, quatro clientes com uma compra cada e um operador de cada perfil. A senha de todas é `senha-ficticia-123`. Há também dois planos fictícios, com preços inventados só para teste. Se o banco já tiver as contas, a seed não altera nada; para receber os dados novos, use um banco vazio.

- Administração da plataforma: `admin@plataforma.exemplo.test`, em http://localhost:3000/plataforma
- Donos: `dono@barbearia.exemplo.test` e `dono@cafe.exemplo.test`
- Equipe: `manager@`, `attendant@`, `marketing@` e `analyst@` nos mesmos domínios
- Clientes: celulares `(11) 99000-0001` a `0004` (barbearia) e `(11) 99100-0001` a `0004` (café)

Nenhum SMS, e-mail ou WhatsApp é enviado de verdade. O cliente entra só com nome e celular; o segundo de cada empresa vem sem confirmação, para testar essa etapa no atendimento. Para ler o link de recuperação de senha, consulte o simulador:

```bash
curl "http://localhost:4000/v1/dev/messages?to=dono%40barbearia.exemplo.test"
```

## Verificar

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

- `pnpm test` cria um PostgreSQL real e temporário. O teste com Redis real só roda com `TEST_REDIS_URL` definida.
- `pnpm test:e2e` sobe o sistema inteiro em portas próprias e precisa do Chromium: rode `pnpm exec playwright install chromium` ou aponte `E2E_CHROMIUM` para um executável já instalado. As telas ficam em `test-results/telas`.
- `E2E_BROWSER=msedge` ou `chrome` usa o navegador já instalado na máquina. `firefox` e `webkit` exigem `pnpm exec playwright install`.
- `pnpm test:load` mede a API com 20 mil clientes em um banco temporário e leva cerca de um minuto.

## Estrutura

| Pasta | Conteúdo |
|---|---|
| `apps/api` | API NestJS |
| `apps/worker` | Campanhas, automações, envio de mensagens, expiração, indicações com espera, exportações, outbox e limpeza (BullMQ) |
| `apps/admin` | Painel do estabelecimento (Next.js) |
| `apps/card` | Página pública e cartões do cliente (Next.js) |
| `packages/contracts` | DTOs, permissões e tipos compartilhados |
| `packages/domain` | Regras de benefícios, segmentos, indicações, mensagens, automações, planos, webhooks e exportações usadas por API e worker |
| `packages/db` | Schema, migrations e acesso com RLS |
| `packages/config` | Validação das variáveis de ambiente |
| `packages/ui` | Componentes e tokens visuais |
| `infra` | Docker, deploy na VPS com Traefik, cópia de segurança e alertas |

## Documentação

[API e fórmulas](docs/api/README.md), [operação e deploy](docs/operations/README.md), [segurança e privacidade](docs/security/README.md), [integrações](docs/integrations/README.md) e [decisões técnicas](docs/adr/).

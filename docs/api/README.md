# API

Base `/v1`. O contrato completo é gerado do código em `/v1/docs`, só em desenvolvimento e teste.

## Convenções

- **Sessão:** cookies `club_staff` (equipe) e `club_customer` (cliente), não intercambiáveis. Em HTTPS recebem o prefixo `__Host-`.
- **Origem:** mutações exigem o cabeçalho `Origin` do painel ou do portal, conforme a rota.
- **Idempotência:** visita e seu cancelamento, ajuste, compra, estorno, geração de cupons, reversão e nova tentativa de indicação, reserva, confirmação e cancelamento de resgate exigem `Idempotency-Key`. Mesma chave com o mesmo conteúdo devolve o resultado original; com conteúdo diferente, 409.
- **Erros:** `{ code, message, requestId, fieldErrors? }`. `message` pode ser mostrada à pessoa.
- **Paginação:** `limit` e `cursor`; a resposta traz `items` e `nextCursor`.
- **Dinheiro:** inteiros em centavos. Percentuais em centésimos de ponto (1000 é 10%).

## Resgate

1. `POST /tenant/redemptions/reserve` bloqueia a recompensa por 10 minutos.
2. `POST /tenant/redemptions/:id/confirm` consome. Se o programa exigir, envie `customerCode`.
3. `POST /tenant/redemptions/:id/cancel` devolve.

Para trocar pontos, comece por `POST /tenant/redemptions/exchange`. Confirmação e cancelamento são os mesmos.

## Compra, cashback e cupom

1. `POST /tenant/purchases` calcula a compra e reserva cupom e cashback por até 10 minutos.
2. `POST /tenant/purchases/:id/confirm` consome a reserva e emite os benefícios. Chame só depois do pagamento.
3. `POST /tenant/purchases/:id/cancel` libera a reserva.
4. `POST /tenant/purchases/:id/refunds` registra estorno parcial (`amountCents`) ou total (sem valor). Não movimenta dinheiro.

A compra leva `grossCents` ou `items`. Com `catalogItemId`, nome e elegibilidade vêm da lista (`/tenant/catalog-items`), e o preço pode mudar.

Registrar compra exige `loyalty.issue`; usar cupom ou cashback, também `reward.redeem`; estornar, `loyalty.adjust`. As regras de cálculo estão na [ADR 0003](../adr/0003-pontos-cashback-cupons.md).

## Relatório `GET /tenant/reports/benefits`

Por programa: emitido, usado, vencido, revertido, devolvido e ajustado no período; saldo atual dos clientes; e contas cujo saldo diverge do ledger. O filtro de unidade vale para o período. Saldos são da empresa toda, e vencimentos automáticos não têm unidade.

## Relatório `GET /tenant/reports/items`

Quantidade, compras, clientes e valor por item no período, antes de cupom e cashback. Compras estornadas por inteiro ficam fora; as sem itens aparecem somadas em `unitemized`. Ver a [ADR 0011](../adr/0011-servicos-e-itens.md).

## CRM, segmentos e indicações

- **Filtro:** `{ match, groups: [{ match, conditions }] }`, com `match` `all` ou `any`, até 5 grupos de 10 condições. `POST /tenant/segments/preview` testa sem salvar.
- **Clientes:** `GET /tenant/customers` combina nome ou telefone, situação, unidade, etiqueta, segmento, atividade, saldo e promoções.
- **Indicações:** `POST /tenant/referrals/program` publica uma nova versão das regras. Rejeitar, corrigir, reverter e tentar de novo exigem `loyalty.adjust`.
- **Dados pessoais:** `GET /tenant/customers/:id/data` gera a cópia; `POST /tenant/customers/:id/anonymize` exclui e não pode ser desfeito.
- **Exportações:** `POST /tenant/exports` responde 202; consulte `GET /tenant/exports` e baixe em `/:id/download`. Limites: 10.000 linhas, 366 dias, 10 pedidos por hora e 24 horas de validade. Exportar clientes exige `customer.manage`; as demais, `report.read`.

As decisões estão na [ADR 0004](../adr/0004-crm-segmentos-indicacoes.md).

## Mensagens, campanhas e automações

- **Canal:** `GET /tenant/messaging` mostra conexão e regras. Conectar exige `integration.manage`; o resto, `campaign.manage`.
- **Modelos:** `/tenant/message-templates`, com `submit`, `sync` e `archive`. Alterar um modelo já enviado para análise cria uma nova versão.
- **Campanhas:** `POST /tenant/campaigns/preview` calcula público e texto. `POST /tenant/campaigns/:id/schedule` aprova, com `confirm: true` e `at` nulo para enviar agora. `PATCH /tenant/campaigns/:id/status` pausa, retoma, cancela ou repete falhas temporárias.
- **Automações:** `POST /tenant/automations/:id/dry-run` simula sem gravar; `GET /tenant/automations/:id/runs` traz o histórico com motivos.
- **Cliente:** `GET` e `PATCH /me/preferences` tratam `marketing` e `operational`; `GET /me/cards/:id/messages` traz as mensagens recebidas.
- **Webhook:** `/webhooks/whatsapp` só aceita corpo assinado com `X-Hub-Signature-256`.

As decisões estão na [ADR 0005](../adr/0005-mensagens-campanhas-automacoes.md).

## Carteiras

- **Cliente:** `GET /me/cards/:id/wallet` lista as carteiras configuradas; lista vazia significa usar o cartão web. `POST .../wallet/apple` e `POST .../wallet/google` emitem e devolvem `url`. Repetir devolve o mesmo cartão. `DELETE .../wallet/:provider` desativa.
- **Painel:** `GET /tenant/wallets` mostra situação, cartões emitidos, pendentes e com falha. Exige `tenant.manage`.
- **iPhone:** `/wallet/apple/v1/...` segue o protocolo da Apple e exige o token do próprio passe, exceto a lista de mudanças, que usa o identificador do aparelho.
- **Atendimento:** `POST /tenant/customers/identify` aceita o código de 12 caracteres do cartão da carteira. Ele só identifica: não serve como `customerCode` no resgate.

As decisões estão na [ADR 0006](../adr/0006-carteiras.md).

## Integrações e webhooks

- **Entrada:** `POST /integrations/events` e `POST /integrations/customers/lookup`, com chave no cabeçalho `Authorization`. O contrato está em [integrações](../integrations/README.md).
- **Painel:** `/tenant/integrations` (conexões, chaves, teste, eventos, reprocessar e descartar) e `/tenant/webhooks` (endereços, segredo, teste e entregas). Exigem `integration.manage`; reprocessar exige também `loyalty.issue`.

## Planos, assinatura e plataforma

- **Empresa:** `GET /tenant/billing` traz plano, uso e situação; `POST /tenant/billing/checkout` pede a troca. O plano só muda com o aviso assinado em `/webhooks/billing`. Exigem `billing.manage`.
- **Recusas do plano:** `PLAN_FEATURE` (403) para recurso não incluído e `PLAN_LIMIT` (409) para limite atingido. Consultar o que já existe nunca é recusado.
- **Empresa suspensa:** `TENANT_SUSPENDED` (403) em gravações, exceto exportar, responder pedidos de dados pessoais e regularizar a assinatura.
- **Administração:** `/platform/...` traz indicadores, empresas, planos, assinaturas, suporte, filas e auditoria, só para administradores da plataforma.

As decisões estão na [ADR 0007](../adr/0007-integracoes-saas.md).

## Conta e monitoramento

- **Duas etapas:** `/auth/staff/mfa` com `setup`, `enable`, `recovery-codes` e `disable`. Com ela ligada, `login` responde `MFA_REQUIRED` (401) até receber `code`.
- **Equipe:** `POST /tenant/members` cadastra com nome, e-mail e senha inicial. Se o e-mail já tem conta, exige a senha atual dela ou responde `EMAIL_IN_USE` (409).
- **E-mail:** `POST /auth/staff/email/confirm` usa o link; `email/resend` envia outro; `email/change` corrige o endereço ainda não confirmado, ou responde `EMAIL_CONFIRMED` (409). Publicar sem confirmação responde `EMAIL_NOT_CONFIRMED` (409).
- **Senha:** `POST /auth/staff/password/change` exige a atual e encerra as outras sessões.
- **Proprietário sem duas etapas:** `OWNER_MFA` (403) nas rotas da empresa, em staging e produção.
- **Cancelar visita:** `POST /tenant/visits/:id/cancel`, com motivo. Recusas: `VISIT_OF_PURCHASE` e `VISIT_CANCELLED` (409). Exige `loyalty.adjust`.
- **Administração sem duas etapas:** `PLATFORM_MFA` (403) em staging e produção.
- **Auditoria:** `GET /tenant/audit`, com o nome de quem agiu. Exige `audit.read`.
- **Métricas:** `GET /health/metrics`, com `METRICS_TOKEN`.

## Fórmulas de campanhas e automações

| Indicador | Cálculo |
|---|---|
| Enviadas | aceitas pelo WhatsApp, inclusive as já entregues e lidas |
| Entregues e lidas | ÷ enviadas. Leitura depende de o cliente permitir a confirmação |
| Voltaram | clientes com visita ou compra depois da mensagem e dentro da janela ÷ enviadas |
| Valor em compras | compras confirmadas na janela, sem os estornos |
| Saídas | consentimentos de oferta revogados na janela |

Cada acontecimento conta só para a última mensagem recebida antes dele. A janela padrão é de 7 dias.

## Fórmulas dos relatórios operacionais

| Indicador | Cálculo |
|---|---|
| Recência | mediana de dias entre a última ida de cada cliente no período e o fim dele (ou agora) |
| Frequência | visitas e compras ÷ clientes ativos |
| Resgate | recompensas conquistadas no período que já foram resgatadas ÷ conquistadas; só na empresa toda |
| Retenção | clientes agrupados pelo mês da primeira ida; em cada mês seguinte, quantos tiveram ao menos uma |
| Conversão de indicações | situação atual dos links abertos no período ÷ links abertos |
| Origem das vendas | compras e estornos do período, separados entre a equipe e cada integração |
| Custo de indicações | benefícios concedidos no período, sem os revertidos; carimbos, pontos e dinheiro separados |

No perfil e nos segmentos, compras estornadas por inteiro não contam, e o valor gasto desconta estornos parciais.

## Fórmulas do relatório `GET /tenant/reports/overview`

O período inclui as duas datas, de meia-noite a meia-noite no fuso da empresa. O período anterior tem a mesma duração e termina onde o atual começa.

| Indicador | Cálculo | Filtra por unidade |
|---|---|---|
| Visitas | visitas confirmadas, sem as canceladas | sim |
| Compras | compras confirmadas | sim |
| Faturamento registrado | valor pago nas compras confirmadas no período − estornos feitos no período | sim |
| Ticket médio | valor pago ÷ compras, antes de estornos | sim |
| Clientes ativos | clientes com ao menos 1 visita ou compra | sim |
| Recorrência | clientes com 2 ou mais idas ÷ clientes ativos | sim |
| Carimbos dados | soma dos lançamentos `issue`, sem ajustes manuais | sim |
| Recompensas conquistadas | cartões completos | sim |
| Recompensas resgatadas | resgates confirmados | sim |
| Novos clientes | vínculos criados | não |
| Conversão da página | sessões que viraram cadastro ÷ sessões abertas | não |

Compra registrada junto com a visita conta como uma ida só. Divisão por zero aparece como "Sem dados", nunca como 0%. A conversão é aproximada: cada aba conta uma sessão, sem identificar a pessoa nem se ela veio de QR, NFC ou link.

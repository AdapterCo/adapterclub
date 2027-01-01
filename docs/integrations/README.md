# Integrações externas

Nenhuma integração externa está homologada. "Simulador" quer dizer que nada sai da máquina, só em desenvolvimento e teste.

| Integração | Situação | Fase | O que falta |
|---|---|---|---|
| Código de acesso (OTP) | Opcional e desligado: a loja confirma o cliente ([ADR 0010](../adr/0010-confirmacao-na-loja.md)). Contrato e simulador | 1 | Só se quiser ligar: escolher o canal e o provedor, com credenciais |
| E-mail (só recuperação de senha) | SMTP, simulador e testes. **Não homologada** | 1 | Um envio real pelo Amazon SES |
| Arquivos | Disco local, funcional | 1 | Decidir se usará armazenamento compatível com S3 |
| WhatsApp | Adaptador da Cloud API, simulador e testes. **Não homologada** | 4 | Conta, número, modelos aprovados e um envio real |
| Apple Wallet | Passe assinado, serviço de atualização, simulador e testes. **Não homologada** | 5 | Conta de desenvolvedor, certificado do passe e um iPhone |
| Google Wallet | Adaptador da API, simulador e testes. **Não homologada** | 5 | Conta de emissor aprovada, conta de serviço e um Android |
| API própria | Contrato v1, chaves e ambiente de teste, funcional | 6 | Nada externo |
| PDV e e-commerce | Contrato padrão. **Não homologadas** | 6 | Escolher os fornecedores e testar com cada um |
| Webhooks de saída | Funcional, testado com servidor local | 6 | Um destino real na internet |
| Cobrança de assinaturas | Contrato e simulador. **Não homologada** | 6 | Provedor, condições comerciais e credenciais |

## E-mail por SMTP

Usado para recuperar a senha ([ADR 0012](../adr/0012-equipe-sem-convite.md)) e para confirmar quem cria a empresa ([ADR 0013](../adr/0013-conta-e-cancelamento-de-visita.md)). No `.env`:

```bash
EMAIL_PROVIDER=smtp
SMTP_HOST=email-smtp.sa-east-1.amazonaws.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=usuário SMTP do serviço
SMTP_PASSWORD=senha SMTP do serviço
EMAIL_FROM="Adapter Club <nao-responda@adapterco.com.br>"
```

Com `SMTP_SECURE=false`, a conexão ainda precisa ser cifrada antes da senha. Ao subir, a API registra `servidor de e-mail pronto` ou `Servidor de e-mail recusou a conexão`, com o código do erro. Falhas de envio aparecem como `E-mail de recuperação não enviado`. O remetente precisa ser de um domínio verificado no serviço.

## Adicionar o provedor de OTP

1. Implemente `Messenger` em `apps/api/src/adapters.ts`, seguindo a documentação oficial vigente.
2. Inclua o nome em `OTP_PROVIDER` e as credenciais em `packages/config`.
3. Teste entrega, falha, tempo limite e limite de envio em conta de homologação.
4. Atualize esta tabela só depois de um envio real confirmado.

## Receber vendas de outro sistema (contrato v1)

Crie a integração e a chave em Integrações, no painel. A chave aparece uma única vez. Comece com uma chave de teste: ela calcula o resultado com as regras reais e desfaz tudo.

```http
POST /v1/integrations/events
Authorization: Bearer ack_live_...
Content-Type: application/json

{
  "version": "1",
  "id": "evt-20261227-0001",
  "type": "purchase.confirmed",
  "occurredAt": "2026-12-27T14:30:00-03:00",
  "unitId": "opcional se a integração atende uma só unidade",
  "customer": { "phone": "11999990001" },
  "data": { "externalId": "venda-1042", "currency": "BRL", "amountCents": 10000 }
}
```

| Tipo | `data` | Permissão da chave |
|---|---|---|
| `purchase.confirmed` | `externalId`, `currency`, `amountCents`; opcionais `ineligibleCents`, `items`, `registerVisit` | `purchases.write` |
| `purchase.cancelled` | `externalId`; opcional `reason`. Estorna tudo o que restar | `purchases.write` |
| `purchase.refunded` | `externalId`, `refundId`, `amountCents`; opcional `reason` | `purchases.write` |
| `visit.confirmed` | `externalId` | `visits.write` |
| `reward.reserved` | `grantId`, obtido na consulta do cliente | `rewards.write` |
| `reward.redeemed` | `redemptionId`; `customerCode` se o programa exigir | `rewards.write` |
| `reward.cancelled` | `redemptionId` | `rewards.write` |

- **Cliente:** um destes: `id`, `code` (código do cartão) ou `phone`. O Club nunca cadastra ninguém a partir de uma venda. Sem cliente reconhecido, o evento fica pendente para a equipe conciliar.
- **Itens:** `name`, `quantity`, `unitCents` e, se quiser, `reference` e `eligible`. A soma precisa ser igual a `amountCents`.
- **Resposta:** HTTP 200 quando o evento foi guardado. O resultado está em `status`: `processed`, `pending` ou `rejected`, com `code` e `reason`.
- **Repetição:** sem resposta, envie de novo com o mesmo `id`. O mesmo `id` com outro conteúdo recebe 409. A mesma venda em outro evento também não credita de novo.
- **Ordem:** estorno que chega antes da venda espera por ela.
- **Data:** até 10 minutos no futuro e 30 dias no passado.
- **Recusas sem registro:** 401 chave, 403 permissão ou plano, 422 formato, 429 mais de 300 chamadas por minuto. Campo desconhecido é recusado: não envie dados de cartão.

`POST /v1/integrations/customers/lookup` com `{ "customer": { ... } }` devolve primeiro nome, saldos e recompensas. Exige `customers.read`. Pontos, cashback e cupons são usados só pelo painel; o contrato v1 não os consome.

### Homologar um fornecedor

1. Consiga a documentação oficial da API dele.
2. Se ele puder enviar o contrato v1, basta uma chave. Senão, escreva a tradução em `ADAPTERS`, em `apps/api/src/integrations.ts`, com testes sobre exemplos reais.
3. Se ele enviar webhooks próprios, implemente a assinatura que ele documenta.
4. Teste venda, repetição, estorno parcial, cancelamento, estorno antes da venda e cliente desconhecido.
5. Só depois mude `homologated` e esta tabela.

## Avisar outro sistema (webhooks de saída)

Cadastre o endereço em Integrações, parte Webhooks. O corpo é `{ version, id, type, occurredAt, data }`, com os mesmos tipos da tabela acima, mais `visit.cancelled`, e sem nome ou telefone. Endereços já cadastrados precisam marcar o evento novo para recebê-lo.

- **Assinatura:** `Club-Signature: t=<segundos>,v1=<hmac>`. Calcule HMAC-SHA256 de `<t>.<corpo original>` com o segredo, compare em tempo constante e recuse `t` com mais de 5 minutos. Na troca de segredo vêm dois `v1` por 24 horas; aceite se um bater.
- **Repetição:** a entrega é no mínimo uma vez e sem ordem garantida. Guarde `id` (também em `Club-Event-Id`) e ignore repetidos.
- **Tentativas:** responda 2xx em até 10 segundos. São 8 tentativas em cerca de 21 horas; depois, o reenvio é pelo painel.
- **Destino:** https e público. Endereços internos e redirecionamentos são recusados.

```js
const [t, ...sigs] = header.split(',').map((p) => p.split('=')[1]);
const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
const valid = Math.abs(Date.now() / 1000 - t) <= 300
  && sigs.some((s) => { const b = Buffer.from(s, 'hex'); return b.length === expected.length && crypto.timingSafeEqual(b, expected); });
```

## Homologar a cobrança

Hoje só há o simulador: nada é cobrado, e ele é recusado em produção. Com `BILLING_PROVIDER=off`, a administração muda os planos à mão.

1. Escolha o provedor e consulte a documentação oficial.
2. Implemente `BillingProvider` em `packages/domain/src/plans.ts` e troque a conferência de assinatura de `/webhooks/billing` pela do provedor.
3. Traduza os avisos dele para `payment.confirmed`, `payment.pending`, `payment.overdue` e `subscription.cancelled`.
4. Teste pagamento, atraso, cancelamento, aviso repetido e fora de ordem em conta de homologação.

## Homologar o WhatsApp

O adaptador nunca falou com a Meta: os testes usam respostas simuladas nos formatos da documentação oficial, consultada em dezembro de 2026. Criar conta e contratar dependem do proprietário.

1. Crie o app na Meta com WhatsApp e um número de teste.
2. Configure `WHATSAPP_PROVIDER=cloud`, `WHATSAPP_API_VERSION`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` e `CREDENTIALS_KEY`. Trocar `CREDENTIALS_KEY` obriga todas as empresas a reconectar.
3. No app, aponte o webhook para `{API_URL}/v1/webhooks/whatsapp` e assine `messages` e `user_preferences`. A URL precisa ser pública e com HTTPS.
4. Inscreva o app na conta da empresa (`POST /{WABA_ID}/subscribed_apps`). O painel ainda não faz isso; sem este passo, os status não chegam.
5. Conecte a conta em Campanhas, na parte WhatsApp e regras.
6. Envie um modelo para análise e confira a aprovação, a reprovação e a mudança de categoria.
7. Com um telefone próprio, confira envio, entrega, leitura, número sem WhatsApp, resposta SAIR e o botão de parar ofertas.
8. Atualize a tabela só depois disso.

Fontes: [modelos](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview), [gestão de modelos](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-management), [códigos de erro](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes), [webhook](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint), [status](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status) e [preferências](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/user_preferences).

### Simulador

O final do telefone decide o resultado: `9991` sem WhatsApp, `9992` fora do ar, `9993` parou as ofertas, `9994` enviada e não entregue. Nos demais, a mensagem é entregue. Modelo com a palavra "reprovar" é reprovado.

## Homologar a Apple Wallet

O passe nunca foi aberto em um iPhone. Conta, certificado e custos dependem do proprietário.

1. Na conta de desenvolvedor da Apple, crie um Pass Type ID (começa com `pass.`) e o certificado dele.
2. Converta o certificado, a chave e o intermediário WWDR para PEM. Guarde fora do repositório, com leitura só para o usuário do serviço, e monte os mesmos arquivos na API e no worker.
3. Configure `APPLE_WALLET_PROVIDER=apple`, as variáveis `APPLE_*` e `CREDENTIALS_KEY`. **Trocar `CREDENTIALS_KEY` ou o Pass Type ID impede a atualização dos passes já instalados.**
4. `API_URL` precisa ser pública e com HTTPS. O iPhone chama `{API_URL}/v1/wallet/apple`.
5. Adicione o cartão em um iPhone, registre uma visita e confira a atualização. Depois desative e confira que ele aparece sem validade.
6. Troque o botão do cartão web pelo selo oficial "Add to Apple Wallet", conforme as regras de marca.
7. Anote o vencimento do certificado. Vencido, ele desliga a emissão e as atualizações da Apple; o cartão web continua.

Fontes: [criar o passe](https://developer.apple.com/documentation/walletpasses/building-a-pass), [distribuir e atualizar](https://developer.apple.com/documentation/walletpasses/adding-a-web-service-to-update-passes) e [APNs](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns).

## Homologar a Google Wallet

O adaptador nunca falou com o Google: os testes usam respostas simuladas nos formatos da documentação.

1. Crie a conta de emissor no Google Wallet Console, ative a API e autorize uma conta de serviço como desenvolvedora.
2. Guarde o JSON da conta de serviço como no passo 2 da Apple. Configure `GOOGLE_WALLET_PROVIDER=google`, `GOOGLE_WALLET_ISSUER_ID` e `GOOGLE_WALLET_CREDENTIALS_FILE`.
3. `API_URL` precisa ser pública e com HTTPS: o Google busca nela o logo da empresa.
4. Em modo de demonstração, só contas de teste salvam o cartão, marcado como teste. Peça o acesso de publicação ao Google antes de divulgar.
5. Em um Android, salve o cartão, registre uma visita, confira a atualização e depois a desativação.
6. Troque o botão pelo oficial "Adicionar à Carteira do Google", em português. O Google não permite versão própria do botão.

Fontes: [cartões de fidelidade](https://developers.google.com/wallet/retail/loyalty-cards), [objeto](https://developers.google.com/wallet/reference/rest/v1/loyaltyobject), [classe](https://developers.google.com/wallet/reference/rest/v1/loyaltyclass) e [regras de marca](https://developers.google.com/wallet/retail/loyalty-cards/resources/brand-guidelines).

### Simulador das carteiras

Com `dev`, o arquivo da Apple é gerado e assinado de verdade, mas com um certificado de teste que o iPhone recusa. No Google, nada sai da máquina. A tela do cliente e o painel avisam.

## QR Code e NFC

Não são integrações. A tag guarda a mesma URL do QR Code, gravada por qualquer aplicativo de NFC. Falta testar a leitura em aparelhos Android e iPhone reais.

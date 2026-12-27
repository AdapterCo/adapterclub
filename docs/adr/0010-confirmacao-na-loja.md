# ADR 0010: confirmação do cliente na loja

Situação: aceita em 27/12/2026, por decisão do proprietário. Substitui o código por mensagem exigido na seção 6.2 da especificação.

## Decisão

- O cliente informa nome e celular e o cartão abre na hora, sem código. A sessão fica naquele aparelho.
- Ele já acumula. Resgatar, trocar pontos, usar cupom ou cashback só depois que a loja o confirma.
- A equipe confirma no atendimento, com o código que está na tela do cliente. Pode corrigir o número nesse momento.
- Se o celular já tem cartão naquele clube, nada dele é mostrado. O aparelho novo gera um código de 10 minutos e a equipe libera. O aparelho antigo perde o acesso, e os cartões de carteira dele são cancelados.
- Cada empresa libera apenas o próprio cartão.
- `OTP_PROVIDER=off` é o padrão e vale também em produção. O código por mensagem continua no sistema, hoje só com simulador.

## Como funciona

- Cada aparelho é uma identidade em `customers`, sem contato associado. Liberar troca o `customer_id` do vínculo; saldo, histórico e consentimentos ficam no cartão.
- `tenant_customers.confirmed_at` e `confirmed_by` guardam a confirmação. Quem já existia antes desta mudança tinha confirmado o celular por código e continua confirmado.
- `device_requests` guarda só o HMAC do código de pedido, que não vale como código do cartão.
- A permissão é `loyalty.issue`, a mesma de quem registra visitas. Tudo entra na auditoria, sem o telefone.
- A sessão do cliente dura 365 dias sem uso e se renova quando ele abre o cartão.

## Consequências aceitas

- Até a confirmação, o número pode estar errado ou ser de outra pessoa. Por isso ele não recebe mensagens, não entra em campanhas e não conclui indicações.
- Quem digita um número descobre se ele já tem cartão **naquele** clube. Não descobre de quem é nem se existe em outros. Há limite de tentativas por IP.
- Quem troca de aparelho ou apaga os dados do navegador precisa ir a cada loja.
- A segurança da liberação depende de a equipe conferir quem está pedindo. A tela orienta isso.
- Voltar a exigir código por mensagem não alcança quem entrou sem ele: esses aparelhos não têm contato confirmado e precisam de uma transição antes da troca.

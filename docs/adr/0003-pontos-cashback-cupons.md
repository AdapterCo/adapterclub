# 0003: Pontos, cashback, cupons e estornos

Situação: aceita em 27/12/2026. Complementa a [ADR 0002](0002-isolamento-e-saldos.md).

## Saldo por lotes

- Cada crédito de pontos ou cashback vira um lote com quantidade restante, liberação e vencimento. O consumo começa pelo lote que vence primeiro.
- Toda baixa registra de quais lotes saiu (`benefit_allocations`, só inclusão).
- Duas igualdades valem sempre: soma do ledger = saldo − débito, e soma do que resta nos lotes = saldo. O relatório de benefícios confere as duas e mostra as contas divergentes.

## Compra em duas etapas

- Abrir a compra calcula tudo e reserva cupom e cashback por até 10 minutos. Só a confirmação, depois do pagamento, consome a reserva e emite benefícios.
- Ordem do cálculo: valor elegível, menos cupom, menos cashback usado. Pontos e cashback novos incidem sobre o que sobra. O programa pode incluir a parte paga com cashback.
- Programas só se somam quando todos os envolvidos permitem. Caso contrário vale o publicado há mais tempo entre os que atendem a unidade.
- A reserva vencida é liberada pelo worker ou pela próxima operação do cliente, o que vier antes.

## Estorno

- O estorno parcial reverte benefícios na proporção do valor devolvido, com arredondamento acumulado. O estorno total reverte tudo.
- O cashback usado na compra volta como lote novo, com pelo menos 30 dias de validade.
- Benefício já vencido não é cobrado. Benefício já usado vira débito, compensado só por créditos futuros e nunca em dinheiro.
- O estorno total devolve o uso do cupom e retira os carimbos do cartão ainda aberto. Cartão completo e recompensa conquistada são mantidos.
- O sistema registra o estorno, mas não movimenta dinheiro.

## Troca por pontos

Reservar separa pontos e estoque; confirmar consome; cancelar ou deixar vencer devolve os dois.

## Cupons

- O código fica em texto simples, porque a empresa e o cliente precisam vê-lo. Ele não autentica ninguém, e há limite de tentativas por operador.
- Código inexistente, vencido ou de outro cliente recebe a mesma resposta.
- O limite de usos é contado com a campanha bloqueada, então confirmações simultâneas não o ultrapassam.

## Limitações aceitas

- O estorno parcial é proporcional: não sabe qual item foi devolvido.
- Vencimento automático não pertence a uma unidade e só aparece na visão da empresa toda.
- Cashback é crédito promocional do próprio estabelecimento: não é sacado nem transferido.

## Alternativas descartadas

- **Saldo único com uma data de vencimento:** não permite vencimento por compra nem uso parcial correto.
- **Emitir na abertura e desfazer se não houver pagamento:** o cliente poderia gastar um benefício de uma compra não paga.
- **Saldo negativo no estorno:** confundiria o cliente e quebraria a regra de saldo mínimo zero no banco.

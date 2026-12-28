# ADR 0011: serviços e produtos no atendimento

Situação: aceita em 27/12/2026, a pedido do proprietário.

## Contexto

A equipe dava o carimbo sem informar valor nem consumo, então os relatórios não mostravam o que vende. O sistema já guardava itens de compra, mas só os recebia de um PDV.

## Decisão

- Cada empresa tem uma lista única de serviços e produtos, com nome, preço e se o item gera e aceita benefícios. Sem estoque, nota fiscal ou cobrança: o Club não é um PDV.
- **Registrar atendimento** é a ação principal. Junta itens, valor, cupom, cashback e carimbo em uma confirmação. Dá para mudar o preço ou digitar só o valor.
- **Só carimbar, sem valor** continua, como ação secundária.
- Gerenciar a lista exige `campaign.manage`. Usá-la no atendimento exige `loyalty.issue`.

## Como funciona

- Com `catalogItemId`, o servidor usa o nome e a elegibilidade do cadastro. O preço vem do atendimento, e a diferença para a tabela entra na auditoria da compra.
- `purchase_items` guarda nome e preço da venda. Mudar o cadastro não altera compras antigas.
- Itens saem da lista, mas não são apagados.
- O relatório junta itens pelo nome, sem diferenciar maiúsculas, para somar vendas do balcão e do PDV.

## Limites aceitos

- O relatório mostra valor de tabela dos itens, antes de cupom e cashback. O faturamento continua no relatório de desempenho.
- Compra estornada por inteiro sai do relatório de itens. No estorno parcial os itens ficam, com aviso, porque ele não diz qual voltou.
- Item fora da lista só entra por integração. No balcão, use o valor digitado ou cadastre o item.
- A lista é da empresa toda, sem preço por unidade, e aceita até 500 itens.

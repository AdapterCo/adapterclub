# 0002: Isolamento entre empresas e cálculo de saldos

Situação: aceita em 27/12/2026.

## Isolamento

- Toda tabela com `tenant_id` tem RLS forçado, exceto `staff_tokens`, usada antes de existir uma empresa ativa. A API conecta com um papel sem `BYPASSRLS`.
- `db.tenant(id, fn)` abre a transação e define a empresa só para ela. Há escopos equivalentes para cliente, operador e sistema. Sem escopo, a consulta não devolve linhas.
- Chaves estrangeiras críticas incluem `tenant_id`, então um vínculo entre empresas é recusado pelo banco mesmo se a aplicação errar.
- O frontend nunca envia a empresa: ela vem da sessão do operador ou do código público validado.

## Carimbos

- `benefit_ledger` é a fonte da verdade e só aceita inclusão (trigger). `loyalty_accounts.balance` e o progresso do ciclo são projeções gravadas na mesma transação, com a conta bloqueada.
- Correção é um lançamento novo com justificativa. Nada é editado ou apagado.
- Programas têm versões imutáveis. O cartão aberto termina com a versão em que começou, e a recompensa conquistada guarda uma cópia do que foi prometido.
- Resgate tem duas etapas: reservar por 10 minutos e confirmar. Índices únicos parciais e locks impedem dois resgates do mesmo direito.
- `Idempotency-Key` é gravada na mesma transação da operação. Repetir devolve o resultado original; mudar o conteúdo devolve 409.
- A validade é conferida na operação. O worker só organiza o que já venceu.

## Alternativas descartadas

- **Um schema ou banco por empresa:** migrations e relatórios da plataforma ficariam caros sem ganho proporcional agora.
- **Só filtro na aplicação:** um `where` esquecido vazaria dados.
- **Saldo calculado sempre pela soma:** exato, mas não oferece uma linha para bloquear em operações simultâneas.

Pontos, cashback e cupons estão na [ADR 0003](0003-pontos-cashback-cupons.md).

# 0004: CRM, segmentos e indicações

Situação: aceita em 27/12/2026. Complementa as ADRs [0002](0002-isolamento-e-saldos.md) e [0003](0003-pontos-cashback-cupons.md).

## Segmentos e etiquetas

- O filtro é um JSON tipado: grupos de condições com campos, operadores e valores fechados. O servidor compila cada condição em SQL parametrizado; nenhum texto do usuário vira consulta.
- Segmentos e etiquetas automáticas são calculados na consulta. Não há lista guardada, então não existe segmento desatualizado.
- Etiqueta automática não pode depender de outra etiqueta, o que impede ciclos.
- Cupom exclusivo confere o segmento na hora de abrir a compra. Segmento usado por cupom em aberto não pode ser arquivado.

## Indicações

- Caminho: link aberto, cadastro, espera opcional, qualificada, benefício concedido. Saídas: rejeitada ou revertida.
- O link é a URL permanente da empresa com `?ref=`. Abrir o link e se cadastrar não geram benefício: só a primeira visita ou compra confirmada pela equipe.
- As regras são versionadas. A indicação segue a versão vigente quando o link foi aberto. Pausar impede novas indicações e honra as que já têm cadastro.
- Código inválido, de outra empresa ou de programa pausado recebe a mesma resposta de um código válido e não impede o cadastro.
- Qualificação, benefício, auditoria e outbox ficam na transação da visita ou da compra. Se o benefício não puder ser concedido, a visita vale e o motivo fica registrado para nova tentativa.
- Travas na ordem indicado, quem indicou, indicação. Quem indica entrou antes, então a ordem não forma ciclo.
- O estorno que deixa a compra abaixo do mínimo reverte a indicação. Pontos e cashback já usados viram compensação; cupom, recompensa e cartão completo já usados são mantidos.

## Antifraude

- E-mail igual, ou nome e nascimento iguais, rejeita a indicação e abre um alerta. O cadastro não é bloqueado.
- Visitas, créditos manuais, ajustes e resgates em excesso abrem no máximo um alerta por caso e por dia. São sinais para revisão, sem bloqueio nem mudança de saldo.

## Exclusão de dados

- Remove nome, telefone, e-mail, nascimento, preferências, notas, etiquetas e o vínculo com o login. Mantém lançamentos, compras e valores, porque o ledger só aceita inclusão.
- Guarda um código derivado do telefone por HMAC, por empresa, para a mesma pessoa não voltar como indicada.
- Os cartões da pessoa em outras empresas não mudam.

## Exportações

A API gera o arquivo depois de responder, e o worker retoma o que ficou parado. O conteúdo fica no banco, protegido por RLS, por 24 horas e só para quem pediu. Células que começam como fórmula são neutralizadas.

## Limitações aceitas

- O segmento é recalculado a cada uso. O desempenho com bases grandes não foi medido.
- Dois celulares com dados diferentes passam pela detecção automática. O limite mensal e o alerta de volume reduzem o abuso.
- Depois de revertida por estorno, a indicação não volta a valer em outra compra.
- Motivos digitados pela equipe ficam no extrato e na auditoria, que não podem ser apagados.

## Alternativas descartadas

- **Guardar os clientes de cada segmento e atualizar por job:** criaria atraso e dependeria do worker para um cupom valer.
- **Conceder no cadastro:** permitiria criar contas para ganhar benefício.

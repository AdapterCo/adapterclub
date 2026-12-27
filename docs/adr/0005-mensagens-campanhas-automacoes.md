# 0005: Mensagens, campanhas e automações

Situação: aceita em 27/12/2026. Complementa as ADRs [0002](0002-isolamento-e-saldos.md), [0003](0003-pontos-cashback-cupons.md) e [0004](0004-crm-segmentos-indicacoes.md).

## Canal

- Contrato único, `WhatsAppProvider`, com dois adaptadores: a Cloud API da Meta e o simulador. O simulador é proibido em produção.
- Cada empresa conecta a própria conta. O token é cifrado com AES-256-GCM, amarrado à empresa, e nunca volta para a tela.
- Só saem modelos aprovados. O texto enviado para análise não muda: uma nova redação cria outra versão. As variáveis formam uma lista fechada, preenchida pelo servidor.

## Fila e entrega

- A fila é a tabela `messages`. O Redis só agenda as rotinas, então reiniciar ou perder o Redis não perde mensagens.
- Consentimento, situação do cliente, limite semanal, silêncio, campanha e modelo são conferidos **no envio**, com o cliente travado, e não só no agendamento.
- Oferta exige consentimento de marketing. Aviso não exige, e o cliente pode desligá-lo. Aviso que a Meta reclassifica como marketing passa a exigir consentimento.
- A API da Meta não aceita chave de idempotência. Se a resposta se perde, a mensagem fica como "sem confirmação" e **não é repetida**; o webhook corrige o estado depois. O sistema prefere perder uma oferta a mandá-la duas vezes.
- Falha temporária é repetida com espera crescente. Problema na conta para a fila da empresa até reconectar.
- Webhooks exigem assinatura, ignoram repetição e nunca voltam o estado.

## Saída

Responder SAIR, parar as ofertas no WhatsApp ou desmarcar no cartão revoga o consentimento e retira as ofertas da fila. "Retomar" no WhatsApp não recria o consentimento: isso só acontece no cartão, com o texto vigente.

## Campanhas

Passam por rascunho, prévia e aprovação registrada. O público é calculado no início do envio. O cupom individual nasce na hora de enviar a cada cliente. O resultado conta retorno, compras e saídas dentro da janela, atribuídos só à última mensagem recebida: é correlação, não prova de causa, e a tela diz isso.

## Automações

- O motor pergunta ao banco quem está na condição e ainda não tem execução. Uma chave única por acontecimento impede repetição, mesmo com dois workers.
- Benefício, etiqueta, mensagem na fila, auditoria e outbox ficam na mesma transação.
- Ativar não alcança o passado. Depois de uma parada, acontecimentos de até 3 dias são recuperados.
- Bônus de automação não conta como visita nem compra, e combinações que disparariam a si mesmas são recusadas.
- O benefício não depende de aceitar ofertas: quem não aceita ganha igual e só não recebe a mensagem.

## Limitações aceitas

- Uma mensagem sem confirmação pode não ter saído, e ninguém é avisado além do estado na tela.
- Relatórios e varreduras não foram medidos com bases grandes.
- O sistema não recebe conversas: outras respostas do cliente são ignoradas e não ficam guardadas.

## Alternativas descartadas

- **Uma tarefa no Redis por mensagem:** criaria duas fontes de verdade e dependeria do Redis para não duplicar.
- **Repetir envios sem resposta:** arriscaria mensagem em dobro, custo e bloqueio do número.

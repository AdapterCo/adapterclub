# 0007: Integrações, planos e administração da plataforma

Situação: aceita em 27/12/2026. Complementa as ADRs [0002](0002-isolamento-e-saldos.md) e [0003](0003-pontos-cashback-cupons.md).

## Eventos recebidos

- Existe um contrato normalizado, versão 1, igual para API, PDV e loja virtual. Nenhum fornecedor foi definido, então nenhum campo ou endereço específico foi presumido. A integração com o Adapter One saiu do escopo por decisão do proprietário em 27/12/2026.
- A chave define a empresa, as unidades e o que pode ser feito. Ela usa os mesmos serviços do atendimento: limites, regras, alertas, auditoria e eventos são iguais.
- O evento e o efeito ficam na mesma transação, com ponto de retorno. Uma recusa desfaz o efeito e guarda o motivo; uma falha inesperada desfaz tudo, e a origem pode repetir.
- São três travas contra duplicidade: id do evento, id da venda e id do estorno. Eventos da mesma venda entram um por vez.
- O benefício é calculado na recepção, com as regras vigentes nesse momento, e não na data informada pela origem.
- Uma venda não cadastra clientes: faltariam o aceite dos termos e a confirmação do telefone. Sem cliente, o evento fica pendente.
- A chave de teste executa tudo e desfaz. Por isso o resultado é fiel às regras reais.
- Pontos, cashback e cupons não são consumidos pela API nesta versão. Isso pede uma reserva em duas etapas combinada com cada PDV.

## Webhooks de saída

- As entregas nascem na mesma transação que publica o evento interno. A garantia é de no mínimo uma vez, sem ordem.
- O segredo é cifrado por empresa. A troca mantém o anterior por 24 horas.
- O IP de destino é conferido na hora da conexão, porque o DNS pode mudar depois do cadastro.

## Planos

- Recursos, limites e preços ficam no banco e são editados pela administração. Quem já existia recebeu o plano "Acesso completo", sem limites, até a definição comercial.
- O plano limita o que é novo. Nada é apagado, e programas já publicados continuam creditando: a troca de plano não pode prejudicar o cliente final. Campanhas, automações, webhooks e API param.
- Os limites são conferidos com a assinatura travada, então pedidos simultâneos não passam juntos.
- Assinatura vencida tem tolerância definida no plano. Depois dela, a empresa só consulta, exporta, atende pedidos de dados pessoais e regulariza.
- Suspensão pela assinatura e pela administração são separadas: uma não desfaz a outra.
- A contratação só vale com o aviso assinado da cobrança, nunca com a volta do navegador.

## Administração

- Fica em uma área separada, com permissão própria, concedida por comando no servidor.
- Listas e detalhes trazem contagens, sem dados de clientes. Na auditoria de uma empresa, o conteúdo dos registros dela não aparece.
- Para ver o painel de uma empresa é preciso abrir uma consulta de suporte, com motivo e prazo. Ela é só de leitura, e cada consulta fica na auditoria da empresa.
- Mensagens com falha não têm repetição em massa, para não enviar em dobro.

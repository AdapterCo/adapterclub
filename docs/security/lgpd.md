# Dados pessoais: papéis, mapa e pedidos

> Rascunho técnico para apoiar a revisão jurídica. Não é parecer e não substitui os textos definitivos.

## Papéis propostos

- **Estabelecimento:** controlador dos dados dos seus clientes. Define o programa, as ofertas e responde aos pedidos.
- **Adapter Club:** operador desses dados, seguindo as instruções do estabelecimento. É controlador das contas da equipe, da assinatura e dos registros de segurança.
- **Conta do cliente:** o telefone confirmado dá acesso a cartões de várias empresas. A revisão precisa definir o papel do Adapter Club nesse dado.

## Mapa

| Dado | Para quê | Quem vê | Prazo |
|---|---|---|---|
| Nome e celular do cliente | Identificar e dar acesso ao cartão | Equipe; celular mascarado para quem só atende | Até a exclusão |
| E-mail e nascimento, opcionais | Contato e aniversário | Quem gerencia clientes | Até a exclusão |
| Visitas, compras, saldos e resgates | Manter o programa | Equipe | Preservados sem identificação após a exclusão |
| Autorização de ofertas | Provar o aceite e a saída | Quem gerencia clientes | Preservada sem identificação |
| Mensagens | Entregar e comprovar o envio | Quem gerencia campanhas | Texto apagado na exclusão |
| Notas e etiquetas | Atendimento | Equipe | Até a exclusão |
| Nome, e-mail e senha da equipe | Acesso ao painel | Responsáveis pela equipe; a senha, ninguém | A definir |
| Auditoria | Segurança e contestação | Responsáveis | A definir |

Os prazos automáticos estão em [segurança](README.md).

## Quem mais recebe, só se ligado

Meta (WhatsApp), Google e Apple (carteiras), sistemas conectados pela empresa, provedor de código e de e-mail, hospedagem e cobrança. Cada um precisa constar no aviso de privacidade e ter contrato. Confira transferência internacional.

## Pedidos do titular

1. O cliente pede cópia, correção ou exclusão no próprio cartão.
2. A empresa vê o pedido em Pendências, confirma quem pediu e responde. O prazo legal deve ser confirmado pela revisão.
3. A exclusão remove a identificação e mantém os valores. Cópias de segurança guardam o dado até vencerem; se uma for restaurada, repita as exclusões feitas depois dela.

## Incidente com dados

1. Contenha: revogue sessões e chaves, desligue a integração afetada.
2. Preserve: auditoria e logs do período. Não apague nada.
3. Avalie quais empresas, dados e pessoas foram afetados.
4. Leve ao responsável jurídico no mesmo dia. Ele decide sobre avisar a ANPD, as empresas e os titulares.
5. Registre causa, correção e prevenção.

## Termos de campanha

Cada programa mostra as regras publicadas: validade, limites, carência e unidades. Os termos definitivos precisam dizer que cashback é crédito promocional sem valor em dinheiro, como funciona o estorno e o que acontece se o programa acabar.

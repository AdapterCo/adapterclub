# ADR 0013: conta do proprietário, cancelamento de visita e rotinas isoladas

Situação: aceita em 01/01/2027, a pedido do proprietário, depois da auditoria.

## Decisão

- **E-mail confirmado para publicar.** Quem cria a conta recebe um link de 24 horas. A empresa pode ser montada antes, mas só vai ao ar quando um proprietário ativo confirmar o e-mail. Contas que já existiam contam como confirmadas.
- **Troca de senha estando logado**, com a senha atual. Encerra as outras sessões e cancela links de recuperação abertos.
- **Duas etapas para proprietários.** Em staging e produção, sempre. Em desenvolvimento e teste, só com `OWNER_MFA=required`. Sem ela, as rotas da empresa respondem `OWNER_MFA`, e o painel leva à tela de segurança. Gerentes e atendentes seguem opcionais.
- **Cancelar visita** registrada por engano, com motivo. Exige `loyalty.adjust` e acesso à unidade.
- **Rotinas por item.** Validade, indicações e assinaturas tratam cada item em sua transação. Um erro não segura os outros.

## Como funciona

- **Confirmação por botão:** programas que abrem links de e-mail sozinhos não confirmam nada. O link vale uma vez, fica só em hash, e recuperar a senha por e-mail também confirma o endereço.
- **E-mail digitado errado:** dá para corrigir com a senha, só enquanto não foi confirmado. Os links do endereço antigo param de valer.
- **Visita cancelada:** os carimbos voltam por lançamento compensatório, a indicação qualificada por ela é revertida e ela sai de relatórios, segmentos e perfil. O registro, o motivo e quem cancelou ficam. Sai o evento `visit.cancelled`.
- **Cartão já completo:** o carimbo e a recompensa são mantidos, como no estorno.
- **Visita de compra:** não é cancelada sozinha. Use o estorno.
- **Falha em rotina:** a passada percorre todas as páginas e só no fim acusa erro, com quantidade, tipo e código. O item volta na passada seguinte, e o alerta `ClubRotinaFalhando` avisa se persistir.

## Limites aceitos

- Cancelar uma visita não desfaz mensagens já enviadas nem benefícios de automações.
- Colaboradores cadastrados pela empresa não precisam confirmar o e-mail.
- Quem perde o celular e os códigos de recuperação depende de `staff:mfa-reset`, no servidor.
- "Meus cartões" ainda lê cada clube no escopo dele, três por vez, para manter o isolamento entre empresas.

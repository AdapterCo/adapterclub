# ADR 0012: equipe sem convite e e-mail só para recuperar a senha

Situação: aceita em 27/12/2026, a pedido do proprietário. Substitui o convite de colaboradores citado na especificação.

Desde a [ADR 0013](0013-conta-e-cancelamento-de-visita.md), o e-mail também confirma o endereço de quem cria a empresa, e a senha pode ser trocada estando logado.

## Decisão

- Quem gerencia a equipe cadastra a pessoa com nome, e-mail e senha inicial. Ela já pode entrar. Não há convite.
- O e-mail só é usado para recuperar a senha, por SMTP (`EMAIL_PROVIDER=smtp`). O primeiro serviço é o Amazon SES, que o proprietário já usa.

## Como funciona

- **E-mail que já tem conta:** o cadastro não confirma e-mails, então alguém poderia criar antes uma conta com o endereço de um futuro colaborador e ganhar acesso à empresa. Por isso, uma conta existente só entra na equipe com a senha atual dela, que não muda. As tentativas dividem o limite do login.
- **Convites antigos não aceitos:** cadastrar de novo com o mesmo e-mail conclui o acesso. Os links antigos não funcionam mais.
- **Recuperação:** a resposta sai antes do envio. Nem o tempo nem uma falha do e-mail revelam se a conta existe.
- **Conexão:** na porta 587, o Club só envia a senha e a mensagem depois de cifrar. Sem cifra, não envia.
- **Falhas:** ao subir, a API testa o acesso ao servidor de e-mail e registra o resultado. O log leva só códigos, nunca endereço, link ou senha.

## Limites aceitos

- Quem cadastra conhece a senha inicial. A pessoa pode trocá-la em **Esqueci a senha**.
- Um e-mail digitado errado só é percebido quando a pessoa tenta recuperar a senha.
- Se o envio falhar, a pessoa não é avisada e precisa pedir de novo. Não há nova tentativa automática.
- O proprietário não redefine a senha de outra pessoa: a conta pode pertencer a mais de uma empresa.

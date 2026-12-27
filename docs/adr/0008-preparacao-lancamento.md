# 0008: Preparação do lançamento

Situação: aceita em 27/12/2026. Complementa a ADR [0001](0001-fundacao-tecnica.md).

## Segundo fator

- Usa aplicativo autenticador (TOTP), sem SMS e sem serviço externo. O segredo é cifrado com `CREDENTIALS_KEY`; os oito códigos de recuperação ficam só como HMAC.
- A senha e o código vão juntos na mesma requisição. Não existe sessão pela metade.
- Cada código vale uma vez, inclusive em requisições paralelas.
- É opcional para a equipe e obrigatório para a administração em staging e produção.
- Ligar encerra as outras sessões, que tinham só a senha. Aceitar convite com conta existente também pede o código.
- Quem perde o aparelho e os códigos depende de um comando no servidor, para não criar um atalho pela tela.

## Monitoramento

- Métricas em texto do Prometheus, sem biblioteca nova e sem empresa nos rótulos. A rota só existe com `METRICS_TOKEN`.
- Os contadores de requisição são por processo. Com várias instâncias, colete cada uma.
- O worker grava a última execução de cada rotina. O container fica doente se nenhuma rotina terminar em 2 minutos.

## Cópia e restauração

- `pg_dump` diário, cifrado com GPG e reaberto antes de valer. A perda máxima é de um dia; arquivamento contínuo fica para quando o piloto justificar.
- Um mesmo arquivo SQL confere isolamento, proteções e saldos em qualquer banco restaurado, no VPS, no CI e nos testes.
- A restauração é ensaiada em container sem rede. O banco em uso nunca é alvo.

## Staging

- Sem provedor real, os códigos simulados aparecem só para a administração. A rota aberta de desenvolvimento não existe fora do ambiente local.

## Navegador

- A CSP restringe para onde a página envia dados. Os scripts em linha do Next continuam liberados: usar nonce tornaria todas as páginas dinâmicas.

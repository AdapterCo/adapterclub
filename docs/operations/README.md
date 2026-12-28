# Operação

> As imagens e o Compose local passaram no CI em 27/12/2026. O `docker-compose.prod.yml` com Traefik tem ensaio próprio no CI, mas ainda **não rodou na VPS**.

Deploy, DNS, certificados e qualquer mudança no VPS dependem de autorização do proprietário.

## O que impede produção hoje

A API recusa iniciar com `APP_ENV=production` enquanto `OTP_PROVIDER` ou `EMAIL_PROVIDER` for o simulador. Para o e-mail, use [SMTP](../integrations/README.md#e-mail-por-smtp); para o cliente, use `OTP_PROVIDER=off`, em que a [loja confirma](../adr/0010-confirmacao-na-loja.md). Veja [integrações](../integrations/README.md). O simulador de WhatsApp também é recusado; use `WHATSAPP_PROVIDER=off` até homologar. O mesmo vale para `APPLE_WALLET_PROVIDER`, `GOOGLE_WALLET_PROVIDER` e `BILLING_PROVIDER`.

`CREDENTIALS_KEY` agora é obrigatória em staging e produção: ela cifra os segredos de webhook. Trocá-la obriga a gerar novos segredos.

## Administrador da plataforma

A pessoa se cadastra no painel e quem tem acesso ao servidor libera, com `DATABASE_URL` definida:

```bash
pnpm platform:admin pessoa@empresa.com
pnpm platform:admin pessoa@empresa.com --remover
```

Na VPS: `docker compose run --rm adapter-club-migrate node --run platform:admin -- pessoa@empresa.com`. Depois, a área fica em `/plataforma`.

Quem perder o aparelho e os códigos de recuperação precisa deste comando, depois de confirmar a identidade por outro meio:

```bash
pnpm staff:mfa-reset pessoa@empresa.com
```

## Compose

- Local: `docker compose up -d postgres redis` sobe só as dependências, em `127.0.0.1`. `docker compose --profile app up -d --build` sobe tudo.
- VPS: `docker-compose.prod.yml`, atrás do Traefik. Não publica portas e entra na rede do Traefik, que o Compose nunca cria nem remove. O `.env` criado por `preparar.sh` já aponta para ele.

## Deploy na VPS com Traefik

Endereço único: `https://club.adapterco.com.br`. As decisões estão na [ADR 0009](../adr/0009-traefik-dominio-unico.md). O Traefik do Easypanel não é reiniciado nem reconfigurado em nenhum passo, e **nada é construído na VPS**, que não tem swap.

O CI publica as imagens em `ghcr.io/adapterco` só quando todas as verificações passam. A tag são os 12 primeiros caracteres do commit. Espere o CI ficar verde antes de começar. Se os pacotes nascerem privados, torne-os públicos nas configurações de cada um, ou rode `docker login ghcr.io` na VPS com um token que só leia pacotes.

**1. Confira a memória e anote o que está no ar.** Continue só com pelo menos 1,8 GB em `available`:

```bash
free -h
docker ps --format '{{.Names}} {{.State}}' | sort > ~/antes-do-club.txt
```

**2. Baixe o projeto e crie o `.env`,** com segredos novos:

```bash
git clone https://github.com/AdapterCo/adapterclub.git && cd adapterclub
bash infra/vps/preparar.sh
```

**3. Baixe as imagens e suba:**

```bash
docker compose --profile migrate pull
docker compose run --rm adapter-club-migrate
docker compose up -d --wait
```

**4. Confira** se nada mudou nos vizinhos e se o Club responde. O primeiro comando não deve mostrar diferença fora das linhas `adapter-club`:

```bash
docker ps --format '{{.Names}} {{.State}}' | sort | diff ~/antes-do-club.txt -
curl -s https://club.adapterco.com.br/v1/health/ready
```

**5. Libere a administração:** cadastre-se no painel e rode o comando de [administrador](#administrador-da-plataforma).

**Certificado:** o erro 526 do Cloudflare quer dizer que a VPS ainda não entregou um certificado válido para o nome. O Club pede o dele ao mesmo `letsencrypt` das outras aplicações. Se o erro continuar depois de alguns minutos, veja o motivo no log do Traefik antes de mudar qualquer coisa.

**Atualizar:** faça uma cópia de segurança, anote o `CLUB_TAG` atual, espere o CI e rode:

```bash
git pull
sed -i "s/^CLUB_TAG=.*/CLUB_TAG=$(git rev-parse HEAD | cut -c1-12)/" .env
docker compose --profile migrate pull
docker compose run --rm adapter-club-migrate
docker compose up -d --wait
```

**Reverter:** volte o `CLUB_TAG` anterior no `.env` e rode `docker compose up -d --wait`. Migrations devem ser compatíveis com a versão anterior; mudança irreversível precisa de aprovação.

**Tirar do ar:** `docker compose stop`, nesta pasta. Só os containers do Club param.

**Outro ambiente na mesma VPS:** exige outra pasta, `CLUB_NAME` e `CLUB_DOMAIN` próprios, imagens construídas para esse domínio e memória livre.

**Nunca:** `docker system prune`, `docker compose down -v` ou alterar recursos de outros projetos.

## Backup e restauração

Os scripts de cópia e de restauração passaram no CI em 27/12/2026, mas ainda não rodaram no VPS.

```bash
export BACKUP_DIR=/srv/backup/adapter-club BACKUP_PASSPHRASE_FILE=/etc/adapter-club/backup.key
infra/backup/backup.sh
infra/backup/restore-drill.sh /srv/backup/adapter-club/<data>
```

Agende a cópia uma vez por dia, na pasta do projeto, com aviso em caso de falha. Copie o resultado para fora do VPS e guarde a senha em outro lugar: sem ela, a cópia não abre. Política proposta:

- Banco e volume `club_files` juntos, com 7 cópias diárias, 4 semanais e 6 mensais. O prazo precisa combinar com o de exclusão de dados.
- Ensaio mensal e antes de cada migration.
- Segredos do `.env` não entram na cópia. Guarde `CREDENTIALS_KEY` e `SESSION_SECRET` em cofre: sem elas, segundo fator, tokens e webhooks precisam ser refeitos.

**Desastre:** suba um PostgreSQL novo e vazio, crie `club_app`, restaure com `pg_restore`, rode `verify.sql`, depois as migrations, e só então API e worker. O worker retoma vencimentos, filas e exportações sozinho. Repita as exclusões de dados feitas depois da cópia e avise as empresas do período perdido.

O papel `club_app` é criado pela migration. Em servidor novo, crie-o antes do `pg_restore` ou rode `pnpm db:migrate` em seguida.

## Monitoramento

| Sinal | Onde |
|---|---|
| Processo vivo | `GET /v1/health/live` |
| Banco e Redis | `GET /v1/health/ready` |
| Outbox, filas e falhas | `GET /v1/platform/operations`, só para administrador da plataforma |
| Métricas | `GET /v1/health/metrics`, com `Authorization: Bearer` e `METRICS_TOKEN` |
| Alertas sugeridos | [`infra/monitoring/alerts.yml`](../../infra/monitoring/alerts.yml) |
| Rotinas do worker | `/plataforma/operacao`, e a saúde do container |
| Erros | logs JSON com `requestId`, sem dados pessoais |

As métricas ficam no endereço público, protegidas só pelo token. Sem `METRICS_TOKEN`, a rota não existe.

## Incidentes

1. Veja os alertas, `/v1/health/ready` e `/plataforma/operacao`.
2. Se começou após um deploy, volte a versão antes de investigar.
3. API sem banco: não reinicie em sequência. Confira espaço em disco e conexões do PostgreSQL.
4. Saldo contestado: compare o extrato do cliente com a auditoria. Corrija por ajuste com motivo, nunca direto no banco.
5. Suspeita de vazamento: siga [dados pessoais](../security/lgpd.md).

## Problemas comuns

- **Redis fora do ar:** visitas e resgates continuam. Eventos se acumulam na outbox e saem quando o worker volta.
- **Outbox com `failed`:** o evento falhou 10 vezes. Corrija a causa e use Repetir falhas em `/plataforma/operacao`.
- **Campanha não avança:** confira se o worker está no ar, se a conta de WhatsApp está conectada, o horário de silêncio e o limite por minuto. O motivo de cada cliente aparece em Ver clientes.
- **Conta de WhatsApp com problema:** a fila da empresa para, sem perder mensagens. Reconecte pelo painel; ofertas vencidas não são enviadas.
- **Parada de emergência dos envios:** pause a campanha ou use Desligar envios. Para todas as empresas, defina `WHATSAPP_PROVIDER=off` e reinicie API e worker.
- **Cartão da carteira desatualizado:** o painel, em Configurações, mostra pendentes e falhas. O worker tenta de novo com espera de até 6 horas e confere todos de hora em hora.
- **Carteira "Com problema":** a credencial não carregou. O log de inicialização traz o motivo (`files`, `expired`, `identity`, `key`, `chain` ou `account`). Corrija o arquivo e reinicie API e worker.
- **Desligar uma carteira:** use `off`. O botão some, mas os cartões já instalados ficam parados no último estado; para invalidá-los, pause o programa antes e espere a atualização.
- **Venda do PDV não creditou:** veja Integrações, parte Eventos recebidos. O motivo aparece ali, com escolha do cliente, nova tentativa ou descarte.
- **Webhook com falha:** o painel mostra a resposta do destino. Após 8 tentativas, use Enviar de novo.
- **Empresa virou só consulta:** confira em `/plataforma` se a causa é a assinatura ou a administração. Reativar não substitui a regularização da assinatura.
- **Worker parado por mais de 3 dias:** automações mais antigas que isso não são recuperadas.
- **Cliente trocou de celular ou perdeu o cartão:** ele abre o link da loja, digita o mesmo número e mostra o código. O atendente lê em Atendimento e libera, depois de conferir quem é.
- **Cliente não consegue usar o benefício:** falta a confirmação da loja. Leia o código do cartão em Atendimento e toque em Confirmar cliente.

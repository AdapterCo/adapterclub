# Operação

> As imagens e o Compose local passaram no CI em 27/12/2026. O `docker-compose.prod.yml` e o Nginx **nunca foram executados**. Valide em staging antes de produção.

Deploy, DNS, certificados e qualquer mudança no VPS dependem de autorização do proprietário.

## O que impede produção hoje

A API recusa iniciar com `APP_ENV=production` enquanto `OTP_PROVIDER` e `EMAIL_PROVIDER` forem o simulador, e ainda não há provedor real. Veja [integrações](../integrations/README.md). O simulador de WhatsApp também é recusado; use `WHATSAPP_PROVIDER=off` até homologar. O mesmo vale para `APPLE_WALLET_PROVIDER`, `GOOGLE_WALLET_PROVIDER` e `BILLING_PROVIDER`.

`CREDENTIALS_KEY` agora é obrigatória em staging e produção: ela cifra os segredos de webhook. Trocá-la obriga a gerar novos segredos.

## Administrador da plataforma

A pessoa se cadastra no painel e quem tem acesso ao servidor libera, com `DATABASE_URL` definida:

```bash
pnpm platform:admin pessoa@empresa.com
pnpm platform:admin pessoa@empresa.com --remover
```

Em produção, a imagem `migrate` tem o comando: `docker compose -f docker-compose.prod.yml run --rm migrate node --run platform:admin -- pessoa@empresa.com`. Depois, a área fica em `/plataforma`.

Quem perder o aparelho e os códigos de recuperação precisa deste comando, depois de confirmar a identidade por outro meio:

```bash
pnpm staff:mfa-reset pessoa@empresa.com
```

## Compose

- Local: `docker compose up -d postgres redis` sobe só as dependências, em `127.0.0.1`. `docker compose --profile app up -d --build` sobe tudo.
- Produção: `docker-compose.prod.yml` usa imagens com tag imutável, não publica portas e entra na rede `proxy_network` já existente, que o Compose nunca cria nem remove.

## Teste rápido no VPS, sem domínio

Usa o Compose local, com simuladores e dados fictícios. Tudo fica em `127.0.0.1` e o acesso é por túnel SSH. Não toca no gateway nem em `proxy_network`. Não coloque dados reais aqui: as senhas são de desenvolvimento.

As portas 3000, 3001, 4000, 6379 e 54329 precisam estar livres. A construção consome bastante memória e processador, então faça fora do horário de pico.

```bash
ss -ltn | grep -E ':(3000|3001|4000|6379|54329) '   # precisa sair vazio
git clone https://github.com/AdapterCo/adapterclub.git && cd adapterclub
docker compose --profile app up -d --build
docker compose --profile app ps
docker compose --profile app run --rm migrate node --run db:seed
```

No computador: `ssh -L 3000:localhost:3000 -L 3001:localhost:3001 -L 4000:localhost:4000 usuario@servidor`, e abra http://localhost:3000. Para parar, `docker compose --profile app stop`.

## Deploy no VPS

1. Faça backup do banco e anote a tag atual.
2. Registre a saúde dos serviços vizinhos: Vitdoor, PixelVec, Seller e Adapter One.
3. Confira redes, aliases e portas reais. `adapter-club-*` precisa ser único.
4. Envie as imagens com a nova tag e defina `CLUB_TAG`.
5. Rode as migrations: `docker compose -f docker-compose.prod.yml run --rm migrate`.
6. Suba e espere `healthy`: `docker compose -f docker-compose.prod.yml up -d`.
7. Na primeira vez, copie `infra/nginx/adapter-club.conf` como arquivo novo, ajustando os certificados.
8. Rode `nginx -t`. Só se passar, faça reload gracioso.
9. Repita a verificação dos vizinhos.

**Reverter:** volte `CLUB_TAG` à versão anterior e suba de novo. Se o problema for o Nginx, remova só o arquivo do Club, rode `nginx -t` e recarregue. Migrations devem ser compatíveis com a versão anterior; mudança irreversível precisa de aprovação.

**Certificado:** o curinga `*.adapterco.com.br` não cobre `api.club.adapterco.com.br`.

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
- Segredos do `.env.production` não entram na cópia. Guarde `CREDENTIALS_KEY` e `SESSION_SECRET` em cofre: sem elas, segundo fator, tokens e webhooks precisam ser refeitos.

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

Bloqueie `/v1/health/metrics` no Nginx se o coletor estiver na mesma rede.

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
- **Cliente não recebe código:** confira o provedor de OTP e o limite de 5 pedidos por telefone a cada 15 minutos.

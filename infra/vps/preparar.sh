#!/usr/bin/env bash
# Cria o .env do Adapter Club nesta pasta, com segredos novos. Nunca substitui um .env que já existe.
# Os valores do Traefik são os que as outras aplicações desta VPS já usam.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."

network=traefik9
[ ! -e .env ] || { echo "Já existe um .env aqui. Nada foi alterado." >&2; exit 1; }
docker network inspect "$network" >/dev/null 2>&1 || { echo "A rede $network não existe. Confira com: docker network ls" >&2; exit 1; }
secret() { openssl rand -hex 32; }

cat > .env <<ENV
# Segredos do Adapter Club. Nunca coloque no Git. Guarde uma cópia em cofre: sem SESSION_SECRET e
# CREDENTIALS_KEY, segundo fator, tokens e webhooks precisam ser refeitos.
COMPOSE_FILE=docker-compose.prod.yml
CLUB_NAME=adapter-club
CLUB_TAG=$(git rev-parse HEAD | cut -c1-12)
CLUB_DOMAIN=club.adapterco.com.br
TRAEFIK_NETWORK=$network
TRAEFIK_ENTRYPOINT=https
TRAEFIK_ENTRYPOINT_HTTP=http
TRAEFIK_CERTRESOLVER=letsencrypt
CLUB_DB_OWNER_PASSWORD=$(secret)
CLUB_DB_RUNTIME_PASSWORD=$(secret)
SESSION_SECRET=$(secret)
CREDENTIALS_KEY=$(secret)
METRICS_TOKEN=
# staging aceita o simulador de e-mail. production só inicia com provedor real.
APP_ENV=staging
# off: a equipe confirma o cliente na loja, sem código por mensagem.
OTP_PROVIDER=off
EMAIL_PROVIDER=dev
# Para enviar a recuperação de senha de verdade, use EMAIL_PROVIDER=smtp e preencha:
SMTP_HOST=
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=
SMTP_PASSWORD=
EMAIL_FROM=
ENV
docker compose config --quiet
echo "Criado: $PWD/.env"

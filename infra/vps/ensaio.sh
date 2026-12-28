#!/usr/bin/env bash
# Ensaio do deploy com a montagem da VPS (Swarm, rede traefik9 e Traefik 3.6.7) e um vizinho de nomes comuns.
# Constrói as imagens que depois são publicadas. Roda no CI, nunca na VPS.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "Este ensaio é só para o CI." >&2; exit 1; }
cd "$(dirname "$0")/../.."
domain=club.adapterco.com.br
fail() {
  echo "::error title=Ensaio do deploy::$1"
  docker compose ps -a || true
  docker compose logs --tail 60 || true
  docker logs --tail 40 ensaio-traefik || true
  exit 1
}
# Portas próprias: a 443 da máquina do CI às vezes já está ocupada. Endereço, certificado e rotas seguem os reais.
site() { curl -sk --max-time 20 --connect-to "$domain:443:127.0.0.1:18443" "$@"; }
neighbor() { docker run --rm --network traefik9 curlimages/curl -s --max-time 5 http://api/ | grep -q 'Name: vizinho'; }

trap 'echo "::error title=Ensaio do deploy::parou na linha $LINENO: $BASH_COMMAND"' ERR
# Baixar imagens e entrar em uma rede recém-criada pode falhar uma vez sem ter defeito.
retry() {
  local n
  for n in 1 2 3 4; do
    "$@" 2> "$RUNNER_TEMP/ensaio.err" && return 0
    echo "::warning title=Ensaio, tentativa $n::$1 $2: $(tail -n 3 "$RUNNER_TEMP/ensaio.err" | tr '\n' ' ')"
    sleep $((n * 5))
  done
  return 1
}
start() { docker rm --force "$1" >/dev/null 2>&1 || true; docker run -d --name "$@"; }

docker swarm init --advertise-addr 127.0.0.1 >/dev/null
docker network create --driver overlay --attachable traefik9
for image in traefik:3.6.7 traefik/whoami curlimages/curl postgres:17-alpine redis:8-alpine; do retry docker pull --quiet "$image"; done
# O emissor de certificados é falso: o ensaio não pede nada ao Let's Encrypt.
retry start ensaio-traefik --network traefik9 -p 18080:80 -p 18443:443 -v /var/run/docker.sock:/var/run/docker.sock:ro \
  traefik:3.6.7 --providers.docker=true --entrypoints.http.address=:80 --entrypoints.https.address=:443 \
  --certificatesresolvers.letsencrypt.acme.httpchallenge.entrypoint=http --certificatesresolvers.letsencrypt.acme.storage=/acme.json \
  --certificatesresolvers.letsencrypt.acme.email=ensaio@exemplo.test --certificatesresolvers.letsencrypt.acme.caserver=https://127.0.0.1:9/nenhum
# O vizinho usa os nomes que o Adapter Club não pode tomar.
retry start vizinho --network traefik9 --network-alias api --network-alias admin --network-alias card \
  --network-alias redis --network-alias postgres traefik/whoami --name vizinho
for _ in $(seq 10); do neighbor && break; sleep 2; done
neighbor || fail "o vizinho não subiu"

bash infra/vps/preparar.sh
docker compose -f docker-compose.prod.yml -f docker-compose.build.yml --profile migrate build
docker compose run --rm adapter-club-migrate || fail "as migrations falharam"
docker compose up -d --wait --wait-timeout 180 || fail "algum serviço não ficou saudável"
sleep 5

expect() { # caminho, código, trecho
  local body code
  body="$(site -w '\n%{http_code}' "https://$domain$1")" || fail "$1 não respondeu"
  code="${body##*$'\n'}"
  [ "$code" = "$2" ] || fail "$1 respondeu $code, esperado $2"
  case "$body" in *"$3"*) ;; *) fail "$1 não tem o conteúdo esperado: $3" ;; esac
}
expect /v1/health/ready 200 ''
expect /entrar 200 'Adapter Club'
expect /cartoes 200 '/cartao-assets/_next/'
expect /c/NAOEXISTE123 200 'Este clube não está disponível'
expect /manifest.webmanifest 200 '/cartoes'
expect '/v1/dev/messages?to=x' 404 ''
# Os arquivos de cada tela vêm do app certo.
for page in /entrar /cartoes; do
  files="$(site "https://$domain$page" | grep -oE '(/cartao-assets)?/_next/static/[^"\\ ]+\.(js|css)' | sort -u)"
  [ -n "$files" ] || fail "$page não cita nenhum arquivo"
  for file in $files; do expect "$file" 200 ''; done
done

redirect="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 10 --connect-to "$domain:80:127.0.0.1:18080" "http://$domain/c/ABC?ref=1")"
case "$redirect" in "301 https://$domain/c/ABC?ref=1" | "308 https://$domain/c/ABC?ref=1") ;; *) fail "http não redirecionou: $redirect" ;; esac

# Uso em paralelo, para conferir os limites de memória.
for _ in $(seq 8); do
  (for _ in $(seq 60); do for page in /entrar /cartoes /c/NAOEXISTE123 /v1/health/ready; do site -o /dev/null "https://$domain$page" || true; done; done) &
done
wait
docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}'
for name in postgres redis api worker admin card; do
  state="$(docker inspect --format '{{.State.OOMKilled}} {{.RestartCount}} {{.State.Health.Status}}' "adapter-club-$name")"
  [ "$state" = 'false 0 healthy' ] || fail "adapter-club-$name caiu ou ficou sem memória: $state"
  [ -z "$(docker port "adapter-club-$name")" ] || fail "adapter-club-$name publicou uma porta"
done
for _ in $(seq 10); do neighbor || fail "o Adapter Club interceptou o tráfego do vizinho"; done

openssl rand -hex 32 > "$RUNNER_TEMP/prod.key"
export BACKUP_DIR="$RUNNER_TEMP/prod" BACKUP_PASSPHRASE_FILE="$RUNNER_TEMP/prod.key"
bash infra/backup/backup.sh
bash infra/backup/restore-drill.sh "$(ls -d "$BACKUP_DIR"/2*)"

docker compose down
docker network inspect traefik9 >/dev/null || fail "a rede compartilhada foi removida"
neighbor || fail "o vizinho caiu junto"
echo "Ensaio concluído."

#!/usr/bin/env bash
# Ensaio de restauração em um PostgreSQL descartável, sem rede e sem porta. Nunca toca no banco em uso.
# Uso: BACKUP_PASSPHRASE_FILE=/etc/adapter-club/backup.key infra/backup/restore-drill.sh /srv/backup/adapter-club/<data>
set -euo pipefail
umask 077

source_dir="${1:?informe a pasta da cópia}"
: "${BACKUP_PASSPHRASE_FILE:?defina BACKUP_PASSPHRASE_FILE}"
here="$(cd "$(dirname "$0")" && pwd)"
name="adapter-club-restauracao-$$"
started=$SECONDS
decrypt() { gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$1"; }

(cd "$source_dir" && sha256sum --check --quiet SHA256SUMS)
trap 'docker rm --force --volumes "$name" >/dev/null 2>&1 || true' EXIT
docker run --detach --name "$name" --network none --env POSTGRES_USER=club_owner --env POSTGRES_DB=adapter_club --env POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine >/dev/null
# O primeiro início do container reinicia o servidor: só vale quando responde por TCP.
for _ in $(seq 60); do docker exec "$name" pg_isready --quiet --host 127.0.0.1 --username club_owner --dbname adapter_club && break; sleep 1; done

docker exec "$name" psql --quiet --username club_owner --dbname adapter_club --set ON_ERROR_STOP=1 --command 'CREATE ROLE club_app NOLOGIN NOBYPASSRLS'
decrypt "$source_dir/banco.dump.gpg" | docker exec -i "$name" pg_restore --username club_owner --dbname adapter_club --exit-on-error
docker exec -i "$name" psql --username club_owner --dbname adapter_club --set ON_ERROR_STOP=1 < "$here/verify.sql"
files="$(decrypt "$source_dir/arquivos.tar.gpg" | tar -tf - | grep -vc '/$' || true)"
echo "Restauração conferida em $((SECONDS - started)) s, com $files arquivos."

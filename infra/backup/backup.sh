#!/usr/bin/env bash
# Cópia do banco e dos arquivos do Adapter Club, cifrada e conferida. Não toca em outros projetos.
# Uso: BACKUP_DIR=/srv/backup/adapter-club BACKUP_PASSPHRASE_FILE=/etc/adapter-club/backup.key infra/backup/backup.sh
set -euo pipefail
umask 077

: "${BACKUP_DIR:?defina BACKUP_DIR}" "${BACKUP_PASSPHRASE_FILE:?defina BACKUP_PASSPHRASE_FILE}"
COMPOSE_FILE="${CLUB_COMPOSE_FILE:-docker-compose.prod.yml}"
SERVICE_PREFIX="${CLUB_SERVICE_PREFIX-adapter-club-}"
KEEP_DAILY="${KEEP_DAILY:-7}" KEEP_WEEKLY="${KEEP_WEEKLY:-4}" KEEP_MONTHLY="${KEEP_MONTHLY:-6}"
[ -s "$BACKUP_PASSPHRASE_FILE" ] || { echo "Arquivo de senha vazio ou ausente." >&2; exit 1; }

compose() { docker compose -f "$COMPOSE_FILE" "$@"; }
encrypt() { gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --symmetric --cipher-algo AES256 --output "$1"; }
decrypt() { gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$1"; }

mkdir -p "$BACKUP_DIR"
stamp="$(date -u +%Y-%m-%dT%H%M%SZ)"
work="$BACKUP_DIR/.incompleto-$stamp"
mkdir "$work"
trap 'rm -rf "$work"' EXIT

compose exec -T "${SERVICE_PREFIX}postgres" pg_dump --username club_owner --dbname adapter_club --format=custom | encrypt "$work/banco.dump.gpg"
compose exec -T "${SERVICE_PREFIX}api" tar -C /data/files -cf - . | encrypt "$work/arquivos.tar.gpg"

# Um arquivo que não abre não conta como cópia.
decrypt "$work/banco.dump.gpg" | compose exec -T "${SERVICE_PREFIX}postgres" pg_restore --list >/dev/null
decrypt "$work/arquivos.tar.gpg" | tar -tf - >/dev/null
(cd "$work" && sha256sum banco.dump.gpg arquivos.tar.gpg > SHA256SUMS)
mv "$work" "$BACKUP_DIR/$stamp"

# Retenção: a cópia mais nova de cada dia, semana e mês. Só pastas com o nome criado por este script.
keep=" $stamp "
for rule in "%F:$KEEP_DAILY" "%G-%V:$KEEP_WEEKLY" "%Y-%m:$KEEP_MONTHLY"; do
  format="${rule%:*}" limit="${rule##*:}" seen=" " count=0
  while read -r name; do
    period="$(date -u -d "${name%%T*}" "+$format")"
    case "$seen" in *" $period "*) continue ;; esac
    [ "$count" -lt "$limit" ] || break
    seen="$seen$period " count=$((count + 1)) keep="$keep$name "
  done < <(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??T??????Z' -printf '%f\n' | sort -r)
done
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??T??????Z' -printf '%f\n' | while read -r name; do
  case "$keep" in *" $name "*) ;; *) rm -rf "${BACKUP_DIR:?}/$name" ;; esac
done
echo "Cópia concluída: $BACKUP_DIR/$stamp"

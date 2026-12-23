#!/usr/bin/env bash
# Backs up the database and proves the backup can be restored.
#   bash scripts/backup.sh [folder]     (default folder: backups/, which is never committed)
# It writes one file with pg_dump, restores that file into a throwaway database, checks the restored copy holds
# at least the patients, accounts and audit entries the live database had when the backup started, then drops the copy.
# Needs DATABASE_URL (environment or .env) and the PostgreSQL command-line tools.
# With BACKUP_PASSPHRASE set (environment or .env) the file is encrypted with GnuPG (AES-256, tamper-evident), the
# unencrypted dump is deleted, and it is the ENCRYPTED file that is decrypted and restored for the check.
# BACKUP_KEEP_DAYS=30 deletes this script's backups older than that many days after a successful run.
# Without a passphrase the file is not encrypted: keep the folder on an encrypted disk. Copy backups off the machine either way.
set -euo pipefail
cd "$(dirname "$0")/.."
URL=${DATABASE_URL:-$(grep '^DATABASE_URL=' .env | cut -d= -f2- | tr -d '"')}
URL=${URL%%\?*}
PASS=${BACKUP_PASSPHRASE:-$(grep '^BACKUP_PASSPHRASE=' .env 2>/dev/null | cut -d= -f2- | tr -d '"' || true)}
if [ -n "$PASS" ] && [ ${#PASS} -lt 20 ]; then echo "BACKUP_PASSPHRASE must be at least 20 characters."; exit 1; fi
OUT=${1:-backups}
mkdir -p "$OUT"
BIN=$(dirname "$(command -v pg_dump || ls "/c/Program Files/PostgreSQL"/*/bin/pg_dump.exe | tail -1)")
NAME="sanativa_restore_$(date +%s)_test"
ADMIN=$(echo "$URL" | sed -E 's#/[^/]+$#/postgres#')
COPY=$(echo "$URL" | sed -E "s#/[^/]+\$#/$NAME#")
FILE="$OUT/sanativa-$(date +%Y%m%d-%H%M%S).dump"
TABLES="Patient User AuditEvent _prisma_migrations"
counts() { for t in $TABLES; do "$BIN/psql" "$1" -Atc "SELECT count(*) FROM \"$t\"" | tr -d "\r"; done; } # Windows tools end lines with a carriage return

BEFORE=($(counts "$URL"))
umask 077 # backups hold every patient record: readable by this account only
# Set before the dump, and files first: an interrupted or failed run must not leave an unencrypted copy behind, even if the database is unreachable
trap '[ -z "$PASS" ] || rm -f "$FILE" "$FILE.check"; "$BIN/psql" "$ADMIN" -q -c "DROP DATABASE IF EXISTS \"$NAME\" WITH (FORCE)" >/dev/null 2>&1 || true' EXIT
"$BIN/pg_dump" --format=custom --no-owner --file="$FILE" "$URL"
RESTORE_FROM="$FILE"
if [ -n "$PASS" ]; then
  # The passphrase travels on a file descriptor, never on the command line where other accounts could read it
  gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 --symmetric --cipher-algo AES256 --output "$FILE.gpg" "$FILE" 3<<<"$PASS"
  rm -f "$FILE"
  gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt --output "$FILE.check" "$FILE.gpg" 3<<<"$PASS"
  RESTORE_FROM="$FILE.check"
fi
"$BIN/psql" "$ADMIN" -q -c "CREATE DATABASE \"$NAME\""
"$BIN/pg_restore" --no-owner --dbname="$COPY" "$RESTORE_FROM"
AFTER=($(counts "$COPY"))
i=0
for t in $TABLES; do
  [ "${AFTER[$i]}" -ge "${BEFORE[$i]}" ] || { echo "Restore check FAILED: $t had ${BEFORE[$i]} rows, the restored copy has ${AFTER[$i]}. Do not rely on $FILE."; exit 1; }
  echo "  $t: ${AFTER[$i]} rows restored"
  i=$((i + 1))
done
if [ -n "$PASS" ]; then
  echo "Encrypted backup written to $FILE.gpg; decrypted and restored cleanly. Keep the passphrase somewhere other than this machine: without it the backup cannot be read."
else
  echo "Backup written to $FILE and restored cleanly. It is NOT encrypted: set BACKUP_PASSPHRASE to encrypt it."
fi
if [ -n "${BACKUP_KEEP_DAYS:-}" ]; then find "$OUT" -maxdepth 1 -name 'sanativa-*.dump*' -mtime +"$BACKUP_KEEP_DAYS" -delete; fi

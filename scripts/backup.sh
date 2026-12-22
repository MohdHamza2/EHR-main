#!/usr/bin/env bash
# Backs up the database and proves the backup can be restored.
#   bash scripts/backup.sh [folder]     (default folder: backups/, which is never committed)
# It writes one file with pg_dump, restores that file into a throwaway database, checks the restored copy holds
# at least the patients, accounts and audit entries the live database had when the backup started, then drops the copy.
# Needs DATABASE_URL (environment or .env) and the PostgreSQL command-line tools.
# shortcut: the file is not encrypted, keep the folder on an encrypted disk and copy it off the machine; upgrade to an encrypted, scheduled backup before real patients.
set -euo pipefail
cd "$(dirname "$0")/.."
URL=${DATABASE_URL:-$(grep '^DATABASE_URL=' .env | cut -d= -f2- | tr -d '"')}
URL=${URL%%\?*}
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
"$BIN/pg_dump" --format=custom --no-owner --file="$FILE" "$URL"
trap '"$BIN/psql" "$ADMIN" -q -c "DROP DATABASE IF EXISTS \"$NAME\" WITH (FORCE)" >/dev/null' EXIT
"$BIN/psql" "$ADMIN" -q -c "CREATE DATABASE \"$NAME\""
"$BIN/pg_restore" --no-owner --dbname="$COPY" "$FILE"
AFTER=($(counts "$COPY"))
i=0
for t in $TABLES; do
  [ "${AFTER[$i]}" -ge "${BEFORE[$i]}" ] || { echo "Restore check FAILED: $t had ${BEFORE[$i]} rows, the restored copy has ${AFTER[$i]}. Do not rely on $FILE."; exit 1; }
  echo "  $t: ${AFTER[$i]} rows restored"
  i=$((i + 1))
done
echo "Backup written to $FILE and restored cleanly."

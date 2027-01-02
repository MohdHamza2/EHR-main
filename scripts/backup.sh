#!/usr/bin/env bash
# Backs up the database and proves the backup can be restored.
#   bash scripts/backup.sh [folder]     (default folder: backups/, which is never committed)
# It writes one file with pg_dump, restores that file into a throwaway database, checks the restored copy holds
# at least the patients, accounts and audit entries the live database had when the backup started, then drops the copy.
# Needs DATABASE_URL (environment or .env) and the PostgreSQL command-line tools.
# With BACKUP_PASSPHRASE set (environment or .env) the file is encrypted with GnuPG (AES-256, tamper-evident), the
# unencrypted dump is deleted, and it is the ENCRYPTED file that is decrypted and restored for the check.
# It also saves the newest audit-log fingerprint beside the backup (an "audit receipt"), for checking the log later.
# BACKUP_KEEP_DAYS=30 deletes this script's backups older than that many days after a successful run.
# Without a passphrase the file is not encrypted: keep the folder on an encrypted disk. Copy backups off the machine either way.
set -euo pipefail
cd "$(dirname "$0")/.."
URL=${DATABASE_URL:-$(grep '^DATABASE_URL=' .env | cut -d= -f2- | tr -d '"')}
URL=${URL%%\?*}
# The password reaches the PostgreSQL tools through the environment, never on a command line that other accounts on
# this machine could read. Node (already needed by the application) splits it out of the address.
if command -v node >/dev/null 2>&1; then
  export PGPASSWORD
  # A malformed address must not be echoed in an error: it holds the password
  PGPASSWORD=$(URL_IN="$URL" node -e 'try { process.stdout.write(decodeURIComponent(new URL(process.env.URL_IN).password)) } catch { process.exit(3) }') || { echo "DATABASE_URL could not be read as an address. Check it (special characters in the password must be percent-encoded)."; exit 1; }
  URL=$(URL_IN="$URL" node -e 'try { const u = new URL(process.env.URL_IN); u.password = ""; process.stdout.write(u.toString()) } catch { process.exit(3) }') || { echo "DATABASE_URL could not be read as an address."; exit 1; }
else
  echo "Node was not found, so the database password stays in the address passed to pg_dump. Run this where only administrators can sign in."
fi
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
# The newest audit fingerprint, kept beside the backup and so outside the database: Administration > Audit log checks the log against it
RECEIPT=$("$BIN/psql" "$URL" -Atc "SELECT seq || ':' || left(hash, 32) FROM \"AuditEvent\" WHERE hash IS NOT NULL ORDER BY seq DESC LIMIT 1" | tr -d "\r")
umask 077 # backups hold every patient record: readable by this account only
# Set before the dump, and files first: an interrupted or failed run must not leave an unencrypted copy behind, even if the database is unreachable
trap '[ -z "$PASS" ] || rm -f "$FILE" "$FILE.check"; "$BIN/psql" "$ADMIN" -q -c "DROP DATABASE IF EXISTS \"$NAME\" WITH (FORCE)" >/dev/null 2>&1 || true' EXIT
# Pieces of scan uploads that are still on their way are left out: they are not part of any record, and are gone within hours
"$BIN/pg_dump" --format=custom --no-owner --exclude-table-data='"ScanUploadPiece"' --file="$FILE" "$URL"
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
if [ -n "$RECEIPT" ]; then echo "$RECEIPT" > "$FILE.audit-receipt.txt"; echo "Audit receipt $RECEIPT saved beside the backup. Paste it into Administration > Audit log to prove that no entry up to this one was removed or rewritten. Receipts are not deleted with old backups."; fi
if [ -n "${BACKUP_KEEP_DAYS:-}" ]; then find "$OUT" -maxdepth 1 -name 'sanativa-*.dump*' ! -name '*.audit-receipt.txt' -mtime +"$BACKUP_KEEP_DAYS" -delete; fi

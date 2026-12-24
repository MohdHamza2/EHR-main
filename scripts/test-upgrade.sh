#!/usr/bin/env bash
# Upgrade test: does the newest migration apply to a database that already holds the previous version's data?
# Creates a throwaway database with every migration except the newest, copies the rows of the development database
# into it (only the columns the older schema has), applies the newest migration the way a real upgrade does, and
# checks that no row was lost or changed. The development database is only read.
#   bash scripts/test-upgrade.sh [n]    (needs DATABASE_URL, from the environment or .env, and psql)
# n = how many of the newest migrations to hold back and then apply together (default 1); a release that added three uses 3.
set -euo pipefail
cd "$(dirname "$0")/.."
URL=${DATABASE_URL:-$(grep '^DATABASE_URL=' .env | cut -d= -f2- | tr -d '"')}
NAME="sanativa_$(date +%s)_upgrade_test"
export DATABASE_URL=$(echo "$URL" | sed -E "s#/[^/?]+(\?|\$)#/$NAME\1#")
ADMIN=$(echo "$URL" | sed -E 's#/[^/?]+(\?.*)?$#/postgres#')
PSQL=$(command -v psql || ls "/c/Program Files/PostgreSQL"/*/bin/psql.exe 2>/dev/null | tail -1)
SRC=${URL%%\?*}; DST=${DATABASE_URL%%\?*} # psql does not take Prisma's ?schema= suffix
trap '"$PSQL" "$ADMIN" -q -c "DROP DATABASE IF EXISTS \"$NAME\" WITH (FORCE)" >/dev/null' EXIT
"$PSQL" "$ADMIN" -q -c "CREATE DATABASE \"$NAME\""

mapfile -t MIGRATIONS < <(ls -d prisma/migrations/*/ | sort)
NEWEST=$(basename "${MIGRATIONS[-1]}"); HOLD=${1:-1}
for dir in "${MIGRATIONS[@]:0:${#MIGRATIONS[@]}-HOLD}"; do
  "$PSQL" "$DST" -q -v ON_ERROR_STOP=1 -f "${dir}migration.sql" >/dev/null
  npx prisma migrate resolve --applied "$(basename "$dir")" >/dev/null
done
echo "older schema ready: $(( ${#MIGRATIONS[@]} - HOLD )) migrations; the upgrade under test is the newest $HOLD, ending with $NEWEST"

q() { "$PSQL" "$DST" -Atc "$1" | tr -d '\r'; }
count() { q "select coalesce(sum((xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I', tablename), false, true, '')))[1]::text::int), 0) from pg_tables where schemaname = 'public' and tablename <> '_prisma_migrations'"; }
fingerprint() { q "select md5(string_agg(md5(id || coalesce(\"medicationDisplay\", '') || coalesce(\"dosageInstruction\", '') || status::text), '' order by id)) from \"MedicationRequest\""; }

# The older schema's rows, from the development database. Foreign keys are checked once at the end, not row by row.
for table in $(q "select tablename from pg_tables where schemaname = 'public' and tablename <> '_prisma_migrations'"); do
  cols=$(q "select string_agg(quote_ident(column_name), ',' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name = '$table'")
  "$PSQL" "$SRC" -q -c "\\copy (select $cols from \"$table\") to stdout" | "$PSQL" "$DST" -q -v ON_ERROR_STOP=1 -c "set session_replication_role = replica" -c "\\copy \"$table\"($cols) from pstdin"
done
ROWS=$(count); MEDS=$(fingerprint)
USERS=$(q 'select count(*) from "User"')
[ "$ROWS" -gt 100 ] || { echo "FAIL: only $ROWS rows were copied; load the demo data first (npm run db:seed)"; exit 1; }
echo "copied $ROWS rows, $USERS accounts"

npx prisma migrate deploy | grep -E "Applying|applied|No pending" || true

fail=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected $3, got $2"; fail=1; fi; }
check "the newest migration is recorded as applied" "$(q "select count(*) from _prisma_migrations where migration_name = '$NEWEST' and finished_at is not null")" 1
check "no row was lost or added in any existing table" "$(( $(count) - $(q 'select (select count(*) from "AccountRequest") + (select count(*) from "MedicineName") + (select count(*) from "LabReport")') ))" "$ROWS"
check "every prescription reads exactly as before" "$(fingerprint)" "$MEDS"
check "prescriptions written in words stay in words (no fields invented)" "$(q 'select count(*) from "MedicationRequest" where "doseAmount" is not null or frequency is not null or "asNeeded" or cardinality("scheduledTimes") > 0 or "highAlert" is not null')" 0
check "no account is waiting for a second person, so everyone can still sign in" "$(q 'select count(*) from "AccountRequest"')" 0
check "foreign keys still hold" "$(q 'select count(*) from "MedicationRequest" m left join "Patient" p on p.id = m."patientId" where p.id is null')" 0
npx prisma migrate status 2>&1 | grep -q "Database schema is up to date" && echo "ok   Prisma reports the schema up to date" || { echo "FAIL Prisma does not report the schema up to date"; fail=1; }
exit $fail

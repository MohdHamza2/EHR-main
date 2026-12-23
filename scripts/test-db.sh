#!/usr/bin/env bash
# Runs the database integration tests against a throwaway database that is created, migrated, seeded and dropped here.
#   bash scripts/test-db.sh        (needs DATABASE_URL, from the environment or .env, and psql on the PATH or in a standard PostgreSQL folder)
set -euo pipefail
cd "$(dirname "$0")/.."
URL=${DATABASE_URL:-$(grep '^DATABASE_URL=' .env | cut -d= -f2- | tr -d '"')}
NAME="sanativa_$(date +%s)_test"
export DATABASE_URL=$(echo "$URL" | sed -E "s#/[^/?]+(\?|\$)#/$NAME\1#")
ADMIN=$(echo "$URL" | sed -E 's#/[^/?]+(\?.*)?$#/postgres#')
PSQL=$(command -v psql || ls "/c/Program Files/PostgreSQL"/*/bin/psql.exe 2>/dev/null | tail -1)
trap '"$PSQL" "$ADMIN" -q -c "DROP DATABASE IF EXISTS \"$NAME\" WITH (FORCE)" >/dev/null' EXIT
"$PSQL" "$ADMIN" -q -c "CREATE DATABASE \"$NAME\""
npx prisma migrate deploy >/dev/null
npx prisma db seed >/dev/null
npx vitest run --config vitest.db.config.ts "$@"

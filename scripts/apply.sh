#!/usr/bin/env bash
# Applies the migrations that DATABASE_URL does not have yet, as crm_migrator (supabase/roles.sql makes that role).
# Keeps its own list in crm.migration_ledger, so it never touches the Supabase CLI's list or another app's.
# Every file is applied whole or not at all, and the first failure stops everything.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${DATABASE_URL:?set DATABASE_URL}"
sql() { psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 "$@"; }
as="set role crm_migrator; set client_min_messages = warning;"
sql -c "$as create table if not exists crm.migration_ledger (file text primary key, sha256 text not null, applied_at timestamptz not null default now()); alter table crm.migration_ledger enable row level security;"
have=$(sql -At -F ' ' -c "$as select file, sha256 from crm.migration_ledger")
for f in "${1:-supabase/migrations}"/*.sql; do
  name=$(basename "$f"); sum=$(sha256sum "$f" | cut -d' ' -f1); was=$(awk -v n="$name" '$1 == n { print $2 }' <<< "$have")
  if [ -n "$was" ]; then
    if [ "$was" != "$sum" ]; then echo "stopped: $name was changed after it was applied. Add a new migration instead." >&2; exit 1; fi
    continue
  fi
  { echo "$as"; cat "$f"; echo; echo "insert into crm.migration_ledger (file, sha256) values ('$name', '$sum');"; } | sql --single-transaction -f -
  echo "applied $name"
done
sql -c "notify pgrst, 'reload schema'"

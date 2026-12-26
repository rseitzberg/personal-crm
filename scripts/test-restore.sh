#!/usr/bin/env bash
# Backup and restore check on the LOCAL database, with made-up data only. ERASES the local database.
# Needs: a running local stack, psql and gpg.
set -euo pipefail
export BACKUP_PASSPHRASE="restore-check-passphrase-0001"
export DB_URL="${LOCAL_DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
[[ "$DB_URL" == *@127.0.0.1:* || "$DB_URL" == *@localhost:* ]] || { echo "Only for a local database"; exit 1; }
export OUT_DIR; OUT_DIR="$(mktemp -d)"; trap 'rm -rf "$OUT_DIR"' EXIT
Q() { psql "$DB_URL" -tA -v ON_ERROR_STOP=1 -c "$1"; }
fail=0
ok() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1"; diff <(echo "$2") <(echo "$3") | head -20 || true; fail=1; fi; }

npx supabase db reset >/dev/null 2>&1
node scripts/load-demo-data.mjs >/dev/null
Q "insert into public.contact_notes (contact_id, text) select min(id), E'Quotes '' and \\\\ and ; and é\nsecond line' from public.contacts" >/dev/null

# A fingerprint of every row of every table, so a table added later is covered too
rows() { Q "select string_agg(t.schemaname || '.' || t.tablename || ' ' ||
  (xpath('/row/f/text()', query_to_xml(format('select count(*) || '':'' || coalesce(md5(string_agg(x::text, ''|'' order by x::text)), '''') as f from %I.%I x', t.schemaname, t.tablename), false, true, '')))[1]::text, E'\n' order by t.schemaname, t.tablename)
  from pg_tables t where t.schemaname in ('public', 'private') or (t.schemaname = 'auth' and t.tablename in ('users', 'identities'))"; }
before="$(rows)"

file="$OUT_DIR/$(bash scripts/backup.sh)"
ok "the backup is encrypted" "0" "$(grep -c 'owner@example.com' "$file" || true)"
ok "a database in use is refused" "This database already has an account or contacts. Nothing was changed." "$(bash scripts/restore.sh "$file" || true)"

npx supabase db reset >/dev/null 2>&1
ok "the database was emptied" "0" "$(Q "select count(*) from public.contacts")"
if BACKUP_PASSPHRASE="not-the-right-passphrase" bash scripts/restore.sh "$file" >/dev/null 2>&1; then echo "FAIL a wrong passphrase works"; fail=1; else echo "ok   a wrong passphrase is refused"; fi
bash scripts/restore.sh "$file" >/dev/null
ok "every row of every table is back" "$before" "$(rows)"
ok "signed out sees nothing" "1" "$(psql "$DB_URL" -tA -c "set role anon; select count(*) from public.contacts" 2>&1 | grep -c 'permission denied')"
ok "new records get a new number" "t" "$(Q "with n as (insert into public.contacts (first_name) values ('New') returning id) select n.id > (select max(id) from public.contacts) from n" | head -1)"
exit $fail

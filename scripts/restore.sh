#!/usr/bin/env bash
# Puts a backup made by backup.sh into a NEW, empty CRM database: one where this repository's
# migrations have been applied and no account exists yet. Refuses any other database.
#
#   BACKUP_PASSPHRASE=... DB_URL=... scripts/restore.sh <backup file>
set -euo pipefail
: "${BACKUP_PASSPHRASE:?}" "${DB_URL:?}"
file="${1:?backup file}"
dir="$(mktemp -d)"; trap 'rm -rf "$dir"' EXIT
Q() { psql "$DB_URL" -tA -v ON_ERROR_STOP=1 -c "$1"; }

printf '%s' "$BACKUP_PASSPHRASE" | gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 0 -d -o "$dir/b.tgz" "$file"
tar xzf "$dir/b.tgz" -C "$dir"

[[ "$(Q "select (select count(*) from auth.users) + (select count(*) from public.contacts)")" == 0 ]] \
  || { echo "This database already has an account or contacts. Nothing was changed."; exit 1; }
want="$(cat "$dir/version")"; have="$(Q "select max(version) from supabase_migrations.schema_migrations")"
[[ "$want" == "$have" ]] \
  || { echo "The backup is from database version $want, this database is at $have. Nothing was changed."; exit 1; }

# The migrations and seed.sql add these rows themselves; the backup holds the current ones.
{
  echo "truncate public.favicons_excluded_domains, public.configuration;"
  cat "$dir/data.sql"
} > "$dir/all.sql"
psql "$DB_URL" -v ON_ERROR_STOP=1 -q --single-transaction -f "$dir/all.sql" > /dev/null
echo "Restored. Connect Google Contacts again in the CRM's profile page."

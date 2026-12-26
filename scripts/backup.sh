#!/usr/bin/env bash
# Makes an encrypted backup of the CRM's data: contacts, Google records, notes, tasks and accounts.
# Adapted from Quorumplane's backup.sh. Prints only the file name, never data or keys.
#
#   BACKUP_PASSPHRASE=... OUT_DIR=... [DUMP_FLAG=--linked] scripts/backup.sh
#
# DUMP_FLAG: --local (default) or --linked (the project this folder is linked to).
# Not included: files attached to notes, and the saved Google sign-in (connect again after a restore).
set -euo pipefail
: "${BACKUP_PASSPHRASE:?}" "${OUT_DIR:?}"
[[ ${#BACKUP_PASSPHRASE} -ge 16 ]] || { echo "BACKUP_PASSPHRASE must be at least 16 characters"; exit 1; }
flag="${DUMP_FLAG:---local}"
dir="$(mktemp -d)"; trap 'rm -rf "$dir"' EXIT
name="crm-backup-$(date -u +%Y%m%dT%H%M%SZ).tgz.gpg"

npx supabase db dump "$flag" --data-only --schema public,private,auth -f "$dir/data.sql" >/dev/null 2>&1 \
  || { echo "The database could not be read"; exit 1; }
npx supabase db dump "$flag" --data-only --schema supabase_migrations -f "$dir/migrations.sql" >/dev/null 2>&1 \
  || { echo "The list of database changes could not be read"; exit 1; }
grep -oE "'[0-9]{14}'" "$dir/migrations.sql" | tr -d "'" | sort | tail -1 > "$dir/version"
[[ -s "$dir/version" ]] || { echo "The database version could not be read"; exit 1; }

tar czf "$dir/b.tgz" -C "$dir" data.sql version
mkdir -p "$OUT_DIR"
printf '%s' "$BACKUP_PASSPHRASE" | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 \
  --symmetric --cipher-algo AES256 -o "$OUT_DIR/$name" "$dir/b.tgz"
echo "$name"

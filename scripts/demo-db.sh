#!/usr/bin/env bash
# Brings the demo database up to date: new migrations, the made-up owner, and made-up data if it is still empty.
# CRM_DEMO_DB is the line that supabase/demo-setup.sql answers. It opens the CRM's own role and nothing else in that project.
set -euo pipefail
cd "$(dirname "$0")/.."
project=tjyhrwoqlwvnmgggckqd # Quorumplane's demo project; its address is public
[[ "${CRM_DEMO_DB:-}" =~ ^([0-9a-f]{64}):([0-9a-f-]{36})$ ]] || { echo "CRM_DEMO_DB is not the line that supabase/demo-setup.sql answers" >&2; exit 1; }
password=${BASH_REMATCH[1]} owner=${BASH_REMATCH[2]}
if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::add-mask::$password"; echo "::add-mask::$owner"; fi

# GitHub's machines need the shared pooler (IPv4). Its host cannot be worked out from the project, so look for it.
find_host() {
  local region i host said='' why
  for region in us-east-1 us-east-2 us-west-1 us-west-2 ca-central-1 sa-east-1 eu-west-1 eu-west-2 eu-west-3 eu-central-1 eu-central-2 eu-north-1 ap-south-1 ap-southeast-1 ap-southeast-2 ap-northeast-1 ap-northeast-2; do
    for i in 0 1 2; do
      host="aws-$i-$region.pooler.supabase.com"
      if why=$(PGPASSWORD=$password PGCONNECT_TIMEOUT=8 psql "host=$host port=5432 user=crm_migrator.$project dbname=postgres sslmode=require" -XAtqc 'select 1' 2>&1); then echo "$host"; return; fi
      said+="$region $i: ${why##*FATAL: }"$'\n'
    done
  done
  echo "no pooler host let us in: was the secret saved after the last run of supabase/demo-setup.sql? They said:" >&2; echo "$said" >&2; return 1
}
if [ -n "${DEMO_HOST:-}" ]; then # tests: a local database
  export DATABASE_URL="postgresql://crm_migrator:$password@$DEMO_HOST/postgres"
else
  host=$(find_host); echo "database host: $host"
  export DATABASE_URL="postgresql://crm_migrator.$project:$password@$host:5432/postgres?sslmode=require"
fi

scripts/apply.sh
psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -v owner="$owner" <<< "insert into crm.owners (user_id, name) values (:'owner', 'Demo owner') on conflict do nothing;"
OWNER=$owner node scripts/seed-demo.mjs

# Personal CRM

A private CRM for the people in your life. It copies your Google Contacts (read only) into your own database, and adds notes, tasks, tags and companies.

Status: foundation. It runs on your own computer with made-up contacts. Nothing is hosted yet, and it has not been connected to a real Google account.

## Run it

You need Node (the version in `.nvmrc`) and Docker.

```bash
npm install
npx supabase start               # the local database
node scripts/load-demo-data.mjs  # 60 made-up contacts
npm run dev                      # http://localhost:5173
```

Sign in with `owner@example.com` and `made-up-password`. Both exist only in your local database.

`npm run dev:demo` runs the app without a database. Its data is made up and lives in the browser tab.

## Google Contacts

The copy asks Google for read-only access and never writes to it. Every field of the Google record is kept. If you change a field in the CRM, a later copy does not overwrite it. Deleting someone in Google does not delete them here.

A copy runs when you press **Copy now** on the profile page. There is no schedule yet.

To connect a real account, a hosted CRM needs its own Google Cloud project with the People API on, and these secrets on the `google_contacts` function: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `APP_URL`.

## Backups

```bash
BACKUP_PASSPHRASE=... OUT_DIR=... scripts/backup.sh
BACKUP_PASSPHRASE=... DB_URL=... scripts/restore.sh <file>
```

Backups are encrypted with the passphrase, and cannot be opened without it. They hold contacts, Google records, notes, tasks and accounts. They leave out files attached to notes and the saved Google sign-in, so connect Google again after a restore. A restore only goes into a new, empty database at the same version.

Both need `gpg`; a restore also needs `psql`.

## Checks

`make test`, `make lint`, `make typecheck` and `make test-db`. The rest are in [AGENTS.md](AGENTS.md), and all of them run on every pull request.

## Credits

Built on [Atomic CRM](https://github.com/marmelab/atomic-crm) by Marmelab. `CHANGELOG.md` is Atomic CRM's. MIT licensed, see [LICENSE](LICENSE).

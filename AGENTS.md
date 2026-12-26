# AGENTS.md

## Project Overview

Personal CRM is one person's private CRM, built on [Atomic CRM](https://github.com/marmelab/atomic-crm) (copied at commit `7ebab3f`, MIT) with React, shadcn-admin-kit and Supabase. It adds a read-only copy of Google Contacts and encrypted backups.

### Rules that hold everywhere

- Made-up data only, in code, tests, screenshots and local databases. Never real contacts.
- Nothing writes to Google Contacts. The only scope asked for is `contacts.readonly`.
- No look-ups or pings to outside services (Atomic CRM's Gravatar, favicon and telemetry calls were removed on purpose; do not bring them back with an upstream update).
- Nobody can sign up. Accounts come from an invitation: `scripts/create-owner.mjs` for the owner, the Users page for others.
- Atomic CRM's MCP server was left out on purpose: its `mutate` tool changes records without the owner's review.
- No secrets in the repository. `supabase/functions/.env` and `.env.e2e` hold local-only, made-up values.

## Development Commands

### Setup
```bash
make install          # Install dependencies (frontend, backend, local Supabase)
make start            # Start full stack with real API (Supabase + Vite dev server)
make stop             # Stop the stack
make start-demo       # Start full-stack with FakeRest data provider
```

### Testing and Code Quality

```bash
make test             # Run unit tests (vitest)
make typecheck        # Run TypeScript type checking
make lint             # Run ESLint and Prettier checks
```

### Building

```bash
make build            # Build production bundle (runs tsc + vite build)
```

### Database Management

The migrations in `supabase/migrations/` are the only source of the schema (Atomic CRM's `supabase/schemas/` was dropped). Write a new migration by hand for each change; never edit one that has been released. Each needs its own 14-digit number (`node scripts/check-migrations.mjs`).

```bash
npx supabase migration new <name>       # Start a migration
npx supabase migration up --local       # Apply migrations locally
npx supabase db reset --local           # Reset local database (destructive)
make test-db                            # Database tests (supabase/tests, pgTAP)
```

Checks that need the local Supabase and ERASE or fill its database:

```bash
node scripts/load-demo-data.mjs         # 60 made-up contacts, on an empty database
node scripts/test-google-copy.mjs       # The Google copy end to end, on an empty database
bash scripts/test-restore.sh            # Backup, wipe, restore, compare
```

## Architecture

### Technology Stack

- **Frontend**: React 19 + TypeScript + Vite
- **Routing**: React Router v7
- **Data Fetching**: React Query (TanStack Query)
- **Forms**: React Hook Form
- **Application Logic**: shadcn-admin-kit + ra-core (react-admin headless)
- **UI Components**: Shadcn UI (`base-vega` style) + Base UI
- **Styling**: Tailwind CSS v4
- **Backend**: Supabase (PostgreSQL + REST API + Auth + Storage + Edge Functions)
- **Testing**: Vitest

### Directory Structure

```
src/
├── components/
│   ├── admin/              # Shadcn Admin Kit components (mutable dependency)
│   ├── atomic-crm/         # Main CRM application code (~15,000 LOC)
│   │   ├── activity/       # Activity logs
│   │   ├── companies/      # Company management
│   │   ├── contacts/       # Contact management (includes CSV import/export)
│   │   ├── dashboard/      # Dashboard widgets
│   │   ├── deals/          # Deal pipeline (Kanban)
│   │   ├── filters/        # List filters
│   │   ├── google/         # Google Contacts connection and details
│   │   ├── layout/         # App layout components
│   │   ├── login/          # Authentication pages
│   │   ├── misc/           # Shared utilities
│   │   ├── notes/          # Note management
│   │   ├── providers/      # Data providers (Supabase + FakeRest)
│   │   ├── root/           # Root CRM component
│   │   ├── sales/          # Sales team management
│   │   ├── settings/       # Settings page
│   │   ├── simple-list/    # List components
│   │   ├── tags/           # Tag management
│   │   └── tasks/          # Task management
│   ├── supabase/           # Supabase-specific auth components
│   └── ui/                 # Shadcn UI components (mutable dependency)
├── hooks/                  # Custom React hooks
├── lib/                    # Utility functions
└── App.tsx                 # Application entry point

supabase/
├── functions/              # Edge functions (users, Google copy, inbound email)
├── migrations/             # Database migrations (source of truth for DB structure)
└── tests/                  # Database tests (pgTAP)
```

### Key Architecture Patterns

#### Google Contacts copy

- `supabase/functions/google_contacts/` talks to Google (connect, sync, disconnect) and hands pages of people to server-only database functions (`google_*`), which do the mapping and saving.
- `google_contacts.person` keeps the whole Google record. `contacts` gets the fields the CRM has.
- A field changed in Google updates the CRM, unless it was edited in the CRM since the last copy. Then the CRM's value stays and the field is listed in `google_contacts.kept_fields`.
- A person deleted in Google is only marked (`deleted_in_google_at`), never deleted here.
- `merge_contacts` records the old and new id in `contact_merges`; `resolve_contact_id()` follows them.
- Google's refresh token is in Vault, readable only by the server.

#### Mutable Dependencies

The codebase includes mutable dependencies that should be modified directly if needed:
- `src/components/admin/`: Shadcn Admin Kit framework code
- `src/components/ui/`: Shadcn UI components

#### Configuration via `<CRM>` Component

The `src/App.tsx` file renders the `<CRM>` component, which accepts props for domain-specific configuration:
- `contactGender`: Gender options
- `companySectors`: Company industry sectors
- `dealCategories`, `dealStages`, `dealPipelineStatuses`: Deal configuration
- `noteStatuses`: Note status options with colors
- `taskTypes`: Task type options
- `logo`, `title`: Branding
- `lightTheme`, `darkTheme`: Theme customization

#### Runtime Configuration

Deployment settings (Supabase URL and key, inbound email, etc.) are not inlined in the bundle, so one build can be deployed to any environment. The app reads them from `config` (`src/components/atomic-crm/root/config.ts`) from `window._atomicCrmConfig`, set by the `config.js` that `index.html` loads first. `scripts/renderRuntimeConfig.ts` renders that file from the `VITE_*` variables: its Vite plugin serves it in dev and writes it in builds, and deployments overwrite it with `node scripts/renderRuntimeConfig.ts dist/config.js`. Unit tests set `window._atomicCrmConfig` directly. To add a setting, add it to `RuntimeConfig` and to `ENV_KEYS` in that script; don't read `import.meta.env.VITE_*` directly.

#### Database Views

Complex queries are handled via database views to simplify frontend code and reduce HTTP overhead. For example, `contacts_summary` provides aggregated contact data including task counts.

#### Database Triggers

User data syncs between Supabase's `auth.users` table and the CRM's `sales` table via triggers.

#### Edge Functions

Located in `supabase/functions/`:
- User management (creating/updating users, account disabling)
- Google Contacts copy
- Inbound email webhook processing (`postmark`, not deployed)

#### Data Providers

Two data providers are available:
1. **Supabase** (default): Production backend using PostgreSQL
2. **FakeRest**: In-browser fake API for development/demos, resets on page reload

When using FakeRest, database views are emulated in the frontend. Test data generators are in `src/components/atomic-crm/providers/fakerest/dataGenerator/`.

#### Filter Syntax

List filters follow the `ra-data-postgrest` convention with operator concatenation: `field_name@operator` (e.g., `first_name@eq`). The FakeRest adapter maps these to FakeRest syntax at runtime.

## Development Workflows

### Path Aliases

The project uses TypeScript path aliases configured in `tsconfig.json` and `components.json`:
- `@/components` → `src/components`
- `@/lib` → `src/lib`
- `@/hooks` → `src/hooks`
- `@/components/ui` → `src/components/ui`

### Adding Custom Fields

When modifying contact or company data structures:
1. Write a migration: `npx supabase migration new <name>`
2. Add a database test in `supabase/tests/`
3. Apply it: `npx supabase migration up --local`
4. Update the CSV sample of the resource: `src/components/atomic-crm/contacts/contacts_export.csv`, `src/components/atomic-crm/dataImport/companies_sample.csv` or `src/components/atomic-crm/dataImport/deals_sample.csv`
5. Update the matching import function: `src/components/atomic-crm/contacts/useContactImport.tsx`, `src/components/atomic-crm/dataImport/useCompanyImport.ts` or `src/components/atomic-crm/dataImport/useDealImport.ts`
6. If using FakeRest, update data generators in `src/components/atomic-crm/providers/fakerest/dataGenerator/`
7. Don't forget to update the related view (`contacts_summary`, `companies_summary`)
8. Don't forget the export functions
9. Don't forget the contact merge logic
10. If the new field stores files uploaded to the attachments bucket, add its column to the reference list in `supabase/functions/delete_note_attachments/index.ts`, otherwise a file it shares with a note gets deleted when that note drops it

### Git Hooks

- Pre-commit: Lints and formats the staged files (`eslint --fix`, `prettier --write`). The commit is rejected if ESLint reports errors or warnings.

### Accessing Local Services During Development

- Frontend: http://localhost:5173/
- Supabase Dashboard: http://localhost:54323/
- REST API: http://127.0.0.1:54321
- Storage (attachments): http://localhost:54323/project/default/storage/buckets/attachments
- Inbucket (email testing): http://localhost:54324/

## Important Notes

- The codebase is intentionally small (~15,000 LOC in `src/components/atomic-crm`) for easy customization
- Modify files in `src/components/admin` and `src/components/ui` directly - they are meant to be customized
- Unit tests can be added in the `src/` directory (test files are named `*.test.ts` or `*.test.tsx`)
- User deletion is not supported to avoid data loss; use account disabling instead
- Filter operators must be supported by the `supabaseAdapter` when using FakeRest
- `.npmrc` sets `min-release-age`, so npm refuses a version published too recently: never override it to install a fresher one

# For coding agents

- Read `docs/PLAN.md` first. Decisions there replace `docs/SPEC.md` where they differ.
- Made-up people only, in code, tests and screenshots: `.example` addresses and 555-01xx numbers. Never put a real contact, a key or a password in this repository.
- Every change to data goes through `crm.submit` as a list of operations. That is what gives us the log, undo and approvals. Do not write to a table from anywhere else.
- Only `crm_api` is exposed. Of its calls, only `book` answers people who are not signed in; keep it that way. Nothing goes in `public`, and nothing is attached to `auth.users`, so another app can share the database.
- Signing in is password, then security key ([docs/SIGN-IN.md](docs/SIGN-IN.md)). The key domain and address are typed in at setup: never write a real one in this repository.
- Bots never get a tool that approves, undoes or changes settings.
- It must work in browsers with strict security settings: no WebAssembly, IndexedDB, FileReader, service workers, web push or the rest of the list in `tests/limited-browser.mjs`. The browser tests take them away.
- The demo's `web/src/demo/engine.ts` imitates the database in plain JavaScript. When the engine changes, change it too.
- Our own code only. Ideas from other CRMs are fine; their code is not. Pull request 1 (built on Atomic CRM, MIT) is a reference, not a source.
- Migrations run as `crm_migrator`, which has no access to the `auth` schema: use `crm.uid()` and `crm.jwt()`. A new table needs forced row-level security and the `ours` policy.
- The migrations in the repository are on the hosted demo database, or about to be: never edit one, only add new ones. Merging to `main` applies them there (`.github/workflows/demo-database.yml`).
- Run the four checks in the README before you open a pull request.
- `main` only changes through a pull request whose two checks pass: "Types, database engine and screens" and "Sign-in and bot address on a real Supabase". The rule knows them by name, so renaming a job in `check.yml` blocks every merge until the owner changes the rule.
- This repository is public. Write code, commits and pull requests for anyone to read: nothing private about the owner.

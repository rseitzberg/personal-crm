# For coding agents

- Read `docs/PLAN.md` first. Decisions there replace `docs/SPEC.md` where they differ.
- Made-up people only, in code, tests and screenshots: `.example` addresses and 555-01xx numbers. Never put a real contact, a key or a password in this repository.
- Every change to data goes through `crm.submit` as a list of operations. That is what gives us the log, undo and approvals. Do not write to a table from anywhere else.
- Only `crm_api` is exposed. Nothing goes in `public`, and nothing is attached to `auth.users`, so another app can share the database.
- Bots never get a tool that approves, undoes or changes settings.
- Our own code only. Ideas from other CRMs are fine; their code is not. Pull request 1 (built on Atomic CRM, MIT) is a reference, not a source.
- Until the CRM is hosted, migrations may be edited in place. After that, only add new ones.
- Run the four checks in the README before you open a pull request.

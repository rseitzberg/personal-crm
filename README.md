# Quorumplane CRM

Contacts, companies, deals and tasks in one place, where AI bots do the data entry and you make the calls. For one person, for now. Our own code, free for anyone to use ([Unlicense](LICENSE)).

It is built to pair with Quorumplane, a system for managing bots: Quorumplane coordinates the bots, and apps like this one give them something to work on. It also runs on its own, with any bot that has a key.

The repository, the database schemas and the settings keep their plain names (`personal-crm`, `crm`, `CRM_SITE`), because other things depend on them.

**Made-up contacts only for now.** See [the plan](docs/PLAN.md) for what comes next.

## Try it

```sh
npm ci
npm run demo        # the whole app in your browser with made-up data; a reload starts over
```

## Run it with a real database

You need Docker.

```sh
npm run db:local    # starts Supabase and adds our tables; prints API_URL and ANON_KEY
echo 'VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_KEY=<ANON_KEY>' > web/.env.local
npm run dev
```

Sign-ups are off. To make yourself the owner: add a user in Supabase (Authentication, Add user), then run this in the SQL editor with that user's id:

```sql
set role crm_migrator;
insert into crm.owners (user_id, name) values ('<user id>', '<your name>');
```

The first sign-in sets up two security keys and an emergency key. Until that is done, and after it without a key, the database refuses everything. A key can be a physical one, or the one built into a phone or computer, as long as it asks for a PIN, face or fingerprint. How it works: [docs/SIGN-IN.md](docs/SIGN-IN.md).

## Connect a bot

Settings, Bots, Make a key. The bot sends it as `Authorization: Bearer <key>` to `<API_URL>/functions/v1/crm/mcp`. Details: [docs/API.md](docs/API.md).

## Check it

```sh
npm run typecheck
npm test              # database engine and bot connection, no Docker needed
npm run test:browser  # every screen, on desktop and phone sizes
npm run test:stack    # who gets in, the second step and the bot address, after `npm run db:local`
```

## Where things are

| Path | What |
|---|---|
| `supabase/roles.sql`, `scripts/apply.sh` | Make the CRM's own database role and schemas, and apply what is new |
| `supabase/migrations` | Tables, the engine that makes every change, and the only functions the outside can call |
| `supabase/functions/crm` | The address bots talk to (MCP and plain JSON) |
| `supabase/functions/crm-key` | Checks the owner's security key |
| `web/src` | The app. `web/src/demo` is a small stand-in for the database, for the made-up version |
| `scripts/build-site.mjs`, `wrangler.jsonc`, `.github/workflows/demo-site.yml` | The hosted sites; steps in [docs/HOSTING.md](docs/HOSTING.md) |
| `docs/SPEC.md` | What the owner asked for, as written |
| `docs/PLAN.md` | What we decided, what is done, what is next |

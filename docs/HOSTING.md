# Hosting Quorumplane CRM

The site is files only. The demo goes to this repository's GitHub Pages address, `https://<account>.github.io/personal-crm/`. The owner's own copy goes to their own address on Cloudflare Workers, the same way as their Quorumplane app. One build variable, `CRM_SITE`, says what it shows:

| `CRM_SITE` | The address shows |
|---|---|
| `demo` | The CRM with made-up data. No database; a reload starts over. Anyone with the address can open it |
| `https://<project ref>.supabase.co sb_publishable_...` | The real CRM, behind its sign-in |

Both values are public. A secret key is refused by the build.

## Done: the address is up with made-up data

The owner did these steps on 2026-12-26. Every merge to `main` now changes that address. The owner allows that for as long as it shows made-up data.

Needs `main` to hold this file. In the [Cloudflare dashboard](https://dash.cloudflare.com):

1. Workers & Pages, **Create application**, **GitHub**.
2. Pick `personal-crm`. If it is not in the list, open [the GitHub app's settings](https://github.com/settings/installations), Cloudflare Workers and Pages, **Configure**, add `personal-crm` under Repository access, save, and go back.
3. Fill in the form:

   | Field | Value |
   |---|---|
   | Project name | `crm` (must be exactly this) |
   | Production branch | `main` |
   | Builds for other branches | off |
   | Build command | `npm run build:site` |
   | Deploy command | `npx wrangler deploy` |
   | Build variable name | `CRM_SITE` |
   | Build variable value | `demo` |

4. **Save and Deploy**, and wait for the build to finish.
5. Open the `crm` Worker, Settings, Domains & Routes, **Add**, **Custom Domain**. Type `crm.` and your domain, then **Add Custom Domain**. Cloudflare makes the DNS record and the certificate; the domain must already be on Cloudflare, with no existing record for that name.

## Next: two copies from this one repository

| | Demo | Real |
|---|---|---|
| Data | Made-up only | The owner's contacts |
| Database | Quorumplane's free demo project | Its own private project. Paid, so the owner decides when |
| Address | GitHub Pages, `https://<account>.github.io/personal-crm/` | `crm.` and the domain |
| Changes when | Something is merged to `main` | The owner approves a release |

**The order matters.** `crm.` shows the demo today and follows `main`. Before it is connected to a real database:

1. Have the demo on GitHub Pages, following `main` (below).
2. Turn off automatic builds from `main` for the Worker behind `crm.`.
3. Make a release publish it instead: a workflow whose job names the environment `personal`, so it waits for the owner's approval on GitHub. It then applies the migrations, deploys the two functions and publishes the site, in that order.
4. Merge something small and check that `crm.` did not change.

## The demo site on GitHub Pages

Once, by the owner: Settings, Pages, Source: **GitHub Actions**. The workflow **Demo site** then publishes the made-up version after every merge that changes the app. While Pages is off it does nothing.

- GitHub Pages can't send headers, so `scripts/build-site.mjs` puts the content security policy and "do not index" in the page. Two protections are missing there: other sites can show the page in a frame, and there is no `Permissions-Policy`. That is fine for made-up data, and one more reason to keep the real copy off it.
- All of an account's GitHub Pages share one origin, and so one browser storage. Everything the CRM stores starts with `crm.`, its sign-in included, so that it does not get in the way of another app there.

## GitHub environments

Settings, Environments. Each holds the secrets of one copy, so the demo's job can never read the real one's.

| Environment | Used by | Approval | Secrets |
|---|---|---|---|
| `demo` | the **Demo database** workflow, after a merge to `main` | none | `CRM_DEMO_DB` |
| `personal` | the release of the real CRM, not built yet | the owner, as required reviewer | none yet |
| `github-pages` | the **Demo site** workflow. GitHub makes it | none | none |

On GitHub's free plan these need a public repository. Make `personal` with its reviewer **before** any workflow names it: GitHub creates a missing environment by itself, without any approval. Save the real copy's secrets only there, never as repository secrets, which every job on every branch can read.

## Safety settings

Only the owner can change these. What the repository itself can do is done: workflows can only read unless a job says otherwise, every action is pinned to a full commit, a pull request's run gets no secret, and a test fails if a table of ours lacks its row-level security.

**Now, on GitHub:**

- [ ] Settings, Advanced Security: **Dependency graph**, **Dependabot alerts**, **Dependabot security updates**, **Secret Protection** with **Push protection**, and **Private vulnerability reporting** on. Free for a public repository.
- [ ] Settings, Actions, General: **Require approval for all external contributors**, so that a stranger's pull request runs nothing by itself. **Read repository contents and packages permissions**, and **Allow GitHub Actions to create and approve pull requests** off.
- [ ] The same page, last: **Require actions to be pinned to a full-length commit SHA**.
- [ ] Settings, Environments, `demo`: Deployment branches and tags, **Selected branches and tags**, `main` only.
- [x] Settings, Rules: `main` cannot be deleted or force-pushed, changes only by pull request, and needs both checks. No review is required, because one person cannot approve their own.

**With the real copy, before any contact goes in:**

- [ ] GitHub: the environment `personal`, `main` only, with the owner as required reviewer. All of its secrets go only there.
- [ ] Supabase: its own paid project with the **spend cap** on. Look at the project's name before every change.
- [ ] Supabase, Authentication: new sign-ups, anonymous sign-ins and every social sign-in **off**, email confirmation **on**, passwords of at least 12 characters. Authenticator codes are not needed: the CRM asks for a security key, which is stronger, and the database checks that itself.
- [ ] The CRM's own database role gets a random password of 20 characters or more, saved only in `personal`. Delete the setup query from the SQL Editor after running it.
- [ ] `crm_api` is exposed last, and `crm` never.
- [ ] The final address is settled before the first security key is added. Keys only work for the address they were added at.
- [ ] An encrypted backup is made, and one is restored as a test.
- [ ] Signed out, in a private tab: only the sign-in form shows, the page source has no `sb_secret_`, and making an account is refused.

On Quorumplane's demo project all settings for the whole project are Quorumplane's to change. Cloudflare Access and paid extras can wait.

## The demo on Quorumplane's free demo project

Made-up data only. The owner agreed to it on 2026-12-26. It lives beside Quorumplane's own tables, in the schemas `crm` and `crm_api`, and the CRM's role can reach nothing else there.

Once, by the owner:

1. **Supabase**, the demo project, Authentication, Users: add the user `crm@demo.example` with a password of their choice, confirmed.
2. **Supabase**, SQL Editor: run `supabase/demo-setup.sql`. It answers one line. Then delete the query from the editor: it holds no password, but running it again makes a new one and locks the workflow out.
3. **GitHub**, this repository, Settings, Environments, `demo` (make it if it is not there), **Add environment secret**: save that line as `CRM_DEMO_DB`.
4. Run the workflow **Demo database**. It applies the migrations, makes that user the owner and fills in made-up data. From then on it runs by itself when a merge to `main` has new migrations.
5. Only after that has passed, **Supabase**, API settings, Exposed schemas: **add** `crm_api` and keep everything that is there. (Before the schema exists, this stops the API of the whole project.)
6. The version on this database asks for a sign-in, so it does not replace the open one: the **Demo site** workflow gets a second build with this project's address and publishable key, under its own path. Not built yet.

Bots cannot connect to this copy yet, and nobody can finish signing in: that needs the edge functions `crm` and `crm-key`, which only someone with rights to the whole project can deploy.

## Later: switch it to the real CRM

Waits for the owner's choice of database project (see Open in [PLAN.md](PLAN.md)), and for the lock and restore tests.

1. Create or choose the project. Its admin runs `supabase/roles.sql` once; `DATABASE_URL=... scripts/apply.sh` then applies the migrations. Never `supabase db push`. Deploy the edge functions `crm` and `crm-key`.
2. Only after step 1, add `crm_api` to the exposed schemas. If the schema does not exist yet, the project's whole API stops with error 503 (reported by the Quorumplane side). For the same reason, take it off the list before you ever drop it.
   - **Our own project:** also turn sign-ups off, set the site address, and expose nothing else we do not use.
   - **A project shared with another app:** keep everything already on the list. Sign-ups, the site address, keys and all other settings belong to that app; ask its owner.
3. Add the owner's login and make it the owner (README).
4. In Cloudflare: the `crm` Worker, Settings, Build, build variables. Change `CRM_SITE` to the project address and the publishable key with a space between them, then publish it with a release. The four steps above come first.
5. Open the address in a private tab: only the sign-in form should show.
6. The owner signs in and does the key setup at that address, before any contact goes in: [SIGN-IN.md](SIGN-IN.md).

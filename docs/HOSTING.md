# Hosting

The site is files only, served by Cloudflare Workers from this repository, the same way as the owner's Quorumplane app. Cloudflare rebuilds it whenever `main` changes. One build variable, `CRM_SITE`, says what it shows:

| `CRM_SITE` | The address shows |
|---|---|
| `demo` | The CRM with made-up data. No database; a reload starts over. Anyone with the address can open it |
| `https://<project ref>.supabase.co sb_publishable_...` | The real CRM, behind its sign-in |

Both values are public. A secret key is refused by the build.

## Now: put the address up with made-up data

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

## Later: switch it to the real CRM

Waits for the owner's choice of database project (see Open in [PLAN.md](PLAN.md)), and for the lock and restore tests.

1. Create or choose the project. Its admin runs `supabase/roles.sql` once; `DATABASE_URL=... scripts/apply.sh` then applies the migrations. Never `supabase db push`. Deploy the edge function `crm`.
2. In its settings: expose only the `crm_api` schema, turn sign-ups off, turn the authenticator app on, and set the site address to the CRM's address.
3. Add the owner's login and make it the owner (README).
4. In Cloudflare: the `crm` Worker, Settings, Build, build variables. Change `CRM_SITE` to the project address and the publishable key with a space between them, then start a new build.
5. Open the address in a private tab: only the sign-in form should show.

## Not tried yet

The build and its headers pass our tests with Cloudflare's own local server. The dashboard steps come from [Cloudflare's documentation](https://developers.cloudflare.com/workers/ci-cd/builds/) on 2026-12-26 and have not been walked through for this repository.

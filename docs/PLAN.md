# Plan

Updated 2026-12-26. The full plan with later phases lives in the owner's plan document; this is the part that steers the code.

## Decisions

- Built from scratch in our own code, under the Unlicense. It replaces the version on Atomic CRM (pull request 1).
- For one person first. More users and sign-ups come after the core works.
- AI first: bots fill in contacts, companies, fields, pipelines, tasks and links. The owner calls, takes notes and reads the activity feed, and can edit everything by hand.
- HubSpot's core functions in our own design. Some GoHighLevel features later.
- Everyday bot changes save at once, with a log and undo, single new people and companies included. Deleting, merging, sending, changing Google Contacts and big batches of new contacts wait for the owner.
- The database can be shared with the owner's other apps. Everything here lives in the schemas `crm` and `crm_api`, owned by the role `crm_migrator`, which can reach nothing else. `scripts/apply.sh` applies our migrations and keeps its own list.
- It must work on the owner's iPhone in Lockdown Mode, which turns off many browser features. No web push then: reminders need another route.
- Its address is a subdomain of the owner's own, on Cloudflare Workers like Quorumplane's app. Steps: [HOSTING.md](HOSTING.md). It can show the made-up version before the database is chosen.
- Basic design now. The design pass comes after the owner has used it.

## Where we differ from the spec, and why

- **Email does not have to be unique.** Families share addresses, and many contacts have none. Records have their own id; a matching email or phone gives a warning, and bots update the match instead of adding a second one.
- **Deleting is archiving.** It can be undone. An id that was merged away leads to the record it became.
- **An import takes at most 2,000 rows.** It is one change, so it can be checked, approved and undone as one, and it must finish in the 30 seconds a shared database allows.
- **Events are asked for, not pushed.** Webhooks come with hosting.

## Done

Spec sections 2 to 5, and the bot connection from section 1: records, custom fields, links with a primary, permanent timeline, tables with filters and saved views, record pages, tasks, deals board, dashboard with reports, import from CSV with column matching and a check before saving, segments (fixed and self-updating), review with edit, approve, reject and undo, settings, sign-in with a second step.

## Next

1. Everything bots added, on the Today screen: open it, look, undo, or send a suggested change back that the bot can read. And a guard that stops a bot stuck in a loop (repeats, near-identical records, error text as data) and says why. Asked for by the owner on 2026-12-26.
2. Hosting, backups and restore, then a read-only Google Contacts copy, then sync both ways. **Needs the owner:** which hosting, any cost, and a Google Cloud project once there is an address.
3. Email and calendar: templates, sequences, tracking, booking pages.
4. Workflows with triggers, delays and branches; webhooks.
5. More people: invitations, roles, teams.

No real contacts go in before hosting has passed its lock test and a restore test.

## Open

- Where the real database lives: shared with Quorumplane or separate, and whether sign-in is shared. The owner decides. Until then the plan is Quorumplane's free demo project, with made-up data only; nothing is applied there before the owner confirms.

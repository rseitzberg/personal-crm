# Plan

Updated 2026-12-31. The full plan with later phases lives in the owner's plan document; this is the part that steers the code.

## Decisions

- **The live version waits; features come first** (2026-12-31). No paid database and no hosting work for now. The demo looks good enough for the moment, so the next work is more of the features list.
- The name is **Quorumplane CRM** (2026-12-27). Quorumplane manages the bots, and apps like this one are built to pair with it. Only the name people see changed: the repository, Workers, schemas, settings and address keep theirs.
- Built from scratch in our own code, under the Unlicense. It replaces the version on Atomic CRM (pull request 1).
- For one person first. More users and sign-ups come after the core works.
- AI first: bots fill in contacts, companies, fields, pipelines, tasks and links. The owner calls, takes notes and reads the activity feed, and can edit everything by hand.
- HubSpot's core functions in our own design. Some GoHighLevel features later.
- Everyday bot changes save at once, with a log and undo, single new people and companies included. Deleting, merging, sending, changing Google Contacts and big batches of new contacts wait for the owner.
- The guard's limits (3 repeats, 4 near-identical, 10 edits of one record, 20 refusals) are our choice; the owner gave none.
- The database can be shared with the owner's other apps. Everything here lives in the schemas `crm` and `crm_api`, owned by the role `crm_migrator`, which can reach nothing else. `scripts/apply.sh` applies our migrations and keeps its own list.
- It must work in browsers with strict security settings, which turn off many features. No web push then: reminders need another route.
- The demo is on GitHub Pages. The owner's own copy gets a subdomain of theirs, on Cloudflare Workers like Quorumplane's app, and shows the made-up version until it is ready. Steps: [HOSTING.md](HOSTING.md).
- One set of code, two copies: a demo with made-up data, and the owner's real CRM. Changes reach the demo when they are merged. The real one changes only by a release the owner makes. See [HOSTING.md](HOSTING.md).
- **Signing in: a password, then a security key with its PIN**, checked by our own function, the way Quorumplane does it (2026-12-27). It replaces the authenticator app. The CRM has its own accounts, so its keys are added in the CRM, also when Quorumplane already knows them. The open demo has no sign-in. See [SIGN-IN.md](SIGN-IN.md).
- All the functions come first. The design pass (names, layout, what goes where) comes after the owner has used it.
- It is for personal and business relationships alike. What a deal, contact, company or task is called can be changed in Settings; tables and the bot connection keep the plain names, so renaming breaks nothing.

## Where we differ from the spec, and why

- **Details to check** (our choice of rules). A person or company is on the list when their details were not confirmed for 365 days (a setting), or when there is no way to reach them: no email or phone, or for a company no phone or website. "Still right" confirms them, and so does writing down a new email, phone or address. A merge does not. A bot may confirm what it has checked; like its other detail changes, that is logged and can be undone.
- **Email does not have to be unique.** Families share addresses, and many contacts have none. Records have their own id; a matching email or phone gives a warning, and bots update the match instead of adding a second one.
- **Deleting is archiving.** It can be undone. An id that was merged away leads to the record it became.
- **An import takes at most 2,000 rows.** It is one change, so it can be checked, approved and undone as one, and it must finish in the 30 seconds a shared database allows.
- **A bot can prepare a workflow, not start it.** Starting one is a standing permission, so it always waits for the owner.
- **The CRM sends no email yet.** Approving an email fixes who gets it and the exact text for each person. It opens in the owner's mail app, and a tap puts it on the timeline. Emails are plain text for now.
- **"No group emails" is a field on a contact.** It keeps someone out of emails to more than one person, not out of an email to just them.
- **A meeting is a task of the type meeting**, with a length and a place. So it shows in Tasks, on the timeline and to bots without a second system. A booking page checks for clashes with meetings in the CRM only, until there is calendar sync. "Add to Google Calendar" opens a filled-in event for the owner or the visitor to save.
- **A saved file holds what is on screen:** the name and the columns shown, for the records ticked or else all that the list matches. Contact cards are vCard 3.0, the version read most widely. Importing a card leaves out its photo, and keeps a birthday without a year as a note.
- **The CRM does not place or record calls yet.** The call button opens the phone, the owner records there and pastes the transcript. It dials from the phone's own number; "Call from" only notes the choice. Words to listen for are matched in that text, and cue cards are read by the owner.
- **Bots collect call results; nothing is pushed to them yet.**
- **A booking page is the one thing the public can reach.** Only the owner opens one. It shows free times, never what fills the others. A visitor changes nothing about someone already in the CRM, and there is a limit of 20 bookings an hour and 3 coming up for one email address.
- **No confirmation or reminder emails for bookings** until the CRM can send.
- **Waiting steps need someone there.** They run while the CRM is open or when a bot connects, until hosting brings a timer.
- **Events are asked for, not pushed.** Webhooks come with hosting.

## Done

Spec sections 2 to 5, workflows (section 7, except sending and webhooks), and the bot connection from section 1: records, custom fields, links with a primary, permanent timeline, tables with filters and saved views, record pages, tasks, deals board, dashboard with reports, import from CSV and from vCard contact cards with column matching and a check before saving, saving a list to CSV or vCard, segments (fixed and self-updating), review with edit, approve, reject and undo, settings, sign-in with a password and security keys (tested with virtual keys, not yet on a hosted project), one Activity page with everything that happened with everyone (calls, texts, social media messages, emails, notes, meetings, finished tasks), news on Home about everything bots saved (look, undo, send back), a guard that stops a bot stuck in a loop, workflows with triggers, waits, branches and hand-offs to a bot, changeable names, and email templates and drafts (section 6) to one person or many, with a preview for each person and the owner's approval. The owner sends them from their own mail app. Meetings and booking pages work too (also section 6, except calendar sync and reminders). For the personal side: how people are related, birthdays, and how often to be in touch, shown on Home. A list of details to check, with "Still right" on it and on each record, which bots can read too. Calls: a list with set times and a queue, a call screen with a choice of which number the call is from, consent, cue cards, questions and words to listen for, a pasted transcript, and reports to the bots that asked for the call or follow the person, company or deal.

## Next

Proposed while the live version waits: pinned favorites. After that, or when the owner says:

1. Hosting, backups and restore, then a read-only Google Contacts copy, then sync both ways. **Needs the owner:** which hosting, any cost, and a Google Cloud project once there is an address.
2. Sending email from the CRM, scheduled sending, sequences and tracking, then email and calendar sync. **Needs the owner:** which sending service, and its cost.
3. A timer for waiting workflow steps, and webhooks. Both come with hosting.
   Calls go further then too: waking the bot that asked (through Quorumplane), our own calling line so recording starts and stops in the CRM, transcripts that arrive by themselves, then live text and cues during the call. **Needs the owner:** the calling service and its cost.
4. Texts and social media messages that arrive by themselves. Today the owner or a bot writes them down. Each source needs its own connection, and some cost money, so the owner picks which.
5. A message to the owner when a key is added or removed or the emergency key is used. Until the CRM can send, Settings, Security lists it.
6. More people: invitations, roles, teams.

**To think about, from the owner:** what else a CRM for both personal and business life needs. Built so far: changeable names, birthdays, how people are related, and "keep in touch every so often", other dates that matter (once or every year), and pipelines that are not sales, such as home projects, with their own word for what is in them.

No real contacts go in before hosting has passed its lock test and a restore test.

## Open

- Where the real database lives: shared with Quorumplane or separate, and whether sign-in is shared. The owner decides. Until then we use Quorumplane's free demo project, with made-up data only. The owner confirmed this on 2026-12-26; the setup steps are in [HOSTING.md](HOSTING.md).

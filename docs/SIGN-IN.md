# Signing in

A password, then a security key with its PIN (or face or fingerprint). The password alone never opens a record: not in the app, and not straight against the database. The open demo has no sign-in.

## Setting it up, by the owner

At the CRM's final address, because keys belong to a domain:

1. Sign in with the password. The CRM shows "Set up your sign-in" and nothing else until this is done.
2. **Address.** The key domain and the full address. With the main domain (`example.com`) as key domain, the keys keep working if the CRM moves from `crm.example.com` to another address on that domain. Once there are keys, the key domain is fixed.
3. **Keys.** Add at least two, each with a name, and test each one. Keep one somewhere safe.
4. **Emergency key.** Make it, write it down, and type it in once to test it. It is shown once.
5. Tick each key as yours and tap **Require password and key**.

Later changes are in Settings, Security. Both the domain and the address are settings in the database. They are not in this repository, and neither is anything about the keys.

## How it works

It follows Quorumplane's own key check, because a hosted Supabase refuses security keys as its own second step.

- After the password, the app asks the function `crm-key` for a challenge. It works once, for two minutes, and only for that session.
- The key signs it. `crm-key` checks the signature, the address, the domain, the challenge and that the PIN was used, with [SimpleWebAuthn](https://github.com/MasterKale/SimpleWebAuthn). A key whose counter does not go up counts as a copy and is refused.
- The database then marks that one session. `crm.is_owner()`, which every call goes through, needs the mark. Only `crm-key` can set it.
- After the setup, adding or removing keys also takes a session that showed a key. Removing a key locks the sessions it opened, and the last key can't be removed.

**The emergency key** lets one session in after the password, then it is used up. It also works when `crm-key` is down. Only a salted hash is kept. Five wrong tries lock it for an hour, and someone who has the password can cause that lock.

## If everything is lost

In the Supabase dashboard, SQL editor. It closes the CRM until the setup is done again:

```sql
set role crm_migrator;
delete from crm.keys where user_id = '<user id>';
update crm.owners set keys_on_at = null where user_id = '<user id>';
```

Then change the password and set up again right away: until step 5 is done, the password is all that protects the setup.

## Good to know

- Someone with the password could add a key of their own while the setup is not finished. That is why step 5 asks which keys are yours, and why no contacts go in before it.
- A session that showed a key stays open until you sign out, as in Quorumplane. Sign out on a device you no longer use.
- What kind of key it is, is not checked. A phone's or computer's built-in key works too.
- On the same Supabase project as Quorumplane, our function has its own name (`crm-key`), so it does not replace theirs (`key`).

Tests: `tests/keys.test.ts` for the database, and `scripts/test-stack.mjs` for the real function, with keys made of code that also try to cheat, and the screens.

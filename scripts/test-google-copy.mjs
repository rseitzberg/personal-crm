// The whole Google copy on the local database: sign in, connect, copy, change,
// expire, revoke, disconnect. Uses the made-up Google.
// Needs an empty local database (npx supabase db reset).
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { createOwner } from "./create-owner.mjs";
import { createFakeGoogle } from "./fake-google.mjs";
import { getLocalSupabase } from "./local-supabase.mjs";

const { url, publishableKey, secretKey } = getLocalSupabase();
const { server, state } = createFakeGoogle();
await new Promise((resolve) => server.listen(4010, "0.0.0.0", resolve));

const options = { auth: { persistSession: false } };
const owner = createClient(url, publishableKey, options);
const visitor = createClient(url, publishableKey, options);
const google = async (client, action) => {
  const { data, error } = await client.functions.invoke("google_contacts", {
    body: { action },
  });
  return error
    ? { status: error.context.status, ...(await error.context.json()) }
    : data;
};
const count = async (table) =>
  (await owner.from(table).select("id", { count: "exact", head: true })).count;
const ok = (message) => console.log(`ok   ${message}`);

try {
  const signUp = await visitor.auth.signUp({
    email: "stranger@example.com",
    password: "made-up-password",
  });
  assert.ok(signUp.error);
  ok("a stranger cannot sign up on an empty CRM");

  const login = { email: "owner@example.com", password: "made-up-password" };
  await createOwner({ url, secretKey, ...login });
  await assert.rejects(createOwner({ url, secretKey, ...login }));
  assert.equal((await owner.auth.signInWithPassword(login)).error, null);
  ok("the owner can sign in, and there is only one owner");

  for (const action of ["connect", "sync", "disconnect"]) {
    assert.equal((await google(visitor, action)).status, 401);
  }
  ok("a signed-out request can do nothing with Google");

  assert.equal((await google(owner, "sync")).code, "google_not_connected");
  const { url: consentUrl } = await google(owner, "connect");
  const callback = (
    await fetch(consentUrl, { redirect: "manual" })
  ).headers.get("location");
  const forged = new URL(callback);
  forged.searchParams.set("state", "forged");
  const outcome = async (address) =>
    (await fetch(address, { redirect: "manual" })).headers.get("location");
  assert.match(await outcome(forged), /google=failed$/);
  assert.match(await outcome(callback), /google=connected$/);
  assert.match(await outcome(callback), /google=failed$/);
  assert.deepEqual(state.requestedScopes, [
    "https://www.googleapis.com/auth/contacts.readonly",
  ]);
  ok(
    "connecting works once, not with a forged answer, and asks for read-only access",
  );

  assert.equal((await google(owner, "sync")).created, 60);
  assert.equal(await count("contacts"), 60);
  assert.equal(await count("google_contact_groups"), 4);
  ok("the first copy brings everyone, over several pages");

  const person = state.people[0];
  state.changed = [
    {
      ...person,
      etag: "changed",
      names: [{ givenName: "Renamed", familyName: "Person" }],
    },
    { resourceName: state.people[1].resourceName, metadata: { deleted: true } },
  ];
  const update = await google(owner, "sync");
  assert.equal(update.full, false);
  assert.equal(update.updated, 1);
  assert.equal(update.deleted_in_google, 1);
  assert.equal(await count("contacts"), 60);
  ok(
    "a later copy brings only changes, and a deletion in Google deletes nothing here",
  );

  state.expireSyncTokens = true;
  state.people = state.people.slice(0, 1).concat(state.people.slice(2));
  const recovered = await google(owner, "sync");
  assert.equal(recovered.full, true);
  assert.equal(recovered.created, 0);
  ok("an expired sync token leads to a full copy, without repeats");

  state.revoked = true;
  assert.equal((await google(owner, "sync")).code, "google_reconnect");
  const { data: account } = await owner
    .from("google_accounts")
    .select("status")
    .single();
  assert.equal(account.status, "needs_reconnect");
  ok("a revoked sign-in asks to connect again");

  await google(owner, "disconnect");
  assert.equal((await google(owner, "sync")).code, "google_not_connected");
  assert.equal(await count("contacts"), 60);
  ok("disconnecting keeps the contacts");

  assert.equal(state.writes, 0);
  ok("nothing was ever written to Google");
} finally {
  server.close();
}

// Fills the empty local database with made-up data, through the same steps the
// real CRM uses: an owner account, then a copy from the made-up Google.
//
//   npx supabase start && node scripts/load-demo-data.mjs
//
// Sign in with owner@example.com / made-up-password.
import { createClient } from "@supabase/supabase-js";
import { createOwner } from "./create-owner.mjs";
import { createFakeGoogle } from "./fake-google.mjs";
import { getLocalSupabase } from "./local-supabase.mjs";

const email = "owner@example.com";
const password = "made-up-password";
const { url, publishableKey, secretKey } = getLocalSupabase();

const { server } = createFakeGoogle();
await new Promise((resolve) => server.listen(4010, "0.0.0.0", resolve));
try {
  await createOwner({
    url,
    secretKey,
    email,
    password,
    firstName: "Sam",
    lastName: "Owner",
  });
  const supabase = createClient(url, publishableKey, {
    auth: { persistSession: false },
  });
  const check = ({ data, error }) => {
    if (error) throw error;
    return data;
  };
  check(await supabase.auth.signInWithPassword({ email, password }));
  const google = async (action) =>
    check(
      await supabase.functions.invoke("google_contacts", { body: { action } }),
    );
  const { url: consentUrl } = await google("connect");
  const consent = await fetch(consentUrl, { redirect: "manual" });
  await fetch(consent.headers.get("location"), { redirect: "manual" });
  const result = await google("sync");

  const contacts = check(
    await supabase
      .from("contacts")
      .select("id, first_name")
      .order("id")
      .limit(12),
  );
  const day = 24 * 60 * 60 * 1000;
  check(
    await supabase.from("contact_notes").insert(
      contacts.slice(0, 8).map(({ id, first_name }, i) => ({
        contact_id: id,
        text: [
          `Caught up with ${first_name} over coffee.`,
          `${first_name} asked for the name of a good plumber.`,
          `Called ${first_name}. No answer, left a voicemail.`,
        ][i % 3],
        date: new Date(Date.now() - (i + 1) * day).toISOString(),
        status: ["warm", "hot", "cold"][i % 3],
      })),
    ),
  );
  check(
    await supabase.from("tasks").insert(
      contacts.slice(4).map(({ id, first_name }, i) => ({
        contact_id: id,
        type: i % 2 ? "email" : "call",
        text:
          i % 2 ? `Send ${first_name} the photos` : `Call ${first_name} back`,
        due_date: new Date(Date.now() + (i - 1) * day).toISOString(),
      })),
    ),
  );
  console.log(
    `Loaded ${result.created} made-up contacts. Sign in with ${email} / ${password}`,
  );
} finally {
  server.close();
}

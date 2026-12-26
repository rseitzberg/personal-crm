// Creates the first account, the owner's. Nobody can sign up on their own.
//
//   SUPABASE_URL=... SUPABASE_SECRET_KEY=... OWNER_EMAIL=... \
//   OWNER_FIRST_NAME=... OWNER_LAST_NAME=... node scripts/create-owner.mjs
//
// The owner sets a password through "Forgot your password?" on the sign-in
// page. For a local database, OWNER_PASSWORD can set one right away.
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

export async function createOwner({
  url,
  secretKey,
  email,
  password,
  firstName,
  lastName,
}) {
  const supabase = createClient(url, secretKey, {
    auth: { persistSession: false },
  });
  const { count, error: countError } = await supabase
    .from("sales")
    .select("id", { count: "exact", head: true });
  if (countError) throw countError;
  if (count > 0) throw new Error("This CRM already has an owner");

  const id = crypto.randomUUID();
  const { error: invitationError } = await supabase
    .from("user_invitations")
    .insert({ user_id: id });
  if (invitationError) throw invitationError;

  const { error } = await supabase.auth.admin.createUser({
    id,
    email,
    password,
    email_confirm: true,
    user_metadata: { first_name: firstName, last_name: lastName },
  });
  if (error) {
    await supabase.from("user_invitations").delete().eq("user_id", id);
    throw error;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {
    SUPABASE_URL,
    SUPABASE_SECRET_KEY,
    OWNER_EMAIL,
    OWNER_PASSWORD,
    OWNER_FIRST_NAME,
    OWNER_LAST_NAME,
  } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !OWNER_EMAIL) {
    console.error("Set SUPABASE_URL, SUPABASE_SECRET_KEY and OWNER_EMAIL");
    process.exit(1);
  }
  await createOwner({
    url: SUPABASE_URL,
    secretKey: SUPABASE_SECRET_KEY,
    email: OWNER_EMAIL,
    password: OWNER_PASSWORD,
    firstName: OWNER_FIRST_NAME,
    lastName: OWNER_LAST_NAME,
  });
  console.log("Owner account created.");
}

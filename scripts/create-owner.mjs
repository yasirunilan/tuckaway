// Creates one account, with no password, on the Supabase project named by the
// environment. It makes the accounts nobody makes on the sign-in page: the
// deployer's own, the review account (USE-110), and one the deployer makes for
// someone they invite before sign-ups open (README, "Making an account for
// someone else"). While sign-ups are open (USE-106) everyone else makes their
// own, which also records that they agreed to the terms; this records only the
// account. The cap on accounts and the sign-up switch don't hold it back.
//
// This is an operator tool, one of CLAUDE.md rule 2's exceptions. It holds the
// secret key, so it is run by hand from a terminal on the deployer's own
// computer and must never be imported by the app. It calls only the
// account-administration API, for the one account it creates, and touches no
// tables.
//
//   pnpm owner:create someone@example.com

import { createClient } from "@supabase/supabase-js";

function fail(message) {
  console.error(message);
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length !== 1) fail("Usage: pnpm owner:create <email address>");

const email = args[0].trim().toLowerCase();
if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("That is not an email address.");

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const secretKey = process.env.SUPABASE_SECRET_KEY;
if (!url || !secretKey) {
  fail("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY in the environment first. See the README.");
}

let host;
try {
  host = new URL(url).host;
} catch {
  fail("NEXT_PUBLIC_SUPABASE_URL is not a valid address.");
}
// Shown so a deployer sees which project is about to change. The key is never printed.
console.log(`Creating an account on ${host}`);

const supabase = createClient(url, secretKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

// An invitation is used because it is the one way the account API makes an
// account with no password at all: createUser() stores the hash of a random
// one. generateLink() sends no email. The invitation it returns is discarded
// here and stops working when the account is confirmed just below.
const invited = await supabase.auth.admin.generateLink({ type: "invite", email });

if (invited.error) {
  if (invited.error.code === "email_exists") {
    console.log("An account with this address already exists. Nothing was changed.");
    process.exit(0);
  }
  // The code only: the full error can repeat request details.
  fail(`The account was not created (${invited.error.code ?? invited.error.status ?? "unknown error"}).`);
}

const id = invited.data.user.id;
const confirmed = await supabase.auth.admin.updateUserById(id, { email_confirm: true });

if (confirmed.error) {
  // Do not leave a half-made account with a live invitation behind.
  const removed = await supabase.auth.admin.deleteUser(id);
  fail(
    removed.error
      ? `Account ${id} was created but could not be confirmed or removed. Delete it in the Supabase dashboard and run this again.`
      : `The account was not created (${confirmed.error.code ?? confirmed.error.status ?? "unknown error"}).`,
  );
}

console.log(`Created account ${id}`);

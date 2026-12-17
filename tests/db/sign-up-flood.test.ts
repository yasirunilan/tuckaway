import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, describe, expect, inject, it } from "vitest";

import { createAccount, deleteAccount } from "./helpers";
import { mailAfter, waitForMail } from "./mail";

// USE-103, "Done when" 3 and threats 229 and 230: a flood of direct code
// requests for new addresses, as a script holding the public key would send
// them, makes no account and sends no email, and the owner can still sign in
// with a code straight after. The sign-in service's own sign-ups stay off for
// good (decision 135), so no direct request can make an account, whatever it
// asks; the app's create-account step is the one way in, behind its own
// security check (src/lib/auth/bot-check.ts, tests/built/sign-up.test.ts).
//
// The local stack's CAPTCHA is off, so this is the floor that holds before
// the owner turns it on, and after. Its limit on code requests per address is
// the service's 30 in 5 minutes (supabase/config.toml), and the suite sends
// its requests from one address, so this file sends 11 in all.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const created: string[] = [];

const FLOOD = 10;

/** A direct POST to the service's code call, as a script would send it: the public key, no page, `create_user` asked for. */
function direct(email: string, createUser: boolean) {
  return fetch(`${local.url}/auth/v1/otp`, {
    method: "POST",
    headers: { apikey: local.anonKey, "content-type": "application/json" },
    body: JSON.stringify({ email, create_user: createUser }),
  });
}

afterAll(async () => {
  for (const id of created) await deleteAccount(id);
  await sql.end();
});

describe("a flood of direct code requests for new addresses", () => {
  it("makes no account and sends no email, and the owner's code arrives and signs in straight after", async () => {
    const owner = `flood-owner-${randomUUID()}@example.com`;
    created.push(await createAccount(owner));
    const strangers = Array.from({ length: FLOOD }, () => `flood-new-${randomUUID()}@example.com`);

    const replies = await Promise.all(strangers.map((email) => direct(email, true)));
    for (const reply of replies) {
      expect(reply.ok).toBe(false);
      await reply.body?.cancel();
    }
    expect(await sql`select id from auth.users where email in ${sql(strangers)}`).toEqual([]);
    for (const email of strangers.slice(0, 3)) expect(await mailAfter(email, email === strangers[0] ? 1_000 : 0)).toEqual([]);

    // The owner, from the same network address, straight after.
    const asked = await direct(owner, false);
    expect(asked.status).toBe(200);
    const [mail] = await waitForMail(owner);
    const code = mail.text.match(/\b\d{10}\b/)?.[0];
    expect(code).toBeDefined();
    const verified = await fetch(`${local.url}/auth/v1/verify`, {
      method: "POST",
      headers: { apikey: local.anonKey, "content-type": "application/json" },
      body: JSON.stringify({ email: owner, token: code, type: "email" }),
    });
    expect(verified.status).toBe(200);
    const session = (await verified.json()) as { user?: { email?: string }; access_token?: string };
    expect(session.user?.email).toBe(owner);
    expect(typeof session.access_token).toBe("string");
  });
});

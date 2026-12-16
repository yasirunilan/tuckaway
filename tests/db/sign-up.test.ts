import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { makeSignUpAccount, SIGN_UP_MARKER, TERMS_RECORD } from "@/lib/auth/sign-up";
import { readSignUpSettings, type SignUpSettings } from "@/lib/auth/sign-up-settings";
import { SIGN_UP_HOLD_MS } from "@/lib/auth/sign-up-state";

import { admin, anon, createAccount, createUserWithData, deleteAccount, deleteUser, parkQueuedJobs, signInWithCode, type TestUser } from "./helpers";
import { mailAfter, waitForMail } from "./mail";
import { totp } from "./totp";

// Creating an account from the sign-in page (USE-106, threats 37 and 226 to
// 228). The sign-up module is called the way the create-account step's
// server function calls it: through runSignUp, with the real sign_up_state()
// asked as a visitor and the real module holding the service key. The
// browser's code request is the real one too, and its email arrives in the
// local mailbox.
//
// This file changes the cap on accounts and counts every account on the
// stack, so it runs alone (tests/db/stack-alone.json).

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
const { askSignUpState, noBotCheckYet, runSignUp } = await import("@/lib/auth/sign-up-flow");
const { requestCode } = await import("@/lib/auth/request-code");

const VERSION = "2026-12-01";
const OPEN: SignUpSettings = { open: true, termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy", termsVersion: VERSION };
const SAME_ORIGIN = new Headers({ origin: "http://app.example.test", host: "app.example.test", "sec-fetch-site": "same-origin" });

const made: string[] = [];
let limits: { items_max: number; items_per_day: number; files_bytes_max: string; accounts_max: number };

const address = (name: string) => `${name}-${randomUUID()}@example.com`;

/** The create-account step's server function, as it runs in the app, with `settings` and a record of calls to the module. */
function signUp(email: string, { settings = OPEN, calls = [] as string[], firstStateOpen = false } = {}) {
  const data = new FormData();
  data.set("email", email);
  data.set("agree", "yes");
  data.set("terms", VERSION);
  const lines: string[] = [];
  const started = Date.now();
  return runSignUp(data, {
    headers: async () => SAME_ORIGIN,
    settings: () => settings,
    botCheck: noBotCheckYet,
    signUpState: async () => {
      calls.push("state");
      // A read taken just before another sign-up took the last place.
      if (firstStateOpen && calls.filter((call) => call === "state").length === 1) return "open";
      return askSignUpState();
    },
    makeAccount: async (typed, version) => {
      calls.push("make");
      return makeSignUpAccount(typed, version, admin);
    },
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => void lines.push(line),
  }).then((reply) => ({ reply, ms: Date.now() - started, lines }));
}

async function idOf(email: string): Promise<string | null> {
  const [row] = await sql`select id from auth.users where email = ${email}`;
  if (row) made.push(row.id);
  return row?.id ?? null;
}

/** The account's row as the sign-in service stores it, whole. */
async function rowOf(id: string): Promise<string> {
  const [row] = await sql`select to_jsonb(u) as row from auth.users u where id = ${id}`;
  return JSON.stringify(row.row);
}

const counted = async () => Number((await sql`select private.counted_accounts() as n`)[0].n);
const accounts = async () => Number((await sql`select count(*) as n from auth.users`)[0].n);

async function setAccountsMax(max: number) {
  await sql.unsafe(`create or replace function private.account_limits(out items_max integer, out items_per_day integer, out files_bytes_max bigint, out accounts_max integer)
    returns record language sql stable set search_path = '' as $$ select ${limits.items_max}, ${limits.items_per_day}, ${limits.files_bytes_max}::bigint, ${max} $$`);
}

/** Room for every test that wants sign-ups open. */
const roomForAll = async () => setAccountsMax((await counted()) + 100);

/** Signs in with the emailed code, as a person would: the browser asks for the code, the email arrives. */
async function signInFromMail(email: string): Promise<SupabaseClient> {
  expect(await requestCode(email)).toMatchObject({ step: "code", email });
  const [mail] = await waitForMail(email);
  const code = mail.text.match(/\b\d{10}\b/)?.[0];
  expect(code).toBeDefined();
  const client = createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.verifyOtp({ email, token: code!, type: "email" });
  expect(error).toBeNull();
  expect(data.session).not.toBeNull();
  return client;
}

beforeAll(async () => {
  const [row] = await sql`select items_max, items_per_day, files_bytes_max::text, accounts_max from private.account_limits()`;
  limits = row as typeof limits;
  expect(limits.accounts_max).toBe(30);
});

afterAll(async () => {
  try {
    await setAccountsMax(limits.accounts_max);
    for (const id of made) await deleteAccount(id);
  } finally {
    await sql.end();
  }
});

describe("an account made by the create-account step", () => {
  let owner: TestUser;
  let email: string;
  let id: string;
  let client: SupabaseClient;

  beforeAll(async () => {
    await roomForAll();
    owner = await createUserWithData("signup-owner");
    await parkQueuedJobs(owner);
    email = address("signup-new");
    const { reply } = await signUp(email);
    expect(reply).toEqual({ step: "code", email });
    id = (await idOf(email))!;
    expect(id).not.toBeNull();
  });

  afterAll(async () => {
    await deleteUser(owner);
  });

  it("is confirmed, has no password, carries the terms version, and was sent no email by being made", async () => {
    const [row] = await sql`select email_confirmed_at is not null as confirmed, coalesce(encrypted_password, '') as password, last_sign_in_at,
                                   raw_app_meta_data ->> ${TERMS_RECORD} as terms, raw_user_meta_data ? ${SIGN_UP_MARKER} as marked
                              from auth.users where id = ${id}`;
    expect({ ...row }).toEqual({ confirmed: true, password: "", last_sign_in_at: null, terms: VERSION, marked: true });
    expect(await mailAfter(email, 500)).toEqual([]);
  });

  it("signs in with the emailed code, which marks it claimed", async () => {
    client = await signInFromMail(email);
    const [row] = await sql`select last_sign_in_at is not null as claimed from auth.users where id = ${id}`;
    expect(row.claimed).toBe(true);
    const { data } = await client.auth.getUser();
    expect(data.user?.id).toBe(id);
  });

  it("starts with the same defaults as an account the owner script makes", async () => {
    const scriptEmail = address("signup-script");
    const scriptId = await createAccount(scriptEmail);
    made.push(scriptId);
    const script = await signInWithCode(scriptEmail);
    for (const table of ["user_settings", "account_keys", "items", "usage", "capture_tokens"]) {
      const [row] = await sql.unsafe(`select count(*)::int as n from public.${table} where user_id = $1`, [id]);
      expect(row.n, table).toBe(0);
    }
    const [mine, theirs] = await Promise.all([client.rpc("my_limits"), script.rpc("my_limits")]);
    expect(mine.error).toBeNull();
    expect(mine.data).toEqual(theirs.data);
    const [budget, scriptBudget] = await Promise.all([client.rpc("ai_budget_for_me"), script.rpc("ai_budget_for_me")]);
    expect(budget.error).toBeNull();
    expect(budget.data).toEqual(scriptBudget.data);
  });

  // Rule 1 and threat 8, with a freshly made account on one side.
  const TABLES = ["items", "item_content", "item_embeddings", "capture_tokens", "usage", "user_settings", "imports", "item_deletions", "account_keys"] as const;

  it("sees none of another account's rows in any table, while that account sees its own", async () => {
    for (const table of TABLES) {
      const theirs = await client.from(table).select("user_id");
      expect(theirs.error, table).toBeNull();
      expect(theirs.data, table).toEqual([]);
    }
    // Without this, the line above would pass on an empty database.
    const own = await owner.client.from("items").select("user_id");
    expect(own.data).toHaveLength(2);
    expect((await client.from("items").select("id").eq("id", owner.itemId)).data).toEqual([]);
  });

  it("cannot read, list or change another account's files, nor write in its folder", async () => {
    expect((await owner.client.storage.from("items").download(owner.filePath)).error).toBeNull();
    expect((await client.storage.from("items").download(owner.filePath)).error).not.toBeNull();
    expect((await client.storage.from("items").list(owner.id)).data ?? []).toEqual([]);
    const written = await client.storage.from("items").upload(`${owner.id}/${randomUUID()}.png`, new Uint8Array([1]), { contentType: "image/png" });
    expect(written.error).not.toBeNull();
    expect((await client.storage.from("items").remove([owner.filePath])).data ?? []).toEqual([]);
    expect((await owner.client.storage.from("items").download(owner.filePath)).error).toBeNull();
  });

  it("and is seen by no other account", async () => {
    const saved = await admin.from("items").insert({ user_id: id, kind: "note", user_note: "new account's note" }).select("id").single();
    expect(saved.error).toBeNull();
    // Without this, the check below would pass with nothing to find.
    expect((await client.from("items").select("id")).data).toEqual([{ id: saved.data!.id }]);
    for (const table of TABLES) {
      const seen = await owner.client.from(table).select("user_id").eq("user_id", id);
      expect(seen.data, table).toEqual([]);
    }
  });
});

// Threat 37: "Send code" gives every address the same reply, after the same
// wait, and changes no account it did not make.
describe("the same reply for every address", () => {
  const kinds: Record<string, { email: string; id: string; before: string }> = {};

  beforeAll(async () => {
    await roomForAll();
    for (const name of ["existing", "authenticator", "stopped", "invited"]) {
      const email = address(`signup-${name}`);
      let id: string;
      if (name === "invited") {
        // The dashboard's "Send invitation": made, never confirmed.
        const invited = await admin.auth.admin.generateLink({ type: "invite", email });
        id = invited.data.user!.id;
      } else {
        id = await createAccount(email);
      }
      made.push(id);
      if (name === "authenticator") {
        const user = await signInWithCode(email);
        const enrolled = await user.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
        if (enrolled.error) throw enrolled.error;
        const verified = await user.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
        if (verified.error) throw verified.error;
      }
      if (name === "stopped") await sql`select private.stop_account(${email})`;
      kinds[name] = { email, id, before: await rowOf(id) };
    }
  });

  it("answers a new address and each kind of existing one with the same reply, each after the hold", async () => {
    const fresh = address("signup-fresh");
    const runs = await Promise.all([fresh, ...Object.values(kinds).map((kind) => kind.email)].map((email) => signUp(email)));
    await idOf(fresh);
    for (const [index, { reply, ms }] of runs.entries()) {
      const email = index === 0 ? fresh : Object.values(kinds)[index - 1].email;
      expect(reply).toEqual({ step: "code", email });
      expect(ms).toBeGreaterThanOrEqual(SIGN_UP_HOLD_MS - 5);
    }
  });

  it("takes as long for a new address as for one with an account (timing)", async () => {
    // One at a time, so neither waits on the other. Both are held to the
    // same floor; what is left is noise, well under the hold.
    const times: Record<"new" | "existing", number[]> = { new: [], existing: [] };
    for (let round = 0; round < 3; round += 1) {
      const fresh = address("signup-timing");
      const a = await signUp(fresh);
      await idOf(fresh);
      const b = await signUp(kinds.existing.email);
      expect(a.reply).toEqual({ step: "code", email: fresh });
      expect(b.reply).toEqual({ step: "code", email: kinds.existing.email });
      times.new.push(a.ms);
      times.existing.push(b.ms);
    }
    const median = (values: number[]) => [...values].sort((x, y) => x - y)[1];
    for (const ms of [...times.new, ...times.existing]) expect(ms).toBeGreaterThanOrEqual(SIGN_UP_HOLD_MS - 5);
    expect(Math.abs(median(times.new) - median(times.existing))).toBeLessThan(250);
  });

  it("changed no existing account, byte for byte, and made none for them", async () => {
    for (const [name, kind] of Object.entries(kinds)) {
      expect(await rowOf(kind.id), name).toBe(kind.before);
      const [row] = await sql`select count(*)::int as n from auth.users where email = ${kind.email}`;
      expect(row.n, name).toBe(1);
    }
  });

  it("then gets the same answer from the sign-in service for a code: new, existing, with an authenticator, stopped", async () => {
    const fresh = address("signup-code");
    expect((await signUp(fresh)).reply).toEqual({ step: "code", email: fresh });
    await idOf(fresh);
    // Signing in to set up the authenticator sent a code moments ago; within
    // the minute every address is refused alike, so that time is moved back.
    await sql`update auth.users set recovery_sent_at = now() - interval '2 minutes' where id = ${kinds.authenticator.id}`;
    const statuses: Record<string, number> = {};
    for (const [name, email] of [["new", fresh], ["existing", kinds.existing.email], ["authenticator", kinds.authenticator.email], ["stopped", kinds.stopped.email]]) {
      const response = await fetch(`${local.url}/auth/v1/otp`, {
        method: "POST",
        headers: { apikey: local.anonKey, "content-type": "application/json" },
        body: JSON.stringify({ email, create_user: false }),
      });
      statuses[name] = response.status;
    }
    expect(statuses).toEqual({ new: 200, existing: 200, authenticator: 200, stopped: 200 });
  });
});

describe("closed and full", () => {
  it.each([undefined, "", "on", " open", "OPEN"])("with SIGN_UPS=%j, makes nothing and asks nothing", async (value) => {
    await roomForAll();
    const settings = readSignUpSettings({ SIGN_UPS: value, TERMS_URL: OPEN.termsUrl, PRIVACY_URL: OPEN.privacyUrl, TERMS_VERSION: VERSION });
    const email = address("signup-closed");
    const before = await accounts();
    const calls: string[] = [];
    const { reply, ms } = await signUp(email, { settings, calls });
    expect(reply).toEqual({ step: "refused", reason: "closed" });
    expect(calls).toEqual([]);
    expect(ms).toBeLessThan(SIGN_UP_HOLD_MS);
    expect(await accounts()).toBe(before);
    expect(await idOf(email)).toBeNull();
  });

  it("answers full for every address when the counted accounts reach accounts_max, and closed at 0", async () => {
    const existing = address("signup-full-existing");
    made.push(await createAccount(existing));
    await setAccountsMax(await counted());
    for (const email of [address("signup-full"), existing]) {
      const calls: string[] = [];
      const { reply } = await signUp(email, { calls });
      expect(reply).toEqual({ step: "refused", reason: "full" });
      expect(calls).toEqual(["state"]);
    }
    expect((await anon.rpc("sign_up_state")).data).toBe("full");
    await setAccountsMax(0);
    expect((await signUp(address("signup-zero"))).reply).toEqual({ step: "refused", reason: "closed" });
    expect((await anon.rpc("sign_up_state")).data).toBe("closed");
    await roomForAll();
    expect((await anon.rpc("sign_up_state")).data).toBe("open");
  });

  it("makes exactly one account from two sign-ups at once with one place left, and the script still makes one at the limit", async () => {
    await setAccountsMax((await counted()) + 1);
    const [one, two] = [address("signup-race-a"), address("signup-race-b")];
    const before = await accounts();
    // The module itself, both at once: each finds room, and the trigger decides.
    const outcomes = await Promise.all([one, two].map((email) => makeSignUpAccount(email, VERSION, admin)));
    await Promise.all([idOf(one), idOf(two)]);
    expect(outcomes.sort()).toEqual(["created", "failed"]);
    expect(await accounts()).toBe(before + 1);
    expect((await anon.rpc("sign_up_state")).data).toBe("full");
    // The deployer's script carries no marker, so the cap does not stop it.
    made.push(await createAccount(address("signup-script-at-limit")));
    expect(await accounts()).toBe(before + 2);
  });

  it("answers full, after the hold, when the last place went after room was checked", async () => {
    await setAccountsMax(await counted());
    const email = address("signup-late");
    const before = await accounts();
    const calls: string[] = [];
    const { reply, ms } = await signUp(email, { calls, firstStateOpen: true });
    // The trigger refused the account; the second read says why.
    expect(reply).toEqual({ step: "refused", reason: "full" });
    expect(calls).toEqual(["state", "make", "state"]);
    expect(ms).toBeGreaterThanOrEqual(SIGN_UP_HOLD_MS - 5);
    expect(await accounts()).toBe(before);
    expect(await idOf(email)).toBeNull();
  });
});

// Threat 228: the scheduled run removes only sign-ups nobody claimed.
describe("sign-ups nobody claimed", () => {
  const age = (id: string, minutes: number) => sql`update auth.users set created_at = now() - make_interval(mins => ${minutes}) where id = ${id}`;
  const ids: Record<string, string> = {};
  let bystander: TestUser;
  let bystanderBefore: string;

  beforeAll(async () => {
    await roomForAll();
    bystander = await createUserWithData("signup-bystander");
    await parkQueuedJobs(bystander);
    bystanderBefore = await rowOf(bystander.id);
    for (const name of ["old", "young", "claimed", "with_item"]) {
      const email = address(`signup-${name}`);
      expect(await makeSignUpAccount(email, VERSION, admin)).toBe("created");
      ids[name] = (await idOf(email))!;
      if (name === "claimed") await signInWithCode(email);
      if (name === "with_item") {
        const { error } = await admin.from("items").insert({ user_id: ids[name], kind: "note", user_note: "kept" });
        expect(error).toBeNull();
      }
      await age(ids[name], name === "young" ? 59 : 61);
    }
    // An account the script made, never signed in, an hour old.
    const plain = address("signup-plain");
    ids.plain = await createAccount(plain);
    made.push(ids.plain);
    await age(ids.plain, 61);
    // A claimed account that set the marker on itself afterwards.
    const self = address("signup-self");
    ids.self = await createAccount(self);
    made.push(ids.self);
    const selfClient = await signInWithCode(self);
    expect((await selfClient.auth.updateUser({ data: { [SIGN_UP_MARKER]: "mine" } })).error).toBeNull();
    await age(ids.self, 61);
  });

  afterAll(async () => {
    await deleteUser(bystander);
  });

  it("lists only the one more than an hour old, never signed in, with the marker", async () => {
    const { data, error } = await admin.rpc("unclaimed_sign_ups", { p_limit: 50 });
    expect(error).toBeNull();
    const ours = (data as string[]).filter((id) => Object.values(ids).includes(id));
    expect(ours.sort()).toEqual([ids.old, ids.with_item].sort());
  });

  it("stops counting it toward the cap", async () => {
    const [row] = await sql`select private.counted_accounts() as counted, (select count(*) from auth.users) as total`;
    expect(Number(row.total) - Number(row.counted)).toBeGreaterThanOrEqual(2);
  });

  it("removes it, keeps every other one, and checks again under the lock", async () => {
    for (const name of ["young", "claimed", "with_item", "plain", "self"]) {
      const { data, error } = await admin.rpc("remove_unclaimed_sign_up", { p_user_id: ids[name] });
      expect(error, name).toBeNull();
      expect(data, name).toBe(false);
      expect((await sql`select 1 from auth.users where id = ${ids[name]}`).length, name).toBe(1);
    }
    const { data, error } = await admin.rpc("remove_unclaimed_sign_up", { p_user_id: ids.old });
    expect(error).toBeNull();
    expect(data).toBe(true);
    expect((await sql`select 1 from auth.users where id = ${ids.old}`).length).toBe(0);
    expect((await sql`select 1 from auth.identities where user_id = ${ids.old}`).length).toBe(0);
    // Again: nothing left to remove.
    expect((await admin.rpc("remove_unclaimed_sign_up", { p_user_id: ids.old })).data).toBe(false);
    expect(await rowOf(bystander.id)).toBe(bystanderBefore);
    expect((await admin.from("items").select("id").eq("user_id", bystander.id)).data).toHaveLength(2);
  });

  it("cannot be listed or removed by a visitor or a signed-in account, nor can an address be looked up", async () => {
    const signedIn = await signInWithCode((await admin.auth.admin.getUserById(bystander.id)).data.user!.email!);
    for (const [who, client] of [["visitor", anon], ["signed in", signedIn], ["the bystander's own client", bystander.client]] as const) {
      expect((await client.rpc("unclaimed_sign_ups", { p_limit: 50 })).error, who).not.toBeNull();
      expect((await client.rpc("remove_unclaimed_sign_up", { p_user_id: ids.with_item })).error, who).not.toBeNull();
      expect((await client.rpc("sign_up_address_taken", { p_email: "anyone@example.com" })).error, who).not.toBeNull();
    }
    expect((await sql`select 1 from auth.users where id = ${ids.with_item}`).length).toBe(1);
    // sign_up_state is the one a visitor may call, and it says no number.
    expect(typeof (await anon.rpc("sign_up_state")).data).toBe("string");
  });

  it("refuses limits outside 1 to 50", async () => {
    for (const limit of [0, 51, null]) expect((await admin.rpc("unclaimed_sign_ups", { p_limit: limit })).error).not.toBeNull();
  });
});

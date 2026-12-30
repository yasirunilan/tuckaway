import { createHash, randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { isPlainLabel } from "@/lib/tokens/label";

import { PLAIN_LABELS, REFUSED_LABELS } from "../label-cases";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs } from "./helpers";
import { tokenSaveArgs } from "./queue-helpers";

// Issuing, listing and revoking capture tokens: the real server functions of
// `src/lib/tokens/manage.ts`, with real session cookies, against the local
// database. Saving with a token is in `token-capture.test.ts`.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;

const { createToken, listTokens, revokeToken } = await import("@/lib/tokens/manage");
const { loadSettings } = await import("@/lib/tokens/settings");

const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const FUNCTIONS = ["create_capture_token", "verify_capture_token", "capture_with_token"] as const;

// User A is the attacker in the cross-account tests. User B is the victim.
let a: SessionUser;
let b: SessionUser;
let logged: string[];
let spies: ReturnType<typeof vi.spyOn>[];

type TokenRow = { id: string; user_id: string; token_hash: string; label: string; created_at: string; last_used_at: string | null; revoked_at: string | null };

async function tokenRows(user: SessionUser): Promise<TokenRow[]> {
  const { data, error } = await admin.from("capture_tokens").select("*").eq("user_id", user.id).order("created_at");
  if (error) throw new Error(`tokens: ${error.message}`);
  return data as TokenRow[];
}

async function tokenRow(id: string): Promise<TokenRow> {
  const { data, error } = await admin.from("capture_tokens").select("*").eq("id", id).single();
  if (error) throw new Error(`token: ${error.message}`);
  return data as TokenRow;
}

/** Create a token as this signed-in user, through the server function. */
async function issue(user: SessionUser, label = "phone"): Promise<{ id: string; token: string }> {
  const result = await withJar(user.jar, () => createToken(user.id, label));
  if (!result.ok) throw new Error(`issue: ${result.error}`);
  return result;
}

/** Remove every token a test made, keeping the one each user starts with. */
async function cleanUp(user: SessionUser | undefined) {
  if (!user) return;
  await admin.from("capture_tokens").delete().eq("user_id", user.id).neq("id", user.tokenId);
  // A test may have revoked the seeded token; revoked_at cannot be cleared, so it is put back as a new row.
  const seeded = await admin.from("capture_tokens").select("revoked_at").eq("id", user.tokenId).maybeSingle();
  if (!seeded.data || seeded.data.revoked_at !== null) {
    await admin.from("capture_tokens").delete().eq("id", user.tokenId).eq("user_id", user.id);
    const again = await admin.from("capture_tokens").insert({ id: user.tokenId, user_id: user.id, token_hash: sha256(randomUUID()), label: "seeded again" });
    if (again.error) throw new Error(`reseed token: ${again.error.message}`);
  }
}

beforeAll(async () => {
  const [alice, bob] = await Promise.all([createUserWithData("tokens-alice"), createUserWithData("tokens-bob")]);
  await parkQueuedJobs(alice, bob);
  [a, b] = await Promise.all([signIn(alice), signIn(bob)]);
});

beforeEach(() => {
  logged = [];
  spies = (["log", "error", "warn", "info", "debug"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => void logged.push(parts.map(String).join(" "))),
  );
});

afterEach(async () => {
  for (const spy of spies) spy.mockRestore();
  await Promise.all([cleanUp(a), cleanUp(b)]);
});

afterAll(async () => {
  // Deleting the users removes their tokens, items and queued jobs with them.
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

describe("creating a token", () => {
  it("returns a token of the right shape, once, and stores only its SHA-256", async () => {
    const result = await withJar(a.jar, () => createToken(a.id, "My iPhone"));
    expect(result).toEqual({ ok: true, id: expect.stringMatching(/^[0-9a-f-]{36}$/), token: expect.stringMatching(/^tka_[A-Za-z0-9_-]{43}$/) });
    if (!result.ok) return;

    const row = await tokenRow(result.id);
    expect(row).toMatchObject({ user_id: a.id, label: "My iPhone", token_hash: sha256(result.token), last_used_at: null, revoked_at: null });
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("leaves the plain token nowhere in the database", async () => {
    const { token } = await issue(a);
    const secret = token.slice(4);
    // Every column of every row of every table of the app, as text.
    const tables = await sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`;
    expect(tables.length).toBeGreaterThanOrEqual(6);
    for (const { table_name } of tables) {
      const [{ hits }] = await sql`select count(*)::int as hits from ${sql(`public.${table_name}`)} t where t::text like ${"%" + secret + "%"}`;
      expect(hits, table_name).toBe(0);
    }
    // The check above can find a value: the hash is there.
    const [{ hits }] = await sql`select count(*)::int as hits from public.capture_tokens t where t::text like ${"%" + sha256(token) + "%"}`;
    expect(hits).toBe(1);
  });

  it("makes a different token every time", async () => {
    const first = await issue(a, "one");
    const second = await issue(a, "one");
    expect(first.token).not.toBe(second.token);
    expect(first.id).not.toBe(second.id);
  });

  it("gives no way to see a token again", async () => {
    const { id, token } = await issue(a);
    const listed = await withJar(a.jar, () => listTokens(a.id));
    const direct = await a.client.from("capture_tokens").select("*").eq("id", id);
    const again = await withJar(a.jar, () => revokeToken(a.id, id));
    for (const reply of [listed, direct.data, direct.error, again]) {
      const text = JSON.stringify(reply);
      expect(text).not.toContain(token.slice(4));
      expect(text).not.toContain(sha256(token));
    }
  });

  it("trims the label and keeps it as plain text", async () => {
    const { id } = await issue(a, "  <b>Mum's phone</b> 📱  ");
    expect((await tokenRow(id)).label).toBe("<b>Mum's phone</b> 📱");
  });

  it("accepts a label of 100 characters and refuses 101", async () => {
    const ok = await withJar(a.jar, () => createToken(a.id, "😀".repeat(100)));
    expect(ok.ok).toBe(true);
    expect(await withJar(a.jar, () => createToken(a.id, "😀".repeat(101)))).toEqual({ ok: false, error: "invalid_label" });
  });

  it.each([
    ["an empty label", ""],
    ["a blank label", "   "],
    ["a number", 7],
    ["nothing", undefined],
    ["null", null],
    ["an object", { label: "x" }],
    ["a list", ["x"]],
    ["a label with a NUL character", "a\u0000b"],
  ])("refuses %s and stores nothing", async (_name, label) => {
    expect(await withJar(a.jar, () => createToken(a.id, label))).toEqual({ ok: false, error: "invalid_label" });
    expect(await tokenRows(a)).toHaveLength(1);
  });

  it("refuses the eleventh live token, and allows another once one is revoked", async () => {
    // A starts with one seeded token, so nine more reach the limit of ten.
    const made: { id: string; token: string }[] = [];
    for (let n = 0; n < 9; n += 1) made.push(await issue(a, `device ${n}`));
    expect(await withJar(a.jar, () => createToken(a.id, "one too many"))).toEqual({ ok: false, error: "too_many_tokens" });
    expect(await tokenRows(a)).toHaveLength(10);

    expect(await withJar(a.jar, () => revokeToken(a.id, made[0].id))).toEqual({ ok: true });
    expect((await withJar(a.jar, () => createToken(a.id, "replacement"))).ok).toBe(true);
    expect(await withJar(a.jar, () => createToken(a.id, "one too many"))).toEqual({ ok: false, error: "too_many_tokens" });
    // B's limit is B's own.
    expect((await withJar(b.jar, () => createToken(b.id, "bob's phone"))).ok).toBe(true);
  });

  it("holds the limit when many are created at once", async () => {
    const results = await Promise.all(Array.from({ length: 14 }, (_unused, n) => withJar(a.jar, () => createToken(a.id, `burst ${n}`))));
    expect(results.filter((result) => result.ok)).toHaveLength(9);
    expect(results.filter((result) => !result.ok).map((result) => (result.ok ? "" : result.error))).toEqual(Array(5).fill("too_many_tokens"));
    expect((await tokenRows(a)).filter((row) => row.revoked_at === null)).toHaveLength(10);
  });

  it("logs nothing about a token it made, and neither the token nor the hash when it fails", async () => {
    const { token } = await issue(a, "SENTINEL-label-91c2");
    const broken = process.env.SUPABASE_SECRET_KEY;
    process.env.SUPABASE_SECRET_KEY = "not-the-key";
    try {
      expect(await withJar(a.jar, () => createToken(a.id, "SENTINEL-label-91c2"))).toEqual({ ok: false, error: "failed" });
    } finally {
      process.env.SUPABASE_SECRET_KEY = broken;
    }
    expect(logged.length).toBeGreaterThan(0);
    for (const line of logged) {
      expect(line).toMatch(/^Capture token create failed: [A-Za-z0-9_]+$/);
      for (const secret of [token, token.slice(4), sha256(token), "tka_", "SENTINEL", "not-the-key"]) expect(line).not.toContain(secret);
    }
  });
});

describe("listing tokens", () => {
  it("shows label, created, last used and revoked, newest first, and never a hash", async () => {
    const first = await issue(a, "older");
    const second = await issue(a, "newer");
    await withJar(a.jar, () => revokeToken(a.id, first.id));

    const result = await withJar(a.jar, () => listTokens(a.id));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tokens.map((token) => token.id)).toEqual([second.id, first.id, a.tokenId]);
    for (const token of result.tokens) {
      expect(Object.keys(token).sort()).toEqual(["createdAt", "id", "label", "lastUsedAt", "revokedAt"]);
    }
    expect(result.tokens[0]).toMatchObject({ label: "newer", lastUsedAt: null, revokedAt: null });
    expect(result.tokens[1]).toMatchObject({ label: "older", lastUsedAt: null, revokedAt: expect.any(String) });
    expect(Date.parse(result.tokens[0].createdAt)).toBeGreaterThan(Date.now() - 60_000);

    const text = JSON.stringify(result);
    for (const secret of [first.token.slice(4), second.token.slice(4), sha256(first.token), sha256(second.token)]) expect(text).not.toContain(secret);
  });

  it("cannot read the hash column through the database API, even of the caller's own token", async () => {
    await issue(a);
    // `*` includes the hash, so it is refused as a whole.
    for (const columns of ["token_hash", "id, token_hash", "*"]) {
      const { data, error } = await a.client.from("capture_tokens").select(columns);
      expect(error?.code, columns).toBe("42501");
      expect(data, columns).toBeNull();
    }
    // The readable columns can be read, so the refusals above are about the hash.
    const readable = await a.client.from("capture_tokens").select("id, user_id, label, created_at, last_used_at, revoked_at");
    expect(readable.error).toBeNull();
    expect(readable.data!.length).toBe(2);
    // Nor can the hash be learned by filtering or ordering on it.
    const probe = await a.client.from("capture_tokens").select("id").like("token_hash", "a%");
    expect(probe.error).not.toBeNull();
    const ordered = await a.client.from("capture_tokens").select("id").order("token_hash");
    expect(ordered.error).not.toBeNull();
  });
});

describe("revoking a token", () => {
  it("marks it revoked with the database's own time", async () => {
    const { id } = await issue(a);
    const before = Date.now();
    expect(await withJar(a.jar, () => revokeToken(a.id, id))).toEqual({ ok: true });
    const at = Date.parse((await tokenRow(id)).revoked_at!);
    expect(Math.abs(at - before)).toBeLessThan(30_000);
  });

  it("is idempotent: a second revoke succeeds and keeps the first time", async () => {
    const { id } = await issue(a);
    await withJar(a.jar, () => revokeToken(a.id, id));
    const first = (await tokenRow(id)).revoked_at;
    // Only a margin: the revokes are separate transactions and the time is kept to the microsecond, so a second one that wrote its own time would show anyway.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await withJar(a.jar, () => revokeToken(a.id, id))).toEqual({ ok: true });
    expect(await withJar(a.jar, () => revokeToken(a.id, id.toUpperCase()))).toEqual({ ok: true });
    expect((await tokenRow(id)).revoked_at).toBe(first);
  });

  it("cannot be undone by the owner's session", async () => {
    const { id } = await issue(a);
    await withJar(a.jar, () => revokeToken(a.id, id));
    const revokedAt = (await tokenRow(id)).revoked_at;
    expect(revokedAt).not.toBeNull();

    await a.client.from("capture_tokens").update({ revoked_at: null }).eq("id", id);
    await a.client.from("capture_tokens").update({ revoked_at: null, label: "alive again" }).eq("id", id);
    await a.client.from("capture_tokens").update({ revoked_at: "2099-01-01T00:00:00Z" }).eq("id", id);
    expect((await tokenRow(id)).revoked_at).toBe(revokedAt);
    // The label may still change; only the revocation is fixed.
    expect((await tokenRow(id)).label).toBe("alive again");
  });

  it("cannot be undone with the service key either", async () => {
    const { id } = await issue(a);
    await withJar(a.jar, () => revokeToken(a.id, id));
    const revokedAt = (await tokenRow(id)).revoked_at;
    await admin.from("capture_tokens").update({ revoked_at: null }).eq("id", id).eq("user_id", a.id);
    expect((await tokenRow(id)).revoked_at).toBe(revokedAt);
  });

  it("ignores a time sent by the client", async () => {
    const { id } = await issue(a);
    await a.client.from("capture_tokens").update({ revoked_at: "2001-01-01T00:00:00Z" }).eq("id", id);
    const at = Date.parse((await tokenRow(id)).revoked_at!);
    expect(Math.abs(at - Date.now())).toBeLessThan(30_000);
  });

  it.each([
    ["no id", undefined],
    ["a word", "phone"],
    ["a number", 3],
    ["an object", { id: "x" }],
    ["a filter instead of an id", "not.is.null"],
  ])("refuses %s", async (_name, id) => {
    expect(await withJar(a.jar, () => revokeToken(a.id, id))).toEqual({ ok: false, error: "invalid_id" });
    expect((await tokenRows(a)).every((row) => row.revoked_at === null)).toBe(true);
  });

  it("says not found for an id that is no token", async () => {
    expect(await withJar(a.jar, () => revokeToken(a.id, randomUUID()))).toEqual({ ok: false, error: "not_found" });
  });
});

describe("signed out", () => {
  // The settings page shows "signed out" under what was pressed, as the item
  // page does, so the functions answer instead of sending the caller away.
  it("cannot create, list or revoke: each function says signed out and does nothing", async () => {
    const before = JSON.stringify([await tokenRows(a), await tokenRows(b)]);
    const calls = [() => createToken(a.id, "x"), () => listTokens(a.id), () => revokeToken(a.id, a.tokenId)];
    for (const call of calls) {
      expect(await withJar(undefined, () => call())).toEqual({ ok: false, error: "signed_out" });
    }
    expect(JSON.stringify([await tokenRows(a), await tokenRows(b)])).toBe(before);
  });
});

describe("the caller", () => {
  const calls = (owner: unknown, id: string) => [() => createToken(owner, "x"), () => listTokens(owner), () => revokeToken(owner, id)];

  // The positive case: the same calls, from the page, for the page's own account, work.
  it("is served when the page names its own account and the request comes from the app's pages", async () => {
    const made = await withJar(a.jar, () => createToken(a.id, "from the page"));
    expect(made.ok).toBe(true);
    const listed = await withJar(a.jar, () => listTokens(a.id));
    expect(listed.ok && listed.tokens.some((token) => made.ok && token.id === made.id)).toBe(true);
    expect(await withJar(a.jar, () => revokeToken(a.id, made.ok ? made.id : ""))).toEqual({ ok: true });
  });

  // A tab drawn for B, while the browser has since signed in as A (or the
  // other way round): nothing is read or changed, and the page is told.
  it("is refused when the page was drawn for another account: nothing is created, listed or revoked", async () => {
    const before = JSON.stringify([await tokenRows(a), await tokenRows(b)]);
    for (const owner of [b.id, randomUUID(), "", null, undefined, a.id.toUpperCase(), { id: a.id }, [a.id]]) {
      for (const call of calls(owner, a.tokenId)) {
        expect(await withJar(a.jar, () => call()), JSON.stringify(owner) ?? "undefined").toEqual({ ok: false, error: "account_changed" });
      }
    }
    // B's own token, by id, through A's session that names B as the page's account.
    expect(await withJar(a.jar, () => revokeToken(b.id, b.tokenId))).toEqual({ ok: false, error: "account_changed" });
    expect(JSON.stringify([await tokenRows(a), await tokenRows(b)])).toBe(before);
  });

  it("is refused when the request does not come from the app's own pages", async () => {
    const before = JSON.stringify(await tokenRows(a));
    const others: Record<string, string>[] = [
      { host: "localhost:3000" },
      { host: "localhost:3000", origin: "https://evil.example" },
      { host: "localhost:3000", origin: "null" },
      { host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "cross-site" },
      { host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-site" },
    ];
    for (const headers of others) {
      for (const call of calls(a.id, a.tokenId)) {
        expect(await withJar(a.jar, () => call(), headers), JSON.stringify(headers)).toEqual({ ok: false, error: "forbidden" });
      }
    }
    expect(JSON.stringify(await tokenRows(a))).toBe(before);
  });

  it("is refused when it carries a capture token, even beside a valid session cookie", async () => {
    const token = await issue(a, "on the phone");
    const before = JSON.stringify(await tokenRows(a));
    for (const authorization of [`Bearer ${token.token}`, `bearer ${token.token}`, "Bearer", `Bearer,${token.token}`]) {
      for (const call of calls(a.id, token.id)) {
        expect(await withJar(a.jar, () => call(), { ...PAGE_HEADERS, authorization })).toEqual({ ok: false, error: "forbidden" });
      }
    }
    // Without the cookie, as a device holding the token would call it.
    expect(await withJar(undefined, () => listTokens(a.id), { ...PAGE_HEADERS, authorization: `Bearer ${token.token}` })).toEqual({ ok: false, error: "forbidden" });
    expect(JSON.stringify(await tokenRows(a))).toBe(before);
    // Another scheme is not ours, as at the capture endpoints: a reverse proxy may add HTTP Basic.
    expect((await withJar(a.jar, () => listTokens(a.id), { ...PAGE_HEADERS, authorization: "Basic dXNlcjpwYXNz" })).ok).toBe(true);
  });
});

describe("the settings page's read", () => {
  const read = (user: SessionUser | undefined, headers?: Record<string, string>) =>
    withJar(user?.jar, () => loadSettings(), headers).then(
      (page) => ({ page }),
      (error: unknown) => ({ thrown: String((error as { digest?: unknown }).digest) }),
    );

  it("shows the owner their own tokens and address, and never another account's", async () => {
    const mine = await issue(a, "alice's phone");
    const theirs = await issue(b, "bob's secret label");
    const result = await read(a);
    if (!("page" in result)) throw new Error(result.thrown);
    expect(result.page.owner).toBe(a.id);
    expect(result.page.email).toMatch(/@example\.test$/);
    expect(result.page.tokens?.map((token) => token.id).sort()).toEqual([mine.id, a.tokenId].sort());
    const sent = JSON.stringify(result.page);
    expect(sent).not.toContain(theirs.id);
    expect(sent).not.toContain(b.tokenId);
    expect(sent).not.toContain("bob's secret label");
  });

  // A later render of the page must not be able to show a token again.
  it("holds no plain token and no hash, also straight after one was made", async () => {
    const made = await issue(a, "just made");
    const result = await read(a);
    if (!("page" in result)) throw new Error(result.thrown);
    const sent = JSON.stringify(result.page);
    expect(sent).toContain(made.id);
    expect(sent).not.toContain(made.token);
    expect(sent).not.toContain(made.token.slice(4));
    expect(sent).not.toContain(sha256(made.token));
  });

  it("sends a signed-out visitor, or a request with a capture token, to sign-in and reads nothing", async () => {
    const token = await issue(a, "on the phone");
    for (const [user, headers] of [
      [undefined, undefined],
      [undefined, { ...PAGE_HEADERS, authorization: `Bearer ${token.token}` }],
      [a, { ...PAGE_HEADERS, authorization: `Bearer ${token.token}` }],
    ] as const) {
      expect(await read(user, headers)).toEqual({ thrown: expect.stringMatching(/^NEXT_REDIRECT;.*\/sign-in/) });
    }
  });
});

describe("cross-account", () => {
  // Without this, the "cannot" tests below would pass if nothing worked at all.
  it("lets each user manage their own tokens", async () => {
    const mine = await issue(a, "alice's");
    const theirs = await issue(b, "bob's");
    const listA = await withJar(a.jar, () => listTokens(a.id));
    const listB = await withJar(b.jar, () => listTokens(b.id));
    expect(listA.ok && listA.tokens.map((token) => token.id).sort()).toEqual([mine.id, a.tokenId].sort());
    expect(listB.ok && listB.tokens.map((token) => token.id).sort()).toEqual([theirs.id, b.tokenId].sort());
    expect(await withJar(b.jar, () => revokeToken(b.id, theirs.id))).toEqual({ ok: true });
    expect((await tokenRow(mine.id)).user_id).toBe(a.id);
    expect((await tokenRow(theirs.id)).user_id).toBe(b.id);
  });

  it("does not show user A any of user B's tokens", async () => {
    const theirs = await issue(b, "bob's secret label");
    const listed = await withJar(a.jar, () => listTokens(a.id));
    expect(JSON.stringify(listed)).not.toContain(theirs.id);
    expect(JSON.stringify(listed)).not.toContain("bob's secret label");

    const direct = await a.client.from("capture_tokens").select("id, label, user_id");
    expect(direct.data!.every((row) => row.user_id === a.id)).toBe(true);
    const byId = await a.client.from("capture_tokens").select("id").eq("id", theirs.id);
    expect(byId.data).toEqual([]);
    const byOwner = await a.client.from("capture_tokens").select("id").eq("user_id", b.id);
    expect(byOwner.data).toEqual([]);
  });

  it("does not let user A revoke, relabel or delete user B's token", async () => {
    const theirs = await issue(b, "bob's");
    const before = JSON.stringify(await tokenRows(b));

    expect(await withJar(a.jar, () => revokeToken(a.id, theirs.id))).toEqual({ ok: false, error: "not_found" });
    expect(await withJar(a.jar, () => revokeToken(a.id, b.tokenId))).toEqual({ ok: false, error: "not_found" });
    await a.client.from("capture_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", theirs.id);
    await a.client.from("capture_tokens").update({ label: "mine now" }).eq("id", theirs.id);
    await a.client.from("capture_tokens").update({ label: "mine now" }).eq("user_id", b.id);
    expect((await a.client.from("capture_tokens").delete().eq("id", theirs.id)).error?.code).toBe("42501");
    expect((await a.client.from("capture_tokens").delete().neq("id", randomUUID())).error?.code).toBe("42501");

    expect(JSON.stringify(await tokenRows(b))).toBe(before);
  });

  it("does not let user A move a token to user B or take one of B's", async () => {
    const mine = await issue(a);
    const moved = await a.client.from("capture_tokens").update({ user_id: b.id }).eq("id", mine.id);
    expect(moved.error).not.toBeNull();
    const rehashed = await a.client.from("capture_tokens").update({ token_hash: "f".repeat(64) }).eq("id", mine.id);
    expect(rehashed.error).not.toBeNull();
    expect(await tokenRow(mine.id)).toMatchObject({ user_id: a.id, token_hash: sha256(mine.token) });
  });

  it("always creates for the signed-in user: nothing in the call can name another owner", async () => {
    // The label is the only argument that reaches the database; the first one is only compared. An object that names B is refused as a label.
    const sneaky = await withJar(a.jar, () => createToken(a.id, { label: "x", user_id: b.id, p_user_id: b.id } as unknown));
    expect(sneaky).toEqual({ ok: false, error: "invalid_label" });
    await issue(a, b.id);
    expect(await tokenRows(b)).toHaveLength(1);
  });
});

describe("the database functions", () => {
  const hash = () => sha256(randomUUID());
  const args = {
    create_capture_token: (userId: string) => ({ p_user_id: userId, p_token_hash: hash(), p_label: "forged" }),
    verify_capture_token: (_userId: string, tokenHash: string) => ({ p_token_hash: tokenHash, p_per_minute: 9_999_999, p_per_day: 9_999_999 }),
    capture_with_token: (_userId: string, tokenHash: string) => tokenSaveArgs(tokenHash, { p_skip_ai: true, p_daily_cap: 1_000_000 }),
  };

  // Without this, the refusals below would also pass if the functions did not exist.
  it("work for the service role", async () => {
    const { token } = await issue(a);
    const verified = await admin.rpc("verify_capture_token", { p_token_hash: sha256(token), p_per_minute: 60, p_per_day: 300 });
    // The owner, and no wait: the request was counted and let in (USE-116).
    expect(verified).toMatchObject({ error: null, data: { user_id: a.id, retry_after_seconds: 0 } });
    const created = await admin.rpc("create_capture_token", args.create_capture_token(a.id));
    expect(created.error).toBeNull();
    expect(created.data).toMatch(/^[0-9a-f-]{36}$/);
  });

  it.each(FUNCTIONS)("%s cannot be called by a signed-out visitor or a signed-in user, even with a real token's hash", async (name) => {
    const { token } = await issue(a);
    const itemsBefore = (await admin.from("items").select("id", { count: "exact", head: true }).in("user_id", [a.id, b.id])).count;
    const tokensBefore = JSON.stringify([await tokenRows(a), await tokenRows(b)]);

    // The owner themselves, another user, and nobody at all.
    for (const [who, client] of [["owner", a.client], ["another user", b.client], ["signed out", anon]] as const) {
      for (const target of [a.id, b.id]) {
        const { data, error } = await client.rpc(name, args[name](target, sha256(token)));
        expect(error, `${who} -> ${name}`).not.toBeNull();
        expect(error?.code, `${who} -> ${name}`).toBe("42501");
        expect(data, `${who} -> ${name}`).toBeNull();
      }
    }

    expect((await admin.from("items").select("id", { count: "exact", head: true }).in("user_id", [a.id, b.id])).count).toBe(itemsBefore);
    expect(JSON.stringify([await tokenRows(a), await tokenRows(b)])).toBe(tokensBefore);
  });

  it("are executable by the service role only: not by PUBLIC, anon or authenticated", async () => {
    const rows = await sql`
      select n.nspname || '.' || p.proname as name, p.prosecdef as definer,
             array(select distinct case when acl.grantee = 0 then 'PUBLIC' else pg_get_userbyid(acl.grantee) end
                     from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
                    where acl.privilege_type = 'EXECUTE' and acl.grantee <> p.proowner
                    order by 1) as grantees
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where (n.nspname = 'public' and p.proname in ('create_capture_token', 'verify_capture_token', 'capture_with_token'))
          or (n.nspname = 'private' and p.proname in ('touch_capture_token', 'capture_tokens_before_update'))
       order by 1`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { name: "private.capture_tokens_before_update", definer: false, grantees: [] },
      { name: "private.touch_capture_token", definer: false, grantees: ["service_role"] },
      { name: "public.capture_with_token", definer: false, grantees: ["service_role"] },
      { name: "public.create_capture_token", definer: false, grantees: ["service_role"] },
      { name: "public.verify_capture_token", definer: false, grantees: ["service_role"] },
    ]);
  });

  it("have a pinned search path", async () => {
    const unpinned = await sql`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private') and p.proname like '%capture_token%'
         and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) setting where setting = 'search_path=""')`;
    expect(unpinned.map((row) => row.proname)).toEqual([]);
  });

  it("verify_capture_token says nothing for an unknown or revoked hash", async () => {
    const { id, token } = await issue(a);
    const verify = async (tokenHash: string) => (await admin.rpc("verify_capture_token", { p_token_hash: tokenHash, p_per_minute: 60, p_per_day: 300 })).data;
    const nobody = { user_id: null, retry_after_seconds: null };
    expect(await verify(hash())).toEqual(nobody);
    expect(await verify(token)).toEqual(nobody);
    expect((await verify(sha256(token))).user_id).toBe(a.id);
    await withJar(a.jar, () => revokeToken(a.id, id));
    expect(await verify(sha256(token))).toEqual(nobody);
  });
});

// The label is shown back to the owner in the list where they pick a token to
// revoke. The app checks it, and so does the table, because the owner may
// write `label` through the database API without the app. Both are given the
// labels of `tests/label-cases.ts`.
describe("a token's label", () => {
  const RULE = /capture_tokens_label_is_plain|capture_tokens_label_check/;

  it.each(REFUSED_LABELS)("cannot hold %s: refused by the app, and by the database for the owner and for the service key", async (_name, label) => {
    const before = (await tokenRow(a.tokenId)).label;
    expect(isPlainLabel(label)).toBe(false);
    expect(await withJar(a.jar, () => createToken(a.id, label))).toEqual({ ok: false, error: "invalid_label" });

    // The owner, straight to the database API with their own session.
    const relabel = await a.client.from("capture_tokens").update({ label }).eq("id", a.tokenId).select("id");
    expect(relabel.error?.code).toBe("23514");
    expect(relabel.error?.message).toMatch(RULE);
    // The service key is held to it as well, by insert and through the function.
    const direct = await admin.from("capture_tokens").insert({ user_id: a.id, token_hash: sha256(randomUUID()), label });
    expect(direct.error?.message).toMatch(RULE);
    const viaFunction = await admin.rpc("create_capture_token", { p_user_id: a.id, p_token_hash: sha256(randomUUID()), p_label: label });
    expect(viaFunction.error?.message).toMatch(RULE);

    const rows = await tokenRows(a);
    expect(rows).toHaveLength(1);
    expect(rows[0].label).toBe(before);
  });

  it.each(PLAIN_LABELS)("can hold %s: accepted by the app and by the database, and stored unchanged", async (_name, label) => {
    const before = (await tokenRow(a.tokenId)).label;
    expect(isPlainLabel(label)).toBe(true);
    const made = await withJar(a.jar, () => createToken(a.id, label));
    expect(made.ok).toBe(true);
    if (made.ok) expect((await tokenRow(made.id)).label).toBe(label);

    const relabel = await a.client.from("capture_tokens").update({ label }).eq("id", a.tokenId).select("label");
    expect(relabel.error).toBeNull();
    expect(relabel.data).toEqual([{ label }]);
    await admin.from("capture_tokens").update({ label: before }).eq("id", a.tokenId).eq("user_id", a.id);
  });

  it("is refused by the database when empty or only spaces, which the app also refuses", async () => {
    const before = (await tokenRow(a.tokenId)).label;
    for (const label of ["", " ", "     "]) {
      expect(await withJar(a.jar, () => createToken(a.id, label))).toEqual({ ok: false, error: "invalid_label" });
      const relabel = await a.client.from("capture_tokens").update({ label }).eq("id", a.tokenId).select("id");
      expect(relabel.error?.message, JSON.stringify(label)).toMatch(RULE);
    }
    expect((await tokenRow(a.tokenId)).label).toBe(before);
  });

  it("is trimmed by the app before the rule is applied, so what is stored passes the database's check", async () => {
    // A byte order mark, a no-break space and a line separator count as
    // blanks at the ends of a string and are dropped there, as spaces are.
    const padded = `${String.fromCodePoint(0xfeff, 0xa0)} kitchen tablet ${String.fromCodePoint(0x2028)}`;
    const made = await withJar(a.jar, () => createToken(a.id, padded));
    expect(made.ok).toBe(true);
    if (made.ok) expect((await tokenRow(made.id)).label).toBe("kitchen tablet");
    // The database does not trim: the same text sent to it directly is refused.
    const direct = await a.client.from("capture_tokens").update({ label: padded }).eq("id", a.tokenId).select("id");
    expect(direct.error?.message).toMatch(RULE);
  });

  it("is shown by the list exactly as stored, so nothing hidden can reach the screen", async () => {
    const before = (await tokenRow(a.tokenId)).label;
    const hidden = `phone${String.fromCodePoint(0x202e)}dekover`;
    await a.client.from("capture_tokens").update({ label: hidden }).eq("id", a.tokenId);
    const listed = await withJar(a.jar, () => listTokens(a.id));
    expect(listed.ok && listed.tokens.map((token) => token.label)).toEqual([before]);
  });

  it("does not let user A relabel user B's token, with a good label or a bad one", async () => {
    const before = (await tokenRow(b.tokenId)).label;
    for (const label of ["mine now", `a${String.fromCodePoint(0x200b)}b`]) {
      const attempt = await a.client.from("capture_tokens").update({ label }).eq("id", b.tokenId).select("id");
      // A bad label fails the check only if a row was reached; none is.
      expect(attempt).toMatchObject({ error: null, data: [] });
    }
    expect((await tokenRow(b.tokenId)).label).toBe(before);
  });

  it("holds for every row that was there before the rule: the check is validated", async () => {
    const [constraint] = await sql`
      select convalidated, pg_get_constraintdef(oid) as definition
        from pg_constraint
       where conname = 'capture_tokens_label_is_plain' and conrelid = 'public.capture_tokens'::regclass`;
    expect(constraint.convalidated).toBe(true);
    const [{ breaking }] = await sql`
      select count(*)::int as breaking from public.capture_tokens
       where label ~ '[\\x01-\\x1F\\x7F-\\x9F]' or label !~ '[^ ]'`;
    expect(breaking).toBe(0);
  });

  it("logs no label, accepted or refused", async () => {
    await withJar(a.jar, () => createToken(a.id, "SENTINEL-label-41c7"));
    await withJar(a.jar, () => createToken(a.id, `SENTINEL-label-41c7${String.fromCodePoint(0x202e)}`));
    for (const line of logged) expect(line).not.toContain("SENTINEL-label-41c7");
  });
});

describe("the token table", () => {
  it.each([
    ["a plain token", `tka_${"A".repeat(43)}`],
    ["a hash in capitals", "A".repeat(64)],
    ["a short hash", "a".repeat(63)],
    ["a long hash", "a".repeat(65)],
    ["a word", "hash"],
  ])("cannot hold %s in the hash column, even with the service key", async (_name, value) => {
    const direct = await admin.from("capture_tokens").insert({ user_id: a.id, token_hash: value, label: "x" });
    expect(direct.error?.message).toMatch(/capture_tokens_hash_is_sha256/);
    const viaFunction = await admin.rpc("create_capture_token", { p_user_id: a.id, p_token_hash: value, p_label: "x" });
    expect(viaFunction.error?.message).toMatch(/capture_tokens_hash_is_sha256/);
    expect(await tokenRows(a)).toHaveLength(1);
  });

  it("cannot hold the same hash twice, for one user or for two", async () => {
    const { token } = await issue(a);
    for (const userId of [a.id, b.id]) {
      const again = await admin.rpc("create_capture_token", { p_user_id: userId, p_token_hash: sha256(token), p_label: "copy" });
      expect(again.error?.code).toBe("23505");
    }
    expect(await tokenRows(b)).toHaveLength(1);
  });
});

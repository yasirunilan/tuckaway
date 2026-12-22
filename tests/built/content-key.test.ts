import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { generateToken, hashToken } from "@/lib/tokens/format";

import { madeUpContentKey, makeContentKey } from "../../scripts/content-key.mjs";
import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, PNG } from "../db/helpers";
import { describeBuildKey, findBuildKeys } from "./build-key";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The content main key on the real server (USE-134, threats 209 and 211).
// The shared server runs with a made-up key of its own (start-app.ts), and
// one started here runs with a key that its check value does not match. Its
// saves must answer the plain server error, write the fixed line once to the
// server's log, and make no key. Needs `pnpm build` (against the local stack)
// and the local Supabase stack.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const FIXED = 'content_key refused: check_failed. Saving is refused until CONTENT_KEY and CONTENT_KEY_CHECK are corrected (README, "The content key").';
const SERVER_ERROR = { error: "server_error", message: "The item could not be saved. Try again." };
const FIXED_NEXT =
  'content_key refused: next_check_failed. Saving is refused until CONTENT_KEY_NEXT and CONTENT_KEY_NEXT_CHECK are corrected or removed (README, "Replacing the main key").';

type Reply = { status: number; body: string };

/** One POST to the server, as the app's own page or a token's device sends it. */
function post(base: string, pathname: string, body: Buffer | string, headers: Record<string, string>): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, base);
    const req = request({ host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method: "POST", headers: { "content-length": String(Buffer.byteLength(body)), ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** Every file under a folder whose name passes `keep`. */
const filesUnder = (folder: string, keep: (name: string) => boolean = () => true): string[] =>
  readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && keep(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));

const BUILD = path.join(process.cwd(), ".next");

const asPage = (base: string, user: SessionUser) => ({ cookie: cookieHeader(user.jar), origin: base, "sec-fetch-site": "same-origin" });
const note = () => JSON.stringify({ id: randomUUID(), kind: "note", note: "a made-up note" });

async function keyRows(userId: string) {
  return (await sql`select kek_id, octet_length(wrapped) as bytes from public.account_keys where user_id = ${userId}`).map((row) => ({ ...row }));
}

async function itemCount(userId: string): Promise<number> {
  const [{ n }] = await sql`select count(*)::int as n from public.items where user_id = ${userId}`;
  return n;
}

let saver: SessionUser;
let refused: SessionUser;
let token: string;
let wrongApp: BuiltApp;

beforeAll(async () => {
  saver = await signIn(await createUserWithData("built-key-saver"), { secure: true });
  refused = await signIn(await createUserWithData("built-key-refused"), { secure: true });
  await parkQueuedJobs(saver, refused);
  // The seed stores its content sealed since USE-143, which makes each
  // account's key. These tests watch the first save make it, so the seed's
  // keys go; nothing here opens the seed's content.
  await sql`delete from public.account_keys where user_id in (${saver.id}, ${refused.id})`;
  // A token of the refused account's, whose value this test keeps.
  token = generateToken();
  const { error } = await admin.from("capture_tokens").insert({ user_id: refused.id, token_hash: hashToken(token), label: "built phone" });
  if (error) throw new Error(`token: ${error.message}`);
  // Another key's check value: what a typo or a swapped key looks like.
  const right = makeContentKey("k1");
  const other = makeContentKey("k1");
  wrongApp = await startBuiltApp({ CONTENT_KEY: other.key, CONTENT_KEY_CHECK: right.check, SUPABASE_SECRET_KEY: local.serviceRoleKey });
}, 90_000);

afterAll(async () => {
  wrongApp?.stop();
  await deleteUser(saver);
  await deleteUser(refused);
  await sql.end();
});

describe("the content key on the built app", () => {
  it("is made by the first save, and stored wrapped: 61 bytes under the made-up id k0", async () => {
    const base = inject("builtApp");
    expect(await keyRows(saver.id)).toEqual([]);
    const reply = await post(base, "/api/capture", note(), { ...asPage(base, saver), "content-type": "application/json" });
    expect(reply.status).toBe(201);
    expect(await keyRows(saver.id)).toEqual([{ kek_id: "k0", bytes: 61 }]);
  });

  it("refuses every save on a server whose key fails its check, with the plain server error, one fixed line, and no key made", async () => {
    const base = wrongApp.base;
    const before = await itemCount(refused.id);
    const replies = [
      await post(base, "/api/capture", note(), { ...asPage(base, refused), "content-type": "application/json" }),
      await post(base, `/api/capture/upload?id=${randomUUID()}`, PNG, { ...asPage(base, refused), "content-type": "image/png" }),
      await post(base, "/api/capture", note(), { authorization: `Bearer ${token}`, "content-type": "application/json" }),
      await post(base, `/api/capture/upload?id=${randomUUID()}`, PNG, { authorization: `Bearer ${token}`, "content-type": "image/png" }),
    ];
    for (const reply of replies) {
      expect(reply.status).toBe(500);
      expect(JSON.parse(reply.body)).toEqual(SERVER_ERROR);
    }
    const log = readFileSync(wrongApp.log, "utf8");
    expect(log.split("\n").filter((line) => line.includes("content_key refused"))).toEqual([FIXED]);
    expect(await keyRows(refused.id)).toEqual([]);
    expect(await itemCount(refused.id)).toBe(before);
  });

  // USE-142: while the main key is being replaced, on servers of their own.
  it("wraps a new account's key with the next main key while one is set, and a wrong next key refuses every save with its own fixed line", async () => {
    const main = madeUpContentKey();
    const next = makeContentKey("k2");
    const settings = { CONTENT_KEY: main.key, CONTENT_KEY_CHECK: main.check, CONTENT_KEY_NEXT: next.key, CONTENT_KEY_NEXT_CHECK: next.check, SUPABASE_SECRET_KEY: local.serviceRoleKey };
    const user = await signIn(await createUserWithData("built-key-next"), { secure: true });
    await parkQueuedJobs(user);
    await sql`delete from public.account_keys where user_id = ${user.id}`;
    try {
      const wrong = await startBuiltApp({ ...settings, CONTENT_KEY_NEXT_CHECK: makeContentKey("k2").check });
      try {
        const replies = [
          await post(wrong.base, "/api/capture", note(), { ...asPage(wrong.base, user), "content-type": "application/json" }),
          await post(wrong.base, "/api/capture", note(), { ...asPage(wrong.base, user), "content-type": "application/json" }),
        ];
        for (const reply of replies) expect(reply.status).toBe(500);
        const log = readFileSync(wrong.log, "utf8");
        expect(log.split("\n").filter((line) => line.includes("content_key refused"))).toEqual([FIXED_NEXT]);
        for (const value of [next.key.slice(3), main.key.slice(3)]) expect(log).not.toContain(value);
        expect(await keyRows(user.id)).toEqual([]);
      } finally {
        wrong.stop();
      }
      const app = await startBuiltApp(settings);
      try {
        const reply = await post(app.base, "/api/capture", note(), { ...asPage(app.base, user), "content-type": "application/json" });
        expect(reply.status).toBe(201);
        expect(await keyRows(user.id)).toEqual([{ kek_id: "k2", bytes: 61 }]);
      } finally {
        app.stop();
      }
    } finally {
      await deleteUser(user);
    }
  }, 120_000);

  it("keeps the key's code out of every script a browser downloads", () => {
    // Strings only src/lib/crypto/ holds. The server's code has them, so
    // their absence from the browser's is not a matter of the build dropping
    // them. The last is the codec's for sealed content (USE-136).
    const MARKERS = ["content-key-check", "tuckaway content key check 1", "content_key refused", "[account key]", "sealed content can't be read"];
    const browser = filesUnder(path.join(BUILD, "static"), (name) => name.endsWith(".js"));
    const server = filesUnder(path.join(BUILD, "server"), (name) => name.endsWith(".js"));
    expect(browser.length).toBeGreaterThan(0);
    for (const marker of MARKERS) {
      expect(server.some((file) => readFileSync(file, "utf8").includes(marker)), `server has ${marker}`).toBe(true);
      expect(browser.filter((file) => readFileSync(file, "utf8").includes(marker)), `browser has ${marker}`).toEqual([]);
    }
  });

  // What `pnpm check:live --local` searches by hand, on every run: a value
  // the build wrote into a script, such as one handed on by next.config.ts's
  // env, would reach every visitor (threat 209).
  it("writes no main key into the build: neither the made-up key it read nor anything shaped like a key", () => {
    // A build without a key would let this pass whatever the code does. Any
    // key but a made-up one stops the test with a message that names the
    // file and the key's id, and never the key (USE-153).
    const found = describeBuildKey(findBuildKeys(process.cwd()));
    expect(found.ok, found.ok ? undefined : found.message).toBe(true);
    if (!found.ok) return;
    const key = found.key;
    const bytes = Buffer.from(key.slice(3), "base64url");
    const forms = [key.slice(3), bytes.toString("hex"), bytes.toString("base64")];
    // Any main key, whatever its id: k, one to three digits, a dot and 32
    // bytes in base64url, 43 characters whose last holds the final four bits.
    const shaped = /(?<![A-Za-z0-9_-])k[0-9]{1,3}\.[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048](?![A-Za-z0-9_-])/;
    // What a browser can download: the scripts, and the pages prepared at build time.
    const browser = [...filesUnder(path.join(BUILD, "static")), ...filesUnder(path.join(BUILD, "server", "app"), (name) => /\.(html|rsc|body)$/.test(name))];
    // Everything the build wrote, but its cache and a dev server's files, which are never deployed.
    const built = readdirSync(BUILD, { withFileTypes: true })
      .filter((entry) => entry.name !== "cache" && entry.name !== "dev")
      .flatMap((entry) => (entry.isDirectory() ? filesUnder(path.join(BUILD, entry.name)) : [path.join(BUILD, entry.name)]));
    expect(browser.length).toBeGreaterThan(0);
    const relative = (file: string) => path.relative(BUILD, file);
    const holding = (files: string[], test: (text: string) => boolean) => files.filter((file) => test(readFileSync(file, "latin1"))).map(relative);
    expect(holding(browser, (text) => forms.some((form) => text.includes(form)) || shaped.test(text))).toEqual([]);
    // Nor does the server's code, or any other file: the key is read when a request needs it.
    expect(holding(built, (text) => forms.some((form) => text.includes(form)))).toEqual([]);
  });
});

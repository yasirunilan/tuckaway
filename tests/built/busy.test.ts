import { randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { combineChunks, createChunks, isChunkLike, stringFromBase64URL, stringToBase64URL } from "@supabase/ssr";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { BUSY_TEXT, SIGNED_IN_JUST_NOW_TEXT, WRONG_CODE_TEXT } from "@/lib/account/delete-state";
import { BUSY_PAGE_POLICY } from "@/lib/auth/busy-page";
import { sessionCookieOptions } from "@/lib/supabase/cookie-options";

import { signIn, type Jar, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser } from "../db/helpers";
import { launchChrome, type Chrome, type ChromeTab } from "./chrome";

// "Tuckaway is busy" (USE-162) on the built app and the local sign-in
// service. The service's allowance of session refreshes, 30 at once and one
// more every 2 seconds per address, is used up with made-up refresh tokens
// from this computer, which is the app server's address too, as QA's check
// does by hand. A refresh can get through between that and the request when
// the allowance refills, so each check uses it up just before and tries again
// when the app was not busy. At the end the file waits for the allowance to
// fill again, so the files after it are not turned away.
//
// USE-226 adds what the pages do with the busy answers: Next.js's part in
// telling a server action's busy answer for certain, and the browser's part
// in a thumbnail's one more try.

const BASE = inject("builtApp");
const local = inject("supabase");
const SESSION = sessionCookieOptions(true).name!;
const MARKER = "__Host-tuckaway-session-ended";
/** The allowance fills again from empty in a minute. */
const REFILL_MS = 62_000;

type Reply = { status: number; headers: Map<string, string[]>; body: string };

/** One request, no redirects followed, every header line kept. */
function send(pathname: string, options: { method?: string; cookie?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...options.headers };
    if (options.cookie) headers.cookie = options.cookie;
    const base = new URL(BASE);
    const req = request({ host: base.hostname, port: base.port, path: pathname, method: options.method ?? "GET", headers }, (res) => {
      const lines = new Map<string, string[]>();
      for (let i = 0; i < res.rawHeaders.length; i += 2) {
        const name = res.rawHeaders[i].toLowerCase();
        lines.set(name, [...(lines.get(name) ?? []), res.rawHeaders[i + 1]]);
      }
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: lines, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

const header = (reply: Reply, name: string) => reply.headers.get(name) ?? [];
const cookieLine = (jar: Jar) => [...jar].map(([name, value]) => `${name}=${value}`).join("; ");

/** The jar after the reply's Set-Cookie lines, in their order, as a browser keeps them. */
function applied(jar: Jar, reply: Reply): Jar {
  const next = new Map(jar);
  for (const line of header(reply, "set-cookie")) {
    const [pair, ...attributes] = line.split(";");
    const name = pair.slice(0, pair.indexOf("="));
    const value = pair.slice(pair.indexOf("=") + 1);
    const gone = value === "" || attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute));
    if (gone) next.delete(name);
    else next.set(name, value);
  }
  return next;
}

const sessionNames = (jar: Jar) => [...jar.keys()].filter((name) => name === SESSION || name.startsWith(`${SESSION}.`) || name.startsWith(`${SESSION}-`));

/** The session stored in `jar`, whole or in chunks, as @supabase/ssr reads it. */
async function storedSession(jar: Jar): Promise<{ refresh_token: string; expires_at: number } | null> {
  const value = await combineChunks(SESSION, (name) => jar.get(name));
  return value?.startsWith("base64-") ? JSON.parse(stringFromBase64URL(value.slice("base64-".length))) : null;
}

/** The same session, marked as having run out ten minutes ago: the proxy must refresh it. */
async function expired(jar: Jar): Promise<Jar> {
  const session = await storedSession(jar);
  if (!session) throw new Error("no session cookie");
  session.expires_at = Math.floor(Date.now() / 1000) - 600;
  const next = new Map([...jar].filter(([name]) => !isChunkLike(name, SESSION)));
  for (const chunk of createChunks(SESSION, `base64-${stringToBase64URL(JSON.stringify(session))}`)) next.set(chunk.name, chunk.value);
  return next;
}

/** The renewed session the reply wrote, if any, as an expired one again. */
async function renewedFrom(jar: Jar, reply: Reply): Promise<Jar> {
  const next = applied(jar, reply);
  return sessionNames(next).length > 0 ? expired(next) : jar;
}

/** Uses up this address's allowance of refreshes at the local sign-in service, with made-up refresh tokens. */
async function spendRefreshAllowance() {
  for (let sent = 0; sent < 300; sent += 1) {
    const reply = await fetch(`${local.url}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: local.anonKey, "content-type": "application/json" },
      body: JSON.stringify({ refresh_token: `made-up-${sent}` }),
    });
    await reply.body?.cancel();
    if (reply.status === 429) return;
  }
  throw new Error("the local sign-in service never turned a refresh away");
}

const PAGE = { "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

type ServerFunction = { exportedName?: string; filename?: string };

/** A server function's id in the build, which the page that uses it posts. */
function actionId(name: string, filename: string): string {
  const manifest = JSON.parse(readFileSync(path.join(process.cwd(), ".next/server/server-reference-manifest.json"), "utf8")) as { node?: Record<string, ServerFunction> };
  const id = Object.entries(manifest.node ?? {}).find(([, entry]) => entry.exportedName === name && entry.filename === filename)?.[0];
  if (!id) throw new Error(`no server function ${name} in ${filename}`);
  return id;
}

/** The session cookies the browser holds now, renewed if a refresh got through. */
async function cookiesIn(tab: ChromeTab): Promise<Jar> {
  const cookies = await tab.send<{ cookies: { name: string; value: string }[] }>("Network.getCookies", { urls: [BASE] });
  return new Map(cookies.cookies.map((cookie) => [cookie.name, cookie.value]));
}

/** An expression for the first button named `name`, exactly. */
const buttonNamed = (name: string) => `[...document.querySelectorAll("button")].find((button) => button.textContent === ${JSON.stringify(name)})`;
const shows = (text: string) => `document.body.innerText.includes(${JSON.stringify(text)})`;

let busyUser: SessionUser;
let jar: Jar;

beforeAll(async () => {
  busyUser = await signIn(await createUserWithData("built-busy"), { secure: true });
  jar = await expired(busyUser.jar);
}, 60_000);

afterAll(async () => {
  await deleteUser(busyUser);
  // The files after this one find the allowance full again.
  await new Promise((resolve) => setTimeout(resolve, REFILL_MS));
}, REFILL_MS + 30_000);

describe("Sign out on a request the proxy also refreshes", () => {
  it("ends with no session cookie: the route's deletions come after the proxy's renewed cookies, and the renewed session is ended", async () => {
    const user = await signIn(await createUserWithData("built-busy-refreshed"), { secure: true });
    try {
      const before = await expired(user.jar);
      const reply = await send("/api/sign-out", { method: "POST", cookie: cookieLine(before), headers: { "sec-fetch-site": "same-origin", origin: BASE, host: new URL(BASE).host } });
      expect(reply.status).toBe(303);
      expect(header(reply, "location")).toEqual(["/sign-in"]);
      // The proxy renewed the session on this request: the reply carries the new session first.
      const written = new Map<string, string>();
      for (const line of header(reply, "set-cookie")) {
        const pair = line.slice(0, line.indexOf(";"));
        const name = pair.slice(0, pair.indexOf("="));
        const value = pair.slice(pair.indexOf("=") + 1);
        if (isChunkLike(name, SESSION) && value !== "" && !written.has(name)) written.set(name, value);
      }
      const renewed = await storedSession(written);
      expect(renewed, "the proxy did not renew the session on this request").not.toBeNull();
      expect(renewed!.refresh_token).not.toBe((await storedSession(before))!.refresh_token);
      // The route's deletions come after it, so the browser keeps no session.
      const after = applied(before, reply);
      expect(sessionNames(after)).toEqual([]);
      expect(after.get(MARKER)).toBe("out");
      // The renewed session was the one ended: its refresh token no longer works.
      const again = await fetch(`${local.url}/auth/v1/token?grant_type=refresh_token`, { method: "POST", headers: { apikey: local.anonKey, "content-type": "application/json" }, body: JSON.stringify({ refresh_token: renewed!.refresh_token }) });
      expect(again.status).toBe(400);
    } finally {
      await deleteUser(user);
    }
  });
});

describe("while the sign-in service turns refreshes away", () => {
  /** Sends `path` while busy: uses the allowance up just before, and tries again with the renewed session when a refresh got through. */
  async function whileBusy(path: string, options: { method?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await spendRefreshAllowance();
      const reply = await send(path, { ...options, cookie: cookieLine(jar) });
      if (reply.status === 503) return reply;
      jar = await renewedFrom(jar, reply);
    }
    throw new Error(`${path} was never answered busy`);
  }

  it("answers a page with the busy page at its address, under its own policy alone, keeping every cookie, with no script at any address", async () => {
    for (const path of ["/settings", "/share?id=00000000-0000-4000-8000-000000000000"]) {
      const reply = await whileBusy(path, { headers: PAGE });
      expect(header(reply, "content-security-policy"), path).toEqual([BUSY_PAGE_POLICY]);
      expect(header(reply, "retry-after"), path).toEqual(["60"]);
      expect(header(reply, "cache-control"), path).toEqual(["private, no-store"]);
      expect(header(reply, "x-tuckaway-busy"), path).toEqual(["1"]);
      expect(header(reply, "set-cookie"), path).toEqual([]);
      expect(header(reply, "location"), path).toEqual([]);
      expect(reply.body, path).toContain("<h1>Tuckaway is busy</h1>");
      expect(reply.body, path).not.toContain("<script");
    }
  });

  it("answers the router's own requests for a page, a prefetch included, with the same page that no cache keeps", async () => {
    for (const headers of [
      { ...PAGE, "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", rsc: "1" },
      { ...PAGE, "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", rsc: "1", "next-router-prefetch": "1" },
    ]) {
      const reply = await whileBusy("/settings", { headers });
      expect(header(reply, "content-type")).toEqual(["text/html; charset=utf-8"]);
      expect(header(reply, "cache-control")).toEqual(["private, no-store"]);
      expect(header(reply, "x-tuckaway-busy")).toEqual(["1"]);
      expect(header(reply, "set-cookie")).toEqual([]);
      expect(reply.body).toContain("<h1>Tuckaway is busy</h1>");
    }
  });

  it("answers an endpoint with the busy 503", async () => {
    const reply = await whileBusy("/api/items", { headers: { "sec-fetch-site": "same-origin" } });
    expect(JSON.parse(reply.body)).toMatchObject({ error: "session_busy" });
    expect(header(reply, "retry-after")).toEqual(["60"]);
    expect(header(reply, "x-tuckaway-busy")).toEqual(["1"]);
    expect(header(reply, "set-cookie")).toEqual([]);
  });

  // USE-226: Next.js's action client rejects a call answered 400 or more with
  // a body that is exactly `text/plain` with an Error whose message is that
  // body, and the pages tell busy from it for certain (isSessionBusyError).
  it("answers a server action with 503 and the plain text session_busy", async () => {
    const reply = await whileBusy("/delete-account", {
      method: "POST",
      headers: { origin: BASE, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", accept: "text/x-component", "next-action": actionId("deleteAccount", "src/lib/auth/actions.ts") },
    });
    expect(header(reply, "content-type")).toEqual(["text/plain"]);
    expect(reply.body).toBe("session_busy");
    expect(header(reply, "retry-after")).toEqual(["60"]);
    expect(header(reply, "cache-control")).toEqual(["private, no-store"]);
    expect(header(reply, "x-tuckaway-busy")).toEqual(["1"]);
    expect(header(reply, "set-cookie")).toEqual([]);
  });

  it("shows the delete page's busy words, word for word, when deleting is answered busy: the code kept and nothing deleted", async () => {
    let chrome: Chrome | undefined;
    const user = await signIn(await createUserWithData("built-busy-delete"), { secure: true });
    // Made up here; it is never checked while busy.
    const code = Array.from({ length: 10 }, () => String(randomInt(10))).join("");
    try {
      chrome = await launchChrome();
      const tab = await chrome.newTab();
      await tab.setCookies(BASE, user.jar);
      await tab.open(`${BASE}/delete-account`);
      // The browser asks for the code. Within a minute of this test's own
      // sign-in the page counts down first, as it would for anyone.
      for (let asked = 0; asked < 2; asked += 1) {
        await tab.run(`${buttonNamed("Email me a code")}.click()`);
        await tab.waitFor(`document.getElementById("delete-code") !== null || ${shows(SIGNED_IN_JUST_NOW_TEXT)}`, "The page neither asked for a code nor counted down");
        if ((await tab.run(`document.getElementById("delete-code") !== null`)) === true) break;
        const label = String(await tab.run(`[...document.querySelectorAll("button")].find((button) => button.textContent.startsWith("Email me a code in")).textContent`));
        const [minutes, seconds] = label.slice("Email me a code in ".length).split(":").map(Number);
        await sleep((minutes * 60 + seconds + 1) * 1000);
      }
      let answer = "";
      for (let attempt = 0; attempt < 3 && answer !== BUSY_TEXT; attempt += 1) {
        await tab.run(`(() => { const field = document.getElementById("delete-code"); field.focus(); field.select(); })()`);
        await tab.send("Input.insertText", { text: code });
        await tab.waitFor(`document.getElementById("delete-code").value === ${JSON.stringify(code)}`, "The code was not typed");
        // The session's hour is up as far as the proxy can tell, and the service is busy.
        await tab.setCookies(BASE, await expired(user.jar));
        await spendRefreshAllowance();
        // The press clears the last answer's words before it sends anything.
        await tab.run(`${buttonNamed("Delete account")}.click()`);
        await tab.waitFor(`${buttonNamed("Delete account")} !== undefined && (${shows(BUSY_TEXT)} || ${shows(WRONG_CODE_TEXT)})`, "Deleting was not answered");
        answer = (await tab.run(shows(BUSY_TEXT))) === true ? BUSY_TEXT : WRONG_CODE_TEXT;
        // A refresh got through and the made-up code was checked and refused: the renewed session is used next time.
        if (answer !== BUSY_TEXT) user.jar = await cookiesIn(tab);
      }
      expect(answer).toBe(BUSY_TEXT);
      expect(await tab.run(`document.getElementById("delete-code").value`)).toBe(code);
      expect((await admin.auth.admin.getUserById(user.id)).data.user?.id).toBe(user.id);
    } finally {
      await chrome?.close();
      await deleteUser(user);
    }
  }, 180_000);

  // USE-226: a thumbnail that failed draws its picture again when a busy spell
  // ends, at the same address. Busy answers are no-store, so the browser
  // keeps none, and the server is asked again.
  it("lets a picture asked for while busy be asked for again at the same address, from the server, once busy is over", async () => {
    let chrome: Chrome | undefined;
    const user = await signIn(await createUserWithData("built-busy-picture"), { secure: true });
    try {
      chrome = await launchChrome();
      const tab = await chrome.newTab();
      let answers: unknown = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        // No such item: once busy is over the route answers 404, which tells the server's answer from a kept one.
        const picture = `/api/items/${randomUUID()}/image`;
        const draw = `new Promise((resolve) => { const image = new Image(); image.onload = () => resolve("drawn"); image.onerror = () => resolve("failed"); image.src = ${JSON.stringify(picture)}; })`;
        const statuses = `performance.getEntriesByName(new URL(${JSON.stringify(picture)}, location.href).href).map((entry) => entry.responseStatus)`;
        await tab.setCookies(BASE, user.jar);
        await tab.open(`${BASE}/settings`);
        await tab.setCookies(BASE, await expired(user.jar));
        await spendRefreshAllowance();
        expect(await tab.run(draw)).toBe("failed");
        if ((await tab.run(`${statuses}[0] === 503`)) !== true) {
          // A refresh got through: the browser holds the renewed session, which is used next time.
          user.jar = await cookiesIn(tab);
          continue;
        }
        // Busy is over: the session needs no refresh.
        await tab.setCookies(BASE, user.jar);
        expect(await tab.run(draw)).toBe("failed");
        answers = await tab.run(statuses);
        break;
      }
      expect(answers).toEqual([503, 404]);
    } finally {
      await chrome?.close();
      await deleteUser(user);
    }
  }, 120_000);

  it("lets a link clicked in the app end in a full load of the busy page", async () => {
    let chrome: Chrome | undefined;
    const user = await signIn(await createUserWithData("built-busy-click"), { secure: true });
    try {
      chrome = await launchChrome();
      const tab = await chrome.newTab();
      let shown = "";
      for (let attempt = 0; attempt < 3 && shown !== "Tuckaway is busy"; attempt += 1) {
        // Home, signed in, with the app's router.
        await tab.setCookies(BASE, user.jar);
        await tab.open(`${BASE}/`);
        // The session's hour is up as far as the proxy can tell, and the service is busy.
        await tab.setCookies(BASE, await expired(user.jar));
        await spendRefreshAllowance();
        await tab.run(`document.querySelector('a[href="/settings"]').click()`);
        await tab.waitFor(`location.pathname === "/settings" && document.readyState === "complete" && document.querySelector("h1") !== null`, "The click did not reach Settings");
        shown = String(await tab.run(`document.querySelector("h1").textContent`));
        // A refresh got through: the browser holds the renewed session, which is used next time.
        if (shown !== "Tuckaway is busy") {
          const cookies = await tab.send<{ cookies: { name: string; value: string }[] }>("Network.getCookies", { urls: [BASE] });
          user.jar = new Map(cookies.cookies.map((cookie) => [cookie.name, cookie.value]));
        }
      }
      expect(shown).toBe("Tuckaway is busy");
      // A new document at the link's address: the router gave way to a full load.
      expect(await tab.navigation()).toMatchObject({ type: "navigate", name: `${BASE}/settings` });
    } finally {
      await chrome?.close();
      await deleteUser(user);
    }
  }, 120_000);

  it("signs out, landing on sign-in with no session cookie left, and sets the sign-out marker", async () => {
    await spendRefreshAllowance();
    const reply = await send("/api/sign-out", { method: "POST", cookie: cookieLine(jar), headers: { "sec-fetch-site": "same-origin", origin: BASE, host: new URL(BASE).host } });
    expect(reply.status).toBe(303);
    expect(header(reply, "location")).toEqual(["/sign-in"]);
    const after = applied(jar, reply);
    expect(sessionNames(after)).toEqual([]);
    expect(after.get(MARKER)).toBe("out");
    // What the browser loads next is the sign-in page, not the busy page.
    const signIn = await send("/sign-in", { cookie: cookieLine(after), headers: PAGE });
    expect(signIn.status).toBe(200);
    expect(signIn.body).not.toContain("Tuckaway is busy");
  });
});

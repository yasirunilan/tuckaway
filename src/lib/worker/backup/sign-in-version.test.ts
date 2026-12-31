import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createWorkerLogger } from "../log";

import { sendBackupPing } from "./notify";
import {
  HEALTH_REPLY_MAX_BYTES,
  healthAddress,
  isSignInVersionField,
  NOT_A_VERSION,
  READ_SIGN_IN_VERSION,
  readSignInVersion,
  SIGN_IN_VERSION_OK,
  SIGN_IN_VERSION_TIMEOUT_MS,
} from "./sign-in-version";

// The read of the live sign-in service's version (USE-290), against a mocked
// fetch: nothing leaves this process. The run's side is run.test.ts.

const README = readFileSync(path.resolve(import.meta.dirname, "../../../../README.md"), "utf8");

const PROJECT = "https://madeupref.supabase.example.com";
const PUBLISHABLE = "sb_publishable_SENTINEL-publishable-key";
/** Planted in replies: it must never reach the field, the log line or the ping. */
const MARKER = "made-up-marker-5c1e";

type Request = { url: string; init: RequestInit | undefined };

function recorder(reply: (request: Request) => Response | Promise<Response>) {
  const calls: Request[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = { url: String(input), init };
    calls.push(request);
    return reply(request);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
/** The service's own reply, as v2.199.0 sends it (`internal/api/api.go`), with the version given. */
const health = (version: unknown) => json({ version, name: "GoTrue", description: "GoTrue is a user registration and authentication API" });

const read = (fetchImpl: typeof fetch, overrides: Partial<Parameters<typeof readSignInVersion>[0]> = {}) =>
  readSignInVersion({ url: PROJECT, publishableKey: PUBLISHABLE, fetchImpl, ...overrides });

/** The field as the log line and the ping carry it. */
async function whereItGoes(field: string): Promise<{ line: string; body: string }> {
  const lines: string[] = [];
  createWorkerLogger((line) => lines.push(line))({ event: "backup_run", outcome: "ok", triggers: "ok", signInVersion: field });
  const ping = recorder(() => new Response("OK"));
  await sendBackupPing(new URL("https://hc-ping.example.com/made-up-check"), "fail", "ok", { triggers: "ok", signInVersion: field, fetchImpl: ping.fetchImpl });
  return { line: lines[0], body: String(ping.calls[0].init?.body) };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the request (test 1)", () => {
  it("asks the project's own /auth/v1/health, GET, refusing redirects, never cached, with the publishable key as its only credential", async () => {
    const { calls, fetchImpl } = recorder(() => health(READ_SIGN_IN_VERSION));

    expect(await read(fetchImpl)).toBe(SIGN_IN_VERSION_OK);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${PROJECT}/auth/v1/health`);
    expect(calls[0].init).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(calls[0].init?.headers);
    expect([...headers]).toEqual([["apikey", PUBLISHABLE]]);
    expect(headers.has("authorization")).toBe(false);
    expect(calls[0].init?.body).toBeUndefined();
  });

  it.each([
    [`${PROJECT}/`, `${PROJECT}/auth/v1/health`],
    ["http://127.0.0.1:54321", "http://127.0.0.1:54321/auth/v1/health"],
    [` ${PROJECT} `, `${PROJECT}/auth/v1/health`],
  ])("builds the address from %j", (setting, address) => {
    expect(healthAddress(setting)?.href).toBe(address);
  });
});

describe("the comparison (test 2)", () => {
  it.each([
    [READ_SIGN_IN_VERSION, SIGN_IN_VERSION_OK],
    ["v2.202.0", `moved:${READ_SIGN_IN_VERSION}->v2.202.0`],
    ["v2.200.0", `moved:${READ_SIGN_IN_VERSION}->v2.200.0`],
    ["v2.199.0", `moved:${READ_SIGN_IN_VERSION}->v2.199.0`],
    ["v3.0.0", `moved:${READ_SIGN_IN_VERSION}->v3.0.0`],
  ])("reads %s as %s", async (live, field) => {
    expect(await read(recorder(() => health(live)).fetchImpl)).toBe(field);
  });

  it("is the version the README names, read on 31 December 2026", () => {
    expect(READ_SIGN_IN_VERSION).toBe("v2.201.0");
  });
});

describe("a reply with no plain version is not_a_version, and nothing of it gets through (test 3)", () => {
  const encoder = new TextEncoder();
  it.each<[string, () => Response]>([
    ["no v", () => health("2.201.0")],
    ["two numbers", () => health("v2.200")],
    ["a pre-release", () => health("v2.201.0-rc.1")],
    ["a leading zero", () => health("v02.201.0")],
    ["a trailing newline", () => health("v2.201.0\n")],
    ["a number of five digits", () => health("v2.20000.0")],
    ["the marker in the version", () => health(`v2.201.0 ${MARKER}`)],
    ["markup", () => health(`<b>v2.201.0</b><script>${MARKER}</script>`)],
    ["a number", () => health(2200)],
    ["null", () => health(null)],
    ["no version key", () => json({ name: `GoTrue ${MARKER}` })],
    ["an array", () => json(["v2.201.0", MARKER])],
    ["a string", () => json(`v2.201.0 ${MARKER}`)],
    ["a body that isn't JSON", () => new Response(`version: v2.201.0 ${MARKER}`, { status: 200 })],
    ["an empty body", () => new Response(null, { status: 200 })],
    ["bytes that aren't UTF-8", () => new Response(new Uint8Array([...encoder.encode('{"version":"v2.201.0","x":"'), 0xff, 0xfe, ...encoder.encode('"}')]), { status: 200 })],
  ])("with %s", async (_what, reply) => {
    const field = await read(recorder(reply).fetchImpl);

    expect(field).toBe(NOT_A_VERSION);
    const { line, body } = await whereItGoes(field);
    expect(JSON.parse(line).signInVersion).toBe(NOT_A_VERSION);
    expect(body.split("\n").at(-1)).toBe(`signInVersion=${NOT_A_VERSION}`);
    for (const text of [field, line, body]) expect(text).not.toContain(MARKER);
  });

  it("takes the version alone from a reply that holds more", async () => {
    const field = await read(recorder(() => json({ version: "v2.202.0", name: MARKER, description: MARKER, extra: { version: "v9.9.9" } })).fetchImpl);

    expect(field).toBe(`moved:${READ_SIGN_IN_VERSION}->v2.202.0`);
    const { line, body } = await whereItGoes(field);
    for (const text of [line, body]) expect(text).not.toContain(MARKER);
  });
});

describe("a read that fails is unreadable (test 4)", () => {
  it.each([401, 404, 500, 503, 204, 302])("with status %i, even when its body holds the version", async (status) => {
    const field = await read(recorder(() => new Response(status === 204 ? null : JSON.stringify({ version: READ_SIGN_IN_VERSION, error: MARKER }), { status })).fetchImpl);

    expect(field).toBe("unreadable");
    const { line, body } = await whereItGoes(field);
    for (const text of [line, body]) {
      expect(text).not.toContain(MARKER);
      expect(text).not.toContain(String(status));
    }
  });

  it("when fetch refuses a redirect or the network fails", async () => {
    // What fetch does with `redirect: "error"` when the answer is a redirect.
    expect(await read(recorder(() => Promise.reject(new TypeError(`fetch failed: redirect to ${MARKER}`))).fetchImpl)).toBe("unreadable");
    expect(await read(recorder(() => Promise.reject(new Error(`getaddrinfo ENOTFOUND ${MARKER}`))).fetchImpl)).toBe("unreadable");
  });

  it("when the headers never come: by its deadline, and the request is aborted", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const { fetchImpl } = recorder(({ init }) => {
      signal = init?.signal ?? undefined;
      // Never answers, even when aborted: the deadline must not rest on fetch.
      return new Promise<Response>(() => {});
    });
    let field: string | undefined;
    void read(fetchImpl).then((value) => (field = value));

    await vi.advanceTimersByTimeAsync(SIGN_IN_VERSION_TIMEOUT_MS - 1);
    expect(field).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(field).toBe("unreadable");
    expect(signal?.aborted).toBe(true);
  });

  it("when the body stalls after its headers: one deadline covers the body too", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const stalling = ({ init }: Request) => {
      signal = init?.signal ?? undefined;
      // The headers come at once, then the body's first bytes, then nothing more.
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"version":"v2.'));
          },
        }),
        { status: 200 },
      );
    };
    let field: string | undefined;
    void read(recorder(stalling).fetchImpl).then((value) => (field = value));

    await vi.advanceTimersByTimeAsync(SIGN_IN_VERSION_TIMEOUT_MS - 1);
    expect(field).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(field).toBe("unreadable");
    expect(signal?.aborted).toBe(true);
  });

  it("within the time it is given, when the run has less left", async () => {
    vi.useFakeTimers();
    let field: string | undefined;
    void read(recorder(() => new Promise<Response>(() => {})).fetchImpl, { timeoutMs: 1_200 }).then((value) => (field = value));

    await vi.advanceTimersByTimeAsync(1_199);
    expect(field).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(field).toBe("unreadable");
  });

  it("when the body is over 4 KiB, in one piece or in many, and stops reading it", async () => {
    const padded = (bytes: number) => {
      const text = JSON.stringify({ version: READ_SIGN_IN_VERSION, pad: "" });
      return JSON.stringify({ version: READ_SIGN_IN_VERSION, pad: "x".repeat(bytes - text.length) });
    };
    expect(new TextEncoder().encode(padded(HEALTH_REPLY_MAX_BYTES)).byteLength).toBe(HEALTH_REPLY_MAX_BYTES);

    expect(await read(recorder(() => new Response(padded(HEALTH_REPLY_MAX_BYTES), { status: 200 })).fetchImpl)).toBe(SIGN_IN_VERSION_OK);
    expect(await read(recorder(() => new Response(padded(HEALTH_REPLY_MAX_BYTES + 1), { status: 200 })).fetchImpl)).toBe("unreadable");

    let pulled = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024).fill(0x20));
      },
      cancel() {
        cancelled = true;
      },
    });
    expect(await read(recorder(() => new Response(endless, { status: 200 })).fetchImpl)).toBe("unreadable");
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(6);
  });

  it.each([
    ["no address", { url: undefined }],
    ["an empty address", { url: "" }],
    ["an address that isn't one", { url: "not an address" }],
    ["another protocol", { url: "ftp://madeupref.supabase.example.com" }],
    ["a user in the address", { url: "https://someone:made-up@madeupref.supabase.example.com" }],
    ["a query in the address", { url: `${PROJECT}?x=1` }],
    ["no publishable key", { publishableKey: undefined }],
    ["an empty publishable key", { publishableKey: "" }],
  ])("with %s, asks nothing and throws nothing", async (_what, overrides) => {
    const { fetchImpl } = recorder(() => health(READ_SIGN_IN_VERSION));

    expect(await read(fetchImpl, overrides)).toBe("unreadable");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("the field's fixed form (test 5)", () => {
  it.each(["ok", "unreadable", "not_a_version", "moved:v2.201.0->v2.202.0", "moved:v2.201.0->v2.199.0", "moved:v9999.9999.9999->v9999.9999.9999", "moved:v0.0.0->v1.0.0"])(
    "takes %s",
    (field) => {
      expect(isSignInVersionField(field)).toBe(true);
    },
  );

  it.each<[string, unknown]>([
    ["capitals", "OK"],
    ["a version alone", "v2.201.0"],
    ["one version", "moved:v2.201.0"],
    ["a version without its v", "moved:v2.201.0->2.202.0"],
    ["a pre-release", "moved:v2.201.0->v2.202.0-rc.1"],
    ["a trailing newline", "moved:v2.201.0->v2.202.0\n"],
    ["a second line", "ok\noutcome=store_error"],
    ["more after it", "moved:v2.201.0->v2.202.0;changed:a"],
    ["markup", "moved:v2.201.0-><b>v2.202.0</b>"],
    ["a trigger field", "missing:one_authenticator"],
    ["an account's id", "moved:v2.201.0->00000000-0000-4000-8000-00000000000a"],
    ["nothing", ""],
    ["over 40 characters", `moved:v9999.9999.9999->v9999.9999.9999${"0".repeat(3)}`],
    ["a number", 2200],
    ["null", null],
    ["an object", { version: "v2.201.0" }],
  ])("refuses %s", (_what, value) => {
    expect(isSignInVersionField(value)).toBe(false);
  });
});

describe("the README (test 6)", () => {
  it("names the version the team last read and the day it was read, as the code does", () => {
    expect(README).toContain(`The last release the team read is \`${READ_SIGN_IN_VERSION}\`, read on 31 December 2026.`);
  });

  it("says to report a move privately, through the Security tab, and not in a public issue (ruling (b))", () => {
    const start = README.indexOf("**If `signInVersion` isn't `ok`**");
    expect(start).toBeGreaterThan(0);
    const paragraph = README.slice(start, README.indexOf("\n\n", start));
    expect(paragraph).toContain("naming both versions, privately as SECURITY.md says: the repository's Security tab, \"Report a vulnerability\"");
    expect(paragraph).toContain("Don't put it in a public issue");
  });

  it("keeps recovery codes off until the team has read the authenticator removal steps again", () => {
    const rows = README.split("\n").filter((line) => line.startsWith("| Multi-factor authentication: recovery codes |"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("Off, if the dashboard shows them.");
    expect(rows[0]).toContain("Turning them on needs the team to read the sign-in service's steps for removing an authenticator app again first, because two protections rest on their being off");
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Capture writes one row and returns. It must never wait on the web or on a
// model. A signed-in capture must never hold the service key; the capture
// token path does, in one file, `token-context.ts`, which lint names as an
// allowed file. This test keeps the service client out of every other capture
// file, keeps the fetcher, the AI adapter and the worker out of all of them
// (but for the capture route's one import that starts a run after its reply),
// and catches a bare `fetch(` call.

const root = fileURLToPath(new URL("../../..", import.meta.url));

function sourcesUnder(directory: string): string[] {
  return readdirSync(join(root, directory), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".test.ts"))
    .map((entry) => join(entry.parentPath, entry.name));
}

const files = [...sourcesUnder("src/lib/capture"), ...sourcesUnder("src/app/api/capture"), join(root, "src/lib/auth/origin.ts")];

const SERVICE_CLIENT = "the service-key client";
const TOKEN_CONTEXT = "src/lib/capture/token-context.ts";

/** A file's code without its comment lines. */
function codeOf(file: string): string {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
}

// The second exception (USE-26): the capture route, and not the capture core,
// starts a worker run once its reply is on its way. It may name the worker in
// this one import and nowhere else; the module it names loads the worker only
// after the reply (src/lib/worker/after-reply.test.ts).
const CAPTURE_ROUTE = "src/app/api/capture/route.ts";
const RUN_AFTER_REPLY = 'import { startRunAfterReply } from "@/lib/worker/after-reply";';

function withoutRunAfterReply(name: string, code: string): string {
  return name === CAPTURE_ROUTE ? code.replace(RUN_AFTER_REPLY, "") : code;
}

const FORBIDDEN: [string, RegExp][] = [
  ["the page fetcher", /lib\/fetcher/],
  ["the AI adapter", /lib\/ai\b/],
  ["the worker", /lib\/worker/],
  [SERVICE_CLIENT, /supabase\/service/],
  ["the service key", /SUPABASE_SECRET_KEY|service_role/],
  ["a network call of its own", /\bfetch\s*\(/],
];

describe("capture code", () => {
  it("is found by this test", () => {
    const names = files.map((file) => file.slice(root.length));
    expect(names).toEqual(
      expect.arrayContaining([
        "src/lib/capture/capture.ts",
        "src/lib/capture/context.ts",
        "src/lib/capture/handlers.ts",
        "src/lib/capture/deps.ts",
        "src/app/api/capture/route.ts",
        "src/app/api/capture/upload/route.ts",
      ]),
    );
  });

  it.each(FORBIDDEN)("does not use %s", (what, pattern) => {
    for (const file of files) {
      const name = file.slice(root.length);
      // The one exception, and for this one pattern only (USE-17): a capture
      // token is not a database session, so the token context reaches the
      // database with the service client. Every other rule here applies to it.
      if (what === SERVICE_CLIENT && name === TOKEN_CONTEXT) continue;
      expect(pattern.test(withoutRunAfterReply(name, codeOf(file))), name).toBe(false);
    }
  });

  it("starts a worker run from the capture route only, through the one after-reply import", () => {
    const users = files.filter((file) => /lib\/worker/.test(codeOf(file))).map((file) => file.slice(root.length));
    expect(users).toEqual([CAPTURE_ROUTE]);
    expect(codeOf(join(root, CAPTURE_ROUTE))).toContain(RUN_AFTER_REPLY);
  });

  it("loads the service-key client in the token context and in no other capture file", () => {
    const users = files.filter((file) => /supabase\/service/.test(codeOf(file))).map((file) => file.slice(root.length));
    expect(users).toEqual([TOKEN_CONTEXT]);
  });

  it("does not let the session path reach the token context's client", () => {
    // The client is made inside the token context and is not among its exports.
    const code = codeOf(join(root, TOKEN_CONTEXT));
    expect(code).not.toMatch(/export\s+(const|let|var|function|async function)\s+\w*[cC]lient/);
    expect(code).not.toMatch(/export\s*\{[^}]*createServiceClient/);
    expect(codeOf(join(root, "src/lib/capture/context.ts"))).not.toMatch(/token-context/);
  });
});

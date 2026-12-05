import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Capture writes one row and returns. It must never wait on the web or on a
// model, and it must never hold the service key. Lint already refuses the
// service client outside the worker; this test also keeps the fetcher, the AI
// adapter and the worker out, and catches a bare `fetch(` call.

const root = fileURLToPath(new URL("../../..", import.meta.url));

function sourcesUnder(directory: string): string[] {
  return readdirSync(join(root, directory), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".test.ts"))
    .map((entry) => join(entry.parentPath, entry.name));
}

const files = [...sourcesUnder("src/lib/capture"), ...sourcesUnder("src/app/api/capture"), join(root, "src/lib/auth/origin.ts")];

const FORBIDDEN: [string, RegExp][] = [
  ["the page fetcher", /lib\/fetcher/],
  ["the AI adapter", /lib\/ai\b/],
  ["the worker", /lib\/worker/],
  ["the service-key client", /supabase\/service/],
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

  it.each(FORBIDDEN)("does not use %s", (_what, pattern) => {
    for (const file of files) {
      const code = readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .join("\n");
      expect(pattern.test(code), file.slice(root.length)).toBe(false);
    }
  });
});

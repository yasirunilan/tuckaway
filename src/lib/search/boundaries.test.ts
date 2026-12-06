import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Search reads one person's items with that person's own session. It must
// never hold the service key, never fetch a page, and never reach an AI
// provider except through the adapter in src/lib/ai/. Lint already refuses
// the service client outside the worker; this test also keeps the fetcher and
// the worker out, catches a bare `fetch(` on the server side, and keeps the
// query out of every address, log call and piece of markup.

const root = fileURLToPath(new URL("../../..", import.meta.url));

function sourcesUnder(directory: string): string[] {
  return readdirSync(join(root, directory), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".test.ts") && entry.name !== "testing.ts")
    .map((entry) => join(entry.parentPath, entry.name));
}

const server = [...sourcesUnder("src/lib/search"), ...sourcesUnder("src/app/api/search")].filter((file) => !file.endsWith("client.ts"));
const browser = [join(root, "src/lib/search/client.ts"), join(root, "src/app/(app)/search.tsx"), join(root, "src/app/(app)/item-row.tsx"), join(root, "src/app/(app)/wordmark.tsx")];

function code(file: string): string {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line))
    .join("\n");
}

const name = (file: string) => file.slice(root.length);

describe("search code", () => {
  it("is found by this test", () => {
    expect(server.map(name)).toEqual(
      expect.arrayContaining([
        "src/lib/search/search.ts",
        "src/lib/search/handlers.ts",
        "src/lib/search/deps.ts",
        "src/lib/search/meaning.ts",
        "src/lib/search/query.ts",
        "src/lib/search/log.ts",
        "src/app/api/search/route.ts",
      ]),
    );
  });

  it.each([
    ["the page fetcher", /lib\/fetcher/],
    ["the worker", /lib\/worker/],
    ["the service-key client", /supabase\/service/],
    ["the service key", /SUPABASE_SECRET_KEY|service_role/],
    ["a network call of its own", /\bfetch\s*\(/],
    ["a provider's package", /@ai-sdk\/|from "ai"/],
    ["the console, other than through its logger", /console\.(?!log\(line\))/],
  ])("does not use %s on the server side", (_what, pattern) => {
    for (const file of server) expect(pattern.test(code(file)), name(file)).toBe(false);
  });

  it("reaches the AI provider only through the adapter", () => {
    const imports = server.flatMap((file) => [...code(file).matchAll(/from "(@\/lib\/ai\/[^"]+)"/g)].map((match) => match[1]));
    // budget.ts holds the ceiling's settings and prices; it calls no provider.
    expect(new Set(imports)).toEqual(new Set(["@/lib/ai/adapter", "@/lib/ai/budget", "@/lib/ai/config"]));
  });

  it("offers POST only, so a query can never arrive in an address", () => {
    const route = code(join(root, "src/app/api/search/route.ts"));
    expect([...route.matchAll(/export (?:async function|const) (GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/g)].map((match) => match[1])).toEqual(["POST"]);
    // And the database call is never turned into a GET.
    for (const file of server) expect(/get:\s*true|head:\s*true/.test(code(file)), name(file)).toBe(false);
  });

  it.each([
    ["markup built from text", /dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML|<mark\b/],
    ["the address or the history", /searchParams|URLSearchParams|history\.(push|replace)State|location\.(hash|search|href)|router\.(push|replace)|useRouter/],
    ["storage in the browser", /localStorage|sessionStorage|indexedDB|document\.cookie/],
    ["the console", /console\./],
  ])("does not put the query or saved text into %s in the browser", (_what, pattern) => {
    for (const file of browser) expect(pattern.test(code(file)), name(file)).toBe(false);
  });

  it("sends its one request to the search endpoint and nowhere else", () => {
    const client = code(join(root, "src/lib/search/client.ts"));
    expect([...client.matchAll(/fetcher\(([^,]+),/g)].map((match) => match[1])).toEqual(['"/api/search"']);
  });
});

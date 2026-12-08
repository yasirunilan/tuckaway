import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// A capture, a retry, an analyze or an import check that starts a worker run does so after
// its reply, and loads the worker only then (src/lib/worker/after-reply.ts).
// This reads the build: the chunks each route's entry loads before it can
// answer, and the source files their source maps name. Those four routes must
// load no AI SDK, no page parser and no worker module up front; the worker route,
// which imports the worker directly, is the check that this test can see them.
// Needs `pnpm build`.

const SERVER = path.join(process.cwd(), ".next/server");
const WORKER_CODE = /parse5|@ai-sdk|node_modules\/\.pnpm\/ai@|src\/lib\/ai\/|src\/lib\/worker\/(start|run|enrich|queue|cleanup)\.ts/;

/** The source files of every chunk a route's entry loads before it runs. */
function eagerSources(route: string): string[] {
  const entry = readFileSync(path.join(SERVER, route), "utf8");
  const chunks = [...entry.matchAll(/R\.c\("server\/([^"]+)"\)/g)].map((match) => match[1]);
  expect(chunks.length, route).toBeGreaterThan(0);
  return chunks.flatMap((chunk) => {
    const map = path.join(SERVER, `${chunk}.map`);
    // Fails closed: a chunk with no source map cannot be checked.
    expect(existsSync(map), map).toBe(true);
    const json = JSON.parse(readFileSync(map, "utf8")) as { sources?: string[]; sections?: { map?: { sources?: string[] } }[] };
    return [...(json.sources ?? []), ...(json.sections ?? []).flatMap((section) => section.map?.sources ?? [])];
  });
}

describe("what a route loads before it answers", () => {
  it("includes the worker, the AI SDK and parse5 for the worker route", () => {
    const sources = eagerSources("app/api/worker/run/route.js");
    expect(sources.some((source) => /parse5/.test(source))).toBe(true);
    expect(sources.some((source) => /@ai-sdk|src\/lib\/ai\//.test(source))).toBe(true);
    expect(sources.some((source) => /src\/lib\/worker\/start\.ts/.test(source))).toBe(true);
  });

  it.each(["app/api/capture/route.js", "app/api/items/[id]/retry/route.js", "app/api/items/[id]/analyze/route.js", "app/api/imports/[id]/check/route.js"])("includes none of them for %s", (route) => {
    const sources = eagerSources(route);
    expect(sources.some((source) => /src\/lib\/worker\/after-reply\.ts/.test(source)), route).toBe(true);
    expect(sources.filter((source) => WORKER_CODE.test(source))).toEqual([]);
  });
});

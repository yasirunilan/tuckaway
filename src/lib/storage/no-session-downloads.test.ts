import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// USE-133, threat 239. Storage sends no signed-in session a file of the items
// bucket (`items_files_no_direct_reads`), so a session's download in the app
// would fail, and the only reads left are with the service key: the image
// route's one raw read and the worker's. This test keeps them where they
// are: a new raw storage read, a new `download()` or an image transform
// anywhere else in src/ is caught here and goes to review, where CLAUDE.md
// rule 2 applies.
//
// Test files are not read: they name these calls to show that they are
// refused.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function sources(): string[] {
  return readdirSync(path.join(root, "src"), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
}

const RULES = {
  // A raw request to storage's object routes: downloads, look-ups, listings.
  rawObjectRead: { pattern: /\/storage\/v1\/object\/|\/object\/authenticated\//, allowed: ["src/lib/storage/read-own-image.ts"] },
  // supabase-js's download. The export's own `deps.download(...)` fetches the app's image route, not storage.
  download: { pattern: /(?<!\bdeps)\.download\s*\(/, allowed: ["src/lib/worker/queue.ts"] },
  // Storage's image transforms, which send a file's bytes too.
  transform: { pattern: /render\/image|\btransform\s*:\s*\{/, allowed: [] as string[] },
} as const;

function found(files: Record<string, string>, pattern: RegExp): string[] {
  return Object.entries(files)
    .filter(([, text]) => pattern.test(text))
    .map(([file]) => file)
    .sort();
}

describe("no session download from storage (USE-133)", () => {
  const files = Object.fromEntries(sources().map((file) => [file, readFileSync(path.join(root, file), "utf8")]));

  it("reads the app's source, the image read and the worker included", () => {
    expect(Object.keys(files)).toEqual(expect.arrayContaining(["src/lib/storage/read-own-image.ts", "src/lib/worker/queue.ts", "src/lib/export/run.ts"]));
    expect(Object.keys(files).length).toBeGreaterThan(100);
  });

  it.each(Object.entries(RULES))("finds %s only where it is allowed", (_name, rule) => {
    expect(found(files, rule.pattern)).toEqual(rule.allowed);
  });

  it.each([
    ["a raw download", "rawObjectRead", "fetch(`${url}/storage/v1/object/authenticated/items/${path}`)"],
    ["a raw download by the short route", "rawObjectRead", "fetch(`${url}/storage/v1/object/items/${path}`)"],
    ["a path built from the storage base", "rawObjectRead", "fetch(`${storage}/object/authenticated/items/${path}`)"],
    ["the client's download", "download", "await supabase.storage.from('items').download(path)"],
    ["the client's download through a bucket", "download", "const bucket = client.storage.from(BUCKET);\nawait bucket.download (path);"],
    ["the raw transform route", "transform", "fetch(`${url}/storage/v1/render/image/authenticated/items/${path}?width=10`)"],
    ["the client's transform", "transform", "storage.from('items').download(path, { transform: { width: 10 } })"],
  ] as const)("would catch %s", (_what, rule, code) => {
    expect(found({ "src/lib/imagined.ts": code }, RULES[rule].pattern)).toEqual(["src/lib/imagined.ts"]);
  });

  it("leaves the export's own download of the app's image route alone", () => {
    expect(found({ "src/lib/imagined.ts": "await deps.download(link, image.bytes, signal)" }, RULES.download.pattern)).toEqual([]);
  });
});

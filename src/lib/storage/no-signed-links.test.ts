import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// USE-130, threat 206. A storage link signed for a file in the items bucket
// can be reused as the signature on storage's signed resumable upload route
// (storage-api v1.48), which opens uploads nothing counts. Pictures reach the
// browser through the app's own image route instead, and a storage policy
// stops a session from signing; the service key bypasses that policy, so the
// only thing that keeps the server from signing is that no code does. This
// test holds it: no source file in src/ or scripts/ may sign a storage link,
// for download or upload, by any of the client's methods or by the raw route.
//
// Test files are not read: they name these calls to show that they are
// refused. A helper that a test imports (`*-testing.ts`) is read like any
// other source.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const FOLDERS = ["src", "scripts"];
const SIGNING = [/\bcreateSignedUrls?\b/, /\bcreateSignedUploadUrl\b/, /\buploadToSignedUrl\b/, /\/object\/sign\//, /\/object\/upload\/sign\//];

function sources(): string[] {
  return FOLDERS.flatMap((folder) =>
    readdirSync(path.join(root, folder), { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile() && /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
      .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/")),
  );
}

function signers(files: Record<string, string>): string[] {
  return Object.entries(files)
    .filter(([, text]) => SIGNING.some((pattern) => pattern.test(text)))
    .map(([file]) => file)
    .sort();
}

describe("no storage link is signed (USE-130)", () => {
  it("reads the app's source and scripts, the image route's reader and the worker included", () => {
    const files = sources();
    expect(files).toEqual(expect.arrayContaining(["src/lib/storage/read-own-image.ts", "src/lib/worker/queue.ts", "src/lib/items/list.ts", "scripts/worker-run.mjs"]));
    expect(files.length).toBeGreaterThan(100);
  });

  it("finds no file that signs a link, for download or for upload", () => {
    const files = Object.fromEntries(sources().map((file) => [file, readFileSync(path.join(root, file), "utf8")]));
    expect(signers(files)).toEqual([]);
  });

  it.each([
    ["the client's single sign", "await supabase.storage.from('items').createSignedUrl(path, 60)"],
    ["the client's many-sign", "storage.from(BUCKET).createSignedUrls(paths, 600)"],
    ["an upload link", "storage.from(BUCKET).createSignedUploadUrl(path)"],
    ["an upload to a signed link", "storage.from(BUCKET).uploadToSignedUrl(path, token, file)"],
    ["the raw route", "fetch(`${url}/storage/v1/object/sign/items/${path}`, { method: 'POST' })"],
    ["the raw upload route", "fetch(`${url}/storage/v1/object/upload/sign/items/${path}`)"],
  ])("would catch %s", (_what, code) => {
    expect(signers({ "src/lib/imagined.ts": code })).toEqual(["src/lib/imagined.ts"]);
  });
});

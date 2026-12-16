import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { KEPT_OBJECT } from "./global-setup";
import { admin, anon, createAccount, deleteAccount, PNG, signInWithCode } from "./helpers";

// Test runs that share a stack must not fail each other's uploads through the
// local Storage service (USE-68). It keeps files in folders, and after a
// delete it removes each folder above the file that it finds empty, up to its
// root, recursively: when the last object of the bucket went, the bucket's
// folder went too, with any folder that another request had just made in it.
// The global setup keeps one object at the top of the bucket, so that its
// folder is never empty (tests/db/global-setup.ts).

const bucket = admin.storage.from("items");

const topLevel = async (client: SupabaseClient) => ((await client.storage.from("items").list("", { limit: 1000 })).data ?? []).map((entry) => entry.name);

describe("the object every test run keeps in the items bucket", () => {
  it("is at the top of the bucket, outside every account's folder", async () => {
    const { data, error } = await bucket.list("", { search: KEPT_OBJECT });
    expect(error).toBeNull();
    expect((data ?? []).map((entry) => ({ name: entry.name, type: entry.metadata?.mimetype }))).toEqual([{ name: KEPT_OBJECT, type: "application/octet-stream" }]);
  });

  it("is out of reach of an account and of a visitor, who can neither read, list nor delete it", async () => {
    const email = `stack-storage-${randomUUID()}@example.test`;
    const id = await createAccount(email);
    try {
      const signedIn = await signInWithCode(email);
      for (const client of [signedIn, anon]) {
        expect((await client.storage.from("items").download(KEPT_OBJECT)).data).toBeNull();
        expect(await topLevel(client)).not.toContain(KEPT_OBJECT);
        expect((await client.storage.from("items").remove([KEPT_OBJECT])).data ?? []).toEqual([]);
      }
      expect(await topLevel(admin)).toContain(KEPT_OBJECT);
    } finally {
      await deleteAccount(id);
    }
  });
});

describe("one run's last delete and another run's upload, at the same moment", () => {
  it("do not fail the upload", async () => {
    // Each writer stands for a run, in a folder of its own; every delete
    // empties that folder, as a file's last delete in a run does.
    const folders = Array.from({ length: 4 }, () => randomUUID());
    const failures: string[] = [];
    let rounds = 0;
    const end = Date.now() + 3000;
    try {
      await Promise.all(
        folders.map(async (folder) => {
          for (let n = 0; Date.now() < end; n++) {
            const name = `${folder}/${n}.png`;
            const uploaded = await bucket.upload(name, PNG, { contentType: "application/octet-stream" });
            if (uploaded.error) {
              failures.push(`upload: ${uploaded.error.message}`);
              continue;
            }
            const removed = await bucket.remove([name]);
            if (removed.error) failures.push(`remove: ${removed.error.message}`);
            rounds++;
          }
        }),
      );
    } finally {
      // Nothing of this test stays on the stack.
      for (const folder of folders) {
        const left = (await bucket.list(folder, { limit: 1000 })).data ?? [];
        if (left.length > 0) await bucket.remove(left.map((entry) => `${folder}/${entry.name}`));
      }
    }
    expect(failures).toEqual([]);
    // The writers did run. On a local stack they make 750 to 1,000 rounds in
    // these 3 seconds, and without the kept object about 1 upload in 330
    // failed with "No such file or directory".
    expect(rounds).toBeGreaterThan(100);
  });
});

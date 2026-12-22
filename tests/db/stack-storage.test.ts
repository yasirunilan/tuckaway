import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { KEPT_OBJECT } from "./global-setup";
import { admin, anon, createAccount, deleteAccount, PNG, signInWithCode } from "./helpers";

// Test runs that share a stack must not fail each other's uploads through the
// local Storage service (USE-68). It keeps files in folders, and after a
// delete it removes each folder above the file that it finds empty, up to its
// root. Its version of 7 December did so recursively: when the last object of
// the bucket went, the bucket's folder went too, with any folder that another
// request had just made in it. The global setup keeps one object at the top
// of the bucket, so that its folder is never empty (tests/db/global-setup.ts).
// The version in Supabase CLI 3.7.0 no longer loses an upload this way
// (USE-244), so the race test below and the kept object now guard against a
// version that brings the old removal back.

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

// Without the kept object, the Storage service of 7 December failed about 1
// upload in 330 with "No such file or directory". So the writers make enough
// rounds to catch that rate every time: 3,000 miss it about once in 9,000
// runs, where the 750 to 1,000 that a quiet stack made in the 3 seconds this
// test once took miss it once in 10 to 20. The service in Supabase CLI 3.7.0
// failed none in 48,000 rounds without the kept object (USE-244). A quiet
// stack makes the 3,000 rounds in about 10 seconds. A busy machine makes
// fewer rounds a second, and stops at the time limit instead: that only ends
// the run, so however few rounds fit, a good head passes (USE-244).
const RACE_ROUNDS = 3000;
const RACE_SECONDS = 30;

describe("one run's last delete and another run's upload, at the same moment", () => {
  it(
    "do not fail the upload",
    async () => {
      // Each writer stands for a run, in a folder of its own; every delete
      // empties that folder, as a file's last delete in a run does.
      const folders = Array.from({ length: 4 }, () => randomUUID());
      const failures: string[] = [];
      const rounds = folders.map(() => 0);
      let started = 0;
      const startedAt = performance.now();
      const end = startedAt + RACE_SECONDS * 1000;
      try {
        await Promise.all(
          folders.map(async (folder, writer) => {
            for (let n = 0; started < RACE_ROUNDS && performance.now() < end; n++) {
              started++;
              const name = `${folder}/${n}.png`;
              const uploaded = await bucket.upload(name, PNG, { contentType: "application/octet-stream" });
              if (uploaded.error) {
                failures.push(`upload: ${uploaded.error.message}`);
                continue;
              }
              const removed = await bucket.remove([name]);
              if (removed.error) failures.push(`remove: ${removed.error.message}`);
              rounds[writer]++;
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
      const total = rounds.reduce((sum, count) => sum + count, 0);
      // Straight to the run's output, so a passing run records how far it got.
      process.stdout.write(`${JSON.stringify({ measured: "upload race", rounds: total, of: RACE_ROUNDS, seconds: Number(((performance.now() - startedAt) / 1000).toFixed(1)) })}\n`);
      expect(failures).toEqual([]);
      // Every writer did run, whatever the pace.
      expect(rounds.every((count) => count > 0)).toBe(true);
    },
    (RACE_SECONDS + 60) * 1000,
  );
});

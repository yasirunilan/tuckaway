import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { A, B, REFUSED_PATHS } from "../storage-path-cases";
import { admin, createUserWithData, deleteUser, type TestUser } from "./helpers";

// The database check on items.file_path refuses the same paths as
// isInOwnFolder (src/lib/storage-path.ts) since USE-30. Before, it looked
// only for a literal "..", and a signed-in user could store a path that
// climbs out of their folder with a percent escape or a tab between the dots.
// The worker's own check stayed the only defence then, and stays in place now.
//
// The list of paths is the one every caller of isInOwnFolder is tested with,
// with A and B made into two real accounts.

// User A is the attacker in these tests. User B is the victim.
let a: TestUser;
let b: TestUser;

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("path-alice"), createUserWithData("path-bob")]);
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
});

// The list's upper-case case names a folder that is A's id in other letters.
const A_UPPER = A.toUpperCase().replace(/1/g, "A");

function real(path: string): string {
  return path.replaceAll(A_UPPER, a.id.toUpperCase()).replaceAll(A, a.id).replaceAll(B, b.id);
}

/** A file's path in A's folder. The folder and the slash are 37 bytes. */
const named = (name: string) => `${a.id}/${name}`;

// Postgres text cannot hold a NUL, so that path is refused before the check
// can see it, with a different code. Every other path is refused by the check.
const expectedCode = (path: string) => (path.includes("\0") ? "22P05" : "23514");

describe("the database check on items.file_path", () => {
  it("is given a real upper-case id, so that case means something", () => {
    expect(a.id.toUpperCase()).not.toBe(a.id);
  });

  it.each(REFUSED_PATHS)("refuses %s from the owner's own session", async (_name, path) => {
    const { data, error } = await a.client.from("items").insert({ kind: "image", file_path: real(path), skip_ai: true }).select("id");
    expect(data ?? []).toEqual([]);
    expect(error?.code).toBe(expectedCode(path));
  });

  it.each(REFUSED_PATHS)("refuses %s from the service key too", async (_name, path) => {
    const { data, error } = await admin.from("items").insert({ user_id: a.id, kind: "image", file_path: real(path), skip_ai: true }).select("id");
    expect(data ?? []).toEqual([]);
    expect(error?.code).toBe(expectedCode(path));
  });

  // The app's own paths have at most 78 bytes.
  it.each([
    ["129 bytes", () => named("a".repeat(129 - 37))],
    ["129 bytes in 83 letters", () => named("é".repeat(46))],
  ])("refuses a path of %s from the owner's own session, and from the service key", async (_name, make) => {
    const path = make();
    expect(Buffer.byteLength(path)).toBe(129);
    const own = await a.client.from("items").insert({ kind: "image", file_path: path, skip_ai: true }).select("id");
    const served = await admin.from("items").insert({ user_id: a.id, kind: "image", file_path: path, skip_ai: true }).select("id");
    for (const { data, error } of [own, served]) {
      expect(data ?? []).toEqual([]);
      expect(error?.code).toBe("23514");
      expect(error?.message).toContain("items_file_path_short");
    }
  });

  it("stored none of them", async () => {
    const { data, error } = await admin.from("items").select("file_path").eq("user_id", a.id).eq("kind", "image");
    expect(error).toBeNull();
    // Only the image every test user is created with.
    expect(data).toEqual([{ file_path: a.filePath }]);
  });

  // Without these, a check that refused everything would pass every test above.
  it.each([
    ["a file in the owner's folder", () => `${a.id}/${randomUUID()}.png`],
    ["a file in a folder inside the owner's folder", () => `${a.id}/sub/${randomUUID()}.webp`],
    ["a name with two dots that is not a climb", () => `${a.id}/${randomUUID()}..png`],
    ["a path of 128 bytes", () => named("a".repeat(128 - 37))],
    ["a path of 128 bytes in 83 letters", () => named("a" + "é".repeat(45))],
  ])("accepts %s", async (_name, make) => {
    const path = make();
    const { data, error } = await a.client.from("items").insert({ kind: "image", file_path: path, skip_ai: true }).select("id, file_path").single();
    expect(error).toBeNull();
    expect(data?.file_path).toBe(path);
    await admin.from("items").delete().eq("id", data!.id);
  });
});

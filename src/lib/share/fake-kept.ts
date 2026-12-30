import type { FakeCache } from "./fake-caches";

// Made-up shares and items from home that wait to be saved, as a later
// version is planned to write them (decision 201, USE-374), for the tests of
// emptying them (USE-389). Written out, not made with the app's code: this is
// what will be on a phone.

export const FIRST = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
export const SECOND = "b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e";

const IDS: Record<string, string> = { [FIRST]: "2d7f1a0c-4b6e-4e7f-8c8d-9b0c1d2e3f40", [SECOND]: "3e8a2b1d-5c7f-4f80-9d9e-0c1d2e3f4a5b", none: "4f9b3c2e-6d80-4a91-8eaf-1d2e3f4a5b6c" };

export type Kept = { share: string[]; record: string; home: string };

/** The keys of what is kept for an account, or for something that names none. */
export function keysOf(account: string | null): Kept {
  const id = IDS[account ?? "none"];
  return { share: [`/share/inbox/${id}/file`, `/share/inbox/${id}/meta`], record: `/share/record/${id}`, home: `/share/home/${id}/item` };
}

/** Puts one kept share with its file and its record, and one item from home, for `account`; null: naming no account. */
export async function keepFor(cache: FakeCache, account: string | null, now: number): Promise<Kept> {
  const keys = keysOf(account);
  const id = IDS[account ?? "none"];
  const named = account === null ? {} : { account };
  const kept = { id, receivedAt: now, title: "", text: "a made-up note", url: "", problem: null, fileType: "image/png", fileSize: 3, fileCount: 1, waitingSince: now, ...named };
  await cache.put(keys.share[0], new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }));
  await cache.put(keys.share[1], Response.json(kept));
  await cache.put(keys.record, Response.json({ kind: "picture", at: now, ...named }));
  await cache.put(keys.home, new Response("a made-up note", { headers: { "x-tuckaway-until": String(now + 60_000), ...(account === null ? {} : { "x-tuckaway-account": account }) } }));
  return keys;
}

/** Which account the phone remembers as signed in. */
export const REMEMBERED = "/share/state/account";
export async function remember(cache: FakeCache, account: string): Promise<void> {
  await cache.put(REMEMBERED, Response.json({ account }));
}

export const allOf = (kept: Kept) => [...kept.share, kept.record, kept.home];

import type { FakeCache } from "./fake-caches";
import type { ShareRecord } from "./kept";

// Made-up shares that wait to be saved, as the share worker writes them
// (decision 201), and items from home, as a later version is planned to
// (USE-374). For the tests of emptying them (USE-389), of showing them
// (USE-402, USE-403) and of saving them (USE-404). Written out, not made with
// the app's code: this is what is on a phone.

export const FIRST = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
export const SECOND = "b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e";

const IDS: Record<string, string> = { [FIRST]: "2d7f1a0c-4b6e-4e7f-8c8d-9b0c1d2e3f40", [SECOND]: "3e8a2b1d-5c7f-4f80-9d9e-0c1d2e3f4a5b", none: "4f9b3c2e-6d80-4a91-8eaf-1d2e3f4a5b6c" };

export type Kept = { share: string[]; record: string; home: string };

const DAY = 24 * 60 * 60 * 1000;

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
  await cache.put(keys.record, Response.json({ id, kind: "image", sharedAt: now, state: "ended", cause: "expired", until: now + 7 * DAY, dismissed: false, ...named }));
  await cache.put(keys.home, new Response("a made-up note", { headers: { "x-tuckaway-until": String(now + 60_000), ...(account === null ? {} : { "x-tuckaway-account": account }) } }));
  return keys;
}

/** Which account the phone remembers as signed in. */
export const REMEMBERED = "/share/state/account";
export async function remember(cache: FakeCache, account: string): Promise<void> {
  await cache.put(REMEMBERED, Response.json({ account }));
}

const SHARED = ["title", "text", "url"].map((field) => [field, `a made-up ${field}, never to be shown`]);

/** The id of the made-up share `n`. */
export const shareId = (n: number) => `5b2c9d1e-3f4a-4b6c-8d7e-9f0a1b2c3d${String(n).padStart(2, "0")}`;

/** Puts share `n` of `account`, which waits to be saved. */
export async function keepShare(cache: FakeCache, n: number, account: string, at: number): Promise<void> {
  const kept = { id: shareId(n), receivedAt: at, ...Object.fromEntries(SHARED), problem: null, fileType: null, fileSize: null, fileCount: 0, waitingSince: at, account, kind: "note" };
  await cache.put(`/share/inbox/${shareId(n)}/meta`, Response.json(kept));
}

/** Puts what became of share `n`: a link of `account` whose 24 hours passed, which the phone found at once, unless `change` says otherwise. */
export async function keepRecord(cache: FakeCache, n: number, account: string, sharedAt: number, change: Partial<Omit<ShareRecord, "cause">> & { cause?: string | null } = {}): Promise<void> {
  await cache.put(`/share/record/${shareId(n)}`, Response.json({ id: shareId(n), account, kind: "link", sharedAt, state: "ended", cause: "expired", until: sharedAt + 8 * DAY, dismissed: false, ...change }));
}

/** Share `n` of `account`, which waited, is saved now, as the worker leaves it. */
export async function saveKept(cache: FakeCache, n: number, account: string, sharedAt: number): Promise<void> {
  await cache.delete(`/share/inbox/${shareId(n)}/meta`);
  await keepRecord(cache, n, account, sharedAt, { state: "saved", cause: null, until: sharedAt + DAY });
}

export const allOf = (kept: Kept) => [...kept.share, kept.record, kept.home];

/** Puts one share that waits for the share page, as the worker holds it today, and gives back its description's key. */
export async function holdFor(cache: FakeCache, id: string, now: number): Promise<string> {
  const key = `/share/inbox/${id}/meta`;
  await cache.put(key, Response.json({ id, receivedAt: now, title: "", text: "a made-up note", url: "", problem: null, fileType: null, fileSize: null, fileCount: 0 }));
  return key;
}

/** What a sign-out leaves for the sign-in page to say (USE-403) is under this address: a note for each time the phone was emptied (USE-404). */
export const NOTE = "/share/state/signed-out";
const isNote = (path: string) => path.startsWith(`${NOTE}/`);

/** Puts a note there, or what is stored in place of one. */
export async function leaveNote(cache: FakeCache, note: unknown): Promise<void> {
  await cache.put(`${NOTE}/${crypto.randomUUID()}`, typeof note === "string" ? new Response(note) : Response.json(note));
}

/** The notes that are there, each as it is stored. */
export async function notesOf(cache: FakeCache): Promise<unknown[]> {
  return Promise.all(cache.paths().filter(isNote).map(async (path) => (await cache.match(path))!.json()));
}

/** What is stored, as `paths` gives it, with each note as `NOTE`: its own address is a different one every time. */
export const pathsOf = (cache: FakeCache) => cache.paths().map((path) => (isNote(path) ? NOTE : path));

/** The id of the share that `keepFor` keeps for an account. */
export const shareOf = (account: string) => IDS[account];

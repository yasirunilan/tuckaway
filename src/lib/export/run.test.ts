import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import type { Downloaded, DownloadFailure, ExportPlan, LinksResult, Result, SessionVerdict } from "./client";
import type { ExportRow } from "./record";
import { createExportRun, RETRY_WAITS_MS, shareDone, type ExportRun, type ExportState, type RunDeps } from "./run";
import { sniffImage } from "@/lib/images/sniff";
import { crc32 } from "./zip";

const folder = mkdtempSync(path.join(tmpdir(), "export-run-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const ASOF = "2026-12-06T12:00:00.000000Z";

function row(n: number, kind: ExportRow["kind"]): ExportRow {
  return {
    id: id(n),
    kind,
    status: "ready",
    createdAt: ASOF,
    updatedAt: ASOF,
    url: kind === "link" ? `https://example.com/${n}` : null,
    finalUrl: null,
    sharedTitle: null,
    note: kind === "note" ? `note ${n}` : null,
    analyze: true,
    unreadable: false,
    description: null,
    edited: null,
  };
}

/** Two image parts: images 2 and 3 in part 1, image 4 in part 2. Item 5 is an image whose file is missing. */
function plan(): ExportPlan {
  return {
    asOf: ASOF,
    items: 5,
    images: 3,
    bytes: PNG.length * 3,
    missingIds: [id(5)],
    parts: [
      { number: 1, bytes: PNG.length * 2, images: [{ id: id(2), bytes: PNG.length }, { id: id(3), bytes: PNG.length }] },
      { number: 2, bytes: PNG.length, images: [{ id: id(4), bytes: PNG.length }] },
    ],
    imageAllowance: { left: 4000, fullExportFrom: "2026-12-06", cap: 4000, today: "2026-12-06", week: [] },
  };
}

type Harness = {
  run: ExportRun;
  blobs: Map<string, Blob>;
  revoked: string[];
  linked: string[][];
  sleeps: number[];
  downloads: string[];
  set: {
    plan?: () => Result<ExportPlan>;
    items?: (cursor: string | null) => Result<{ items: ExportRow[]; nextCursor: string | null }>;
    links?: (ids: readonly string[]) => LinksResult;
    download?: (link: string) => Downloaded | DownloadFailure;
    session?: () => SessionVerdict;
  };
};

function harness(): Harness {
  const blobs = new Map<string, Blob>();
  const revoked: string[] = [];
  const linked: string[][] = [];
  const sleeps: number[] = [];
  const downloads: string[] = [];
  const set: Harness["set"] = {};
  const image = (): Downloaded => ({ blob: new Blob([PNG]), crc: crc32(PNG), bytes: PNG.length, sniffed: sniffImage(PNG) });
  const deps: RunDeps = {
    plan: async () => (set.plan ? set.plan() : { ok: true, value: plan() }),
    items: async (_asOf, cursor) =>
      set.items
        ? set.items(cursor)
        : cursor === null
          ? { ok: true, value: { items: [row(1, "link"), row(2, "image"), row(3, "image")], nextCursor: "page-2" } }
          : { ok: true, value: { items: [row(4, "image"), row(5, "image")], nextCursor: null } },
    links: async (ids) => {
      linked.push([...ids]);
      return set.links ? set.links(ids) : { ok: true, value: { links: ids.map((one) => ({ id: one, link: `https://storage.example/${one}` })) } };
    },
    download: async (link) => {
      downloads.push(link);
      return set.download ? set.download(link) : image();
    },
    sleep: async (ms) => void sleeps.push(ms),
    session: async () => (set.session ? set.session() : "same"),
    now: () => Date.parse("2026-12-06T12:00:00Z"),
    createUrl: (blob) => {
      const url = `blob:test/${blobs.size + 1}`;
      blobs.set(url, blob);
      return url;
    },
    revokeUrl: (url) => void revoked.push(url),
  };
  return { run: createExportRun(deps), blobs, revoked, linked, sleeps, downloads, set };
}

/** Wait until the run reaches `phase`. */
async function until(run: ExportRun, phase: ExportState["phase"]): Promise<ExportState> {
  for (let tries = 0; tries < 200; tries++) {
    if (run.get().phase === phase) return run.get();
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`never reached ${phase}; at ${run.get().phase}`);
}

async function entries(blob: Blob, name: string): Promise<{ names: string[]; read(entry: string): string }> {
  const file = path.join(folder, name);
  writeFileSync(file, Buffer.from(await blob.arrayBuffer()));
  expect(execFileSync("unzip", ["-tq", file]).toString()).toMatch(/No errors detected/);
  return {
    names: execFileSync("unzip", ["-Z1", file]).toString().trim().split("\n"),
    read: (entry) => execFileSync("unzip", ["-p", file, entry]).toString(),
  };
}

function heldUrl(state: ExportState): string {
  if (!("file" in state) || !state.file) throw new Error(`no file in ${state.phase}`);
  return state.file.url;
}

describe("an export, part by part", () => {
  it("counts, then builds part 1 with the items, saves, builds part 2 only when asked, and finishes", async () => {
    const { run, blobs, revoked, linked } = harness();
    run.count();
    await until(run, "ready");
    run.start(true);
    const ready = await until(run, "part_ready");
    if (ready.phase !== "part_ready") throw new Error();
    expect(ready.file.name).toMatch(/^tuckaway-export-\d{4}-\d{2}-\d{2}-part-1-of-2\.zip$/);
    expect(ready.failedIds).toEqual([]);

    const first = await entries(blobs.get(ready.file.url)!, "part1.zip");
    expect(first.names).toEqual(["README.txt", "items.json", "bookmarks.html", `images/${id(2)}.png`, `images/${id(3)}.png`, "images.json"]);
    const itemsJson = JSON.parse(first.read("items.json"));
    expect(itemsJson).toMatchObject({ format: "tuckaway-export", version: 1, parts: 2, imagesIncluded: true });
    expect(itemsJson.items.map((item: { id: string }) => item.id)).toEqual([id(1), id(2), id(3), id(4), id(5)]);
    expect(itemsJson.items[3].image).toEqual({ part: 2, bytes: PNG.length, missing: false, leftOut: false });
    expect(itemsJson.items[4].image).toEqual({ part: null, bytes: null, missing: true, leftOut: false });
    expect(first.read("bookmarks.html")).toContain(`HREF="https://example.com/1"`);
    expect(JSON.parse(first.read("images.json"))).toEqual({ part: 1, images: [{ id: id(2), file: `images/${id(2)}.png`, type: "image/png", bytes: PNG.length }, { id: id(3), file: `images/${id(3)}.png`, type: "image/png", bytes: PNG.length }] });

    run.sent();
    const saved = await until(run, "part_saved");
    // The built part stays until the next one starts, so it can be saved again.
    expect(revoked).toEqual([]);
    expect(shareDone(saved)).toBeCloseTo(2 / 3);

    run.next();
    expect(revoked).toEqual([ready.file.url]);
    const second = await until(run, "part_ready");
    const part2 = await entries(blobs.get(heldUrl(second))!, "part2.zip");
    expect(part2.names).toEqual([`images/${id(4)}.png`, "images.json"]);
    expect(linked).toEqual([[id(2), id(3)], [id(4)]]);

    run.sent();
    const done = await until(run, "done");
    if (done.phase !== "done") throw new Error();
    expect(done.sent).toEqual({ parts: 2, images: 3, failed: 0, notClean: 0, bytes: PNG.length * 3, unreadable: 0 });
    run.release();
    expect(revoked).toEqual([ready.file.url, heldUrl(second)]);
  });

  it("tries a failed image twice more, after 2 and 10 seconds, with new links, then lists it in missing.json", async () => {
    const h = harness();
    h.set.download = (link) => (link.endsWith(id(3)) ? "failed" : { blob: new Blob([PNG]), crc: crc32(PNG), bytes: PNG.length, sniffed: sniffImage(PNG) });
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    if (ready.phase !== "part_ready") throw new Error();
    expect(h.sleeps).toEqual([...RETRY_WAITS_MS]);
    expect(h.linked).toEqual([[id(2), id(3)], [id(3)], [id(3)]]);
    expect(ready.failedIds).toEqual([id(3)]);
    expect(ready.counts).toMatchObject({ images: 1, failed: 1 });
    const zip = await entries(h.blobs.get(ready.file.url)!, "missing.zip");
    expect(zip.names).toContain("missing.json");
    expect(JSON.parse(zip.read("missing.json"))).toEqual({ part: 1, missing: [id(3)] });

    // "Try the 1 again" fetches only that image, and keeps the one already held.
    h.set.download = () => ({ blob: new Blob([PNG]), crc: crc32(PNG), bytes: PNG.length, sniffed: sniffImage(PNG) });
    h.downloads.length = 0;
    h.run.retryMissing();
    expect(h.revoked).toEqual([ready.file.url]);
    const again = await until(h.run, "part_ready");
    if (again.phase !== "part_ready") throw new Error();
    expect(h.downloads).toEqual([`https://storage.example/${id(3)}`]);
    expect(again.failedIds).toEqual([]);
    expect((await entries(h.blobs.get(again.file.url)!, "again.zip")).names).not.toContain("missing.json");
  });

  it("leaves out an image that can't be cleaned at once, never tries it again, and names it in missing.json (USE-58)", async () => {
    const h = harness();
    h.set.download = (link) => (link.endsWith(id(3)) ? "not_clean" : { blob: new Blob([PNG]), crc: crc32(PNG), bytes: PNG.length, sniffed: sniffImage(PNG) });
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    if (ready.phase !== "part_ready") throw new Error();
    // No wait and no second link: another try would fetch the same bytes.
    expect(h.sleeps).toEqual([]);
    expect(h.linked).toEqual([[id(2), id(3)]]);
    expect(ready.failedIds).toEqual([]);
    expect(ready.notCleanIds).toEqual([id(3)]);
    expect(ready.counts).toMatchObject({ images: 1, failed: 0 });
    const zip = await entries(h.blobs.get(ready.file.url)!, "notclean.zip");
    expect(zip.names).not.toContain(`images/${id(3)}.png`);
    expect(JSON.parse(zip.read("missing.json"))).toEqual({ part: 1, missing: [id(3)] });

    h.run.sent();
    const saved = await until(h.run, "part_saved");
    expect(saved.phase === "part_saved" && saved.sent).toEqual({ parts: 1, images: 1, failed: 0, notClean: 1, bytes: PNG.length * 2, unreadable: 0 });
  });

  it("tries again only the images that couldn't be downloaded, and one that arrives whole but can't be cleaned moves to can't be exported", async () => {
    const h = harness();
    let round = 0;
    // Image 2 can't be cleaned; image 3 fails three times, then arrives whole and can't be cleaned either.
    h.set.download = (link) => (link.endsWith(id(2)) ? "not_clean" : link.endsWith(id(3)) ? (++round <= 3 ? "failed" : "not_clean") : { blob: new Blob([PNG]), crc: crc32(PNG), bytes: PNG.length, sniffed: sniffImage(PNG) });
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    if (ready.phase !== "part_ready") throw new Error();
    expect(ready.failedIds).toEqual([id(3)]);
    expect(ready.notCleanIds).toEqual([id(2)]);
    expect(JSON.parse((await entries(h.blobs.get(ready.file.url)!, "both.zip")).read("missing.json"))).toEqual({ part: 1, missing: [id(3), id(2)] });

    h.downloads.length = 0;
    h.run.retryMissing();
    const again = await until(h.run, "part_ready");
    if (again.phase !== "part_ready") throw new Error();
    expect(h.downloads).toEqual([`https://storage.example/${id(3)}`]);
    expect(again.failedIds).toEqual([]);
    expect(again.notCleanIds).toEqual([id(2), id(3)]);
    expect(JSON.parse((await entries(h.blobs.get(again.file.url)!, "moved.zip")).read("missing.json"))).toEqual({ part: 1, missing: [id(2), id(3)] });
  });

  it("counts each image at its planned size while building, so the bar fills even when clean copies are smaller", async () => {
    const h = harness();
    const smaller = PNG.subarray(0, PNG.length - 2);
    h.set.download = () => ({ blob: new Blob([smaller]), crc: crc32(smaller), bytes: smaller.length, sniffed: sniffImage(PNG) });
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    if (ready.phase !== "part_ready") throw new Error();
    expect(ready.counts).toMatchObject({ images: 2, bytes: PNG.length * 2, bytesTotal: PNG.length * 2 });
    // The zip holds the clean copies as they are.
    expect(JSON.parse((await entries(h.blobs.get(ready.file.url)!, "smaller.zip")).read("images.json")).images[0].bytes).toBe(smaller.length);
  });

  it("treats an id the links endpoint leaves out as not downloadable", async () => {
    const h = harness();
    h.set.links = (ids) => ({ ok: true, value: { links: ids.filter((one) => one !== id(2)).map((one) => ({ id: one, link: `https://storage.example/${one}` })) } });
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    expect(ready.phase === "part_ready" && ready.failedIds).toEqual([id(2)]);
  });

  it("stops everything and drops the held part when a reply is for another account", async () => {
    const h = harness();
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    h.run.sent();
    await until(h.run, "part_saved");
    h.set.links = () => ({ ok: false, error: "account_changed" });
    h.run.next();
    await until(h.run, "account_changed");
    expect(h.revoked).toContain(heldUrl(ready));
    expect(h.run.get()).toEqual({ phase: "account_changed" });
  });

  it("asks the session before each Save, and hands over nothing once the tab belongs to another account", async () => {
    const h = harness();
    let asked = 0;
    let verdict: SessionVerdict = "same";
    h.set.session = () => (asked++, verdict);
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    expect(await h.run.save()).toBe((ready as { file: unknown }).file);
    h.run.sent();
    const saved = await until(h.run, "part_saved");
    // Another tab signs out and in as someone else while part 1 waits to be saved again.
    verdict = "account_changed";
    expect(await h.run.save()).toBeNull();
    expect(asked).toBe(2);
    expect(h.run.get()).toEqual({ phase: "account_changed" });
    expect(h.revoked).toEqual([heldUrl(saved)]);
  });

  it("drops a held part and says signed out when the session has ended before Save", async () => {
    const h = harness();
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    h.set.session = () => "signed_out";
    expect(await h.run.save()).toBeNull();
    expect(h.run.get()).toEqual({ phase: "signed_out", sent: { parts: 0, images: 0, failed: 0, notClean: 0, bytes: 0, unreadable: 0 } });
    expect(h.revoked).toEqual([heldUrl(ready)]);
  });

  it("still saves offline, when the session cannot be asked", async () => {
    const h = harness();
    h.set.session = () => "unknown";
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    expect(await h.run.save()).toBe((ready as { file: unknown }).file);
  });

  it("drops what it holds as soon as it hears the session changed, before any Save", async () => {
    const h = harness();
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    await h.run.verifySession();
    expect(h.run.get().phase).toBe("part_ready");
    h.set.session = () => "account_changed";
    await h.run.verifySession();
    expect(h.run.get()).toEqual({ phase: "account_changed" });
    expect(h.revoked).toEqual([heldUrl(ready)]);
  });

  it("stops at the weekly limit, saying from which day the rest fits", async () => {
    const h = harness();
    h.set.links = () => ({ ok: false, error: "export_limit", allowance: { cap: 4000, today: "2026-12-06", week: [{ day: "2026-12-01", images: 4000 }] } });
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const stopped = await until(h.run, "limit");
    expect(stopped.phase === "limit" && stopped.from).toBe("2026-12-08");
  });

  it("stops after the retries when the app keeps failing, and can build the same part again", async () => {
    const h = harness();
    let fail = true;
    h.set.items = (cursor) => (fail ? { ok: false, error: "server" } : { ok: true, value: { items: [row(1, "link")], nextCursor: cursor ? null : null } });
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    await until(h.run, "stopped");
    expect(h.sleeps).toEqual([...RETRY_WAITS_MS]);
    fail = false;
    h.run.retryPart();
    await until(h.run, "part_ready");
  });

  it("goes to signed out when the session has ended", async () => {
    const h = harness();
    h.set.items = () => ({ ok: false, error: "signed_out" });
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    expect(await until(h.run, "signed_out")).toEqual({ phase: "signed_out", sent: { parts: 0, images: 0, failed: 0, notClean: 0, bytes: 0, unreadable: 0 } });
  });

  it("waits while offline, without spending a try, and carries on when back online", async () => {
    const h = harness();
    let offline = true;
    h.set.download = () => (offline ? "network" : { blob: new Blob([PNG]), crc: crc32(PNG), bytes: PNG.length, sniffed: sniffImage(PNG) });
    h.run.count();
    await until(h.run, "ready");
    h.run.setOnline(false);
    h.run.start(true);
    for (let tries = 0; tries < 200; tries++) {
      const state = h.run.get();
      if (state.phase === "building" && state.offline && h.downloads.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const paused = h.run.get();
    expect(paused.phase === "building" && paused.offline).toBe(true);
    offline = false;
    h.run.setOnline(true);
    const ready = await until(h.run, "part_ready");
    expect(ready.phase === "part_ready" && ready.failedIds).toEqual([]);
    expect(h.sleeps).toEqual([]);
  });

  it("builds an export without images as one file, asking for no links", async () => {
    const h = harness();
    h.run.count();
    await until(h.run, "ready");
    h.run.start(false);
    const ready = await until(h.run, "part_ready");
    if (ready.phase !== "part_ready") throw new Error();
    expect(ready.file.name).toMatch(/^tuckaway-export-\d{4}-\d{2}-\d{2}\.zip$/);
    expect(h.linked).toEqual([]);
    const zip = await entries(h.blobs.get(ready.file.url)!, "noimages.zip");
    expect(zip.names).toEqual(["README.txt", "items.json", "bookmarks.html"]);
    const json = JSON.parse(zip.read("items.json"));
    expect(json).toMatchObject({ parts: 1, imagesIncluded: false });
    expect(json.items[1].image).toEqual({ part: null, bytes: null, missing: false, leftOut: true });
    h.run.sent();
    await until(h.run, "done");
  });

  it("finishes with items that can't be read in items.json, marked, with an image's place, out of bookmarks.html, and counted (USE-136)", async () => {
    const h = harness();
    const unreadable = (n: number, kind: ExportRow["kind"]): ExportRow => ({ ...row(n, kind), url: null, note: null, unreadable: true });
    h.set.items = (cursor) =>
      cursor === null
        ? { ok: true, value: { items: [unreadable(1, "link"), row(2, "image"), unreadable(3, "image")], nextCursor: "page-2" } }
        : { ok: true, value: { items: [row(4, "image"), row(5, "image")], nextCursor: null } };
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    const zip = await entries(h.blobs.get(heldUrl(ready))!, "unreadable.zip");
    const items = JSON.parse(zip.read("items.json")).items;
    expect(items[0]).toMatchObject({ id: id(1), kind: "link", url: null, note: null, unreadable: true, description: null, edited: null });
    // Its picture is still in the export, in its part.
    expect(items[2]).toMatchObject({ id: id(3), unreadable: true, image: { part: 1, bytes: PNG.length, missing: false, leftOut: false } });
    expect(zip.names).toContain(`images/${id(3)}.png`);
    expect(items.filter((item: { unreadable: boolean }) => item.unreadable)).toHaveLength(2);
    expect(zip.read("bookmarks.html")).not.toContain("example.com/1");
    h.run.sent();
    await until(h.run, "part_saved");
    h.run.next();
    await until(h.run, "part_ready");
    h.run.sent();
    const done = await until(h.run, "done");
    // Counted once, from part 1's items.json, however many parts there are.
    expect(done.phase === "done" && done.sent.unreadable).toBe(2);
  });

  it("cancels back to counting, dropping what is held", async () => {
    const h = harness();
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    h.run.cancel();
    expect(h.revoked).toEqual([heldUrl(ready)]);
    await until(h.run, "ready");
  });

  it("says when there is nothing to export, too much, or no answer", async () => {
    for (const [answer, phase] of [
      [{ ok: true, value: { ...plan(), items: 0 } }, "empty"],
      [{ ok: false, error: "too_large" }, "too_large"],
      [{ ok: false, error: "network" }, "count_failed"],
      [{ ok: false, error: "account_changed" }, "account_changed"],
    ] as const) {
      const h = harness();
      h.set.plan = () => answer as Result<ExportPlan>;
      h.run.count();
      await until(h.run, phase);
    }
  });
});

describe("the export turned away for the account's request limits (USE-116)", () => {
  const slowDown = (retryAfter: number) => ({ retryAfter, forTheDay: retryAfter > 60, resetsAt: "2026-12-07T00:00:00.000Z", at: Date.parse("2026-12-06T12:00:00Z") });

  it("says so when counting is turned away, for a minute or for the day", async () => {
    for (const wait of [30, 9000]) {
      const h = harness();
      h.set.plan = () => ({ ok: false, error: "slow_down", slowDown: slowDown(wait) });
      h.run.count();
      expect(await until(h.run, "count_failed")).toEqual({ phase: "count_failed", reason: "slow_down", slowDown: slowDown(wait) });
    }
  });

  it("waits a minute out while building, says it is waiting meanwhile, and carries on without spending a try", async () => {
    const h = harness();
    let refusals = 2;
    const waiting: boolean[] = [];
    h.set.links = (ids) => (refusals-- > 0 ? { ok: false, error: "slow_down", slowDown: slowDown(40) } : { ok: true, value: { links: ids.map((one) => ({ id: one, link: `https://storage.example/${one}` })) } });
    h.run.subscribe(() => {
      const now = h.run.get();
      if (now.phase === "building") waiting.push(now.waiting === true);
    });
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    await until(h.run, "part_ready");
    expect(h.sleeps).toEqual([40_000, 40_000]);
    expect(waiting).toContain(true);
    expect(waiting.at(-1)).toBe(false);
  });

  it("stops for the day, letting go of what it held, with the parts already saved", async () => {
    const h = harness();
    h.set.items = () => ({ ok: false, error: "slow_down", slowDown: slowDown(9000) });
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const stopped = await until(h.run, "slowed");
    expect(stopped.phase === "slowed" && stopped.slowDown).toEqual(slowDown(9000));
    expect(stopped.phase === "slowed" && stopped.sent.parts).toBe(0);
    expect(stopped.phase === "slowed" && stopped.limit).toBe("exporting");
    expect(h.sleeps).toEqual([]);
  });

  // USE-130: each image is a request to the image route, counted against the image limit.
  it("waits a minute's image refusal out without spending a try, and fetches that image again", async () => {
    const h = harness();
    let refusals = 1;
    const image: Downloaded = { blob: new Blob([PNG]), crc: crc32(PNG), bytes: PNG.length, sniffed: sniffImage(PNG) };
    h.set.download = () => (refusals-- > 0 ? { slowDown: slowDown(20) } : image);
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    expect(h.sleeps).toEqual([20_000]);
    expect(ready.phase === "part_ready" && ready.failedIds).toEqual([]);
    // The refused image was fetched again: three downloads for two images.
    expect(h.downloads).toHaveLength(3);
  });

  it("stops for the day on an image refusal, naming the image limit", async () => {
    const h = harness();
    h.set.download = () => ({ slowDown: slowDown(9000) });
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const stopped = await until(h.run, "slowed");
    expect(stopped.phase === "slowed" && stopped.limit).toBe("images");
    expect(stopped.phase === "slowed" && stopped.slowDown).toEqual(slowDown(9000));
    expect(h.sleeps).toEqual([]);
  });
});

// USE-162: the busy answer is waited out and the same request sent again, with
// its own note, spending no try and never saying the minute's words.
describe("the export while Tuckaway is busy", () => {
  it("waits while building, says it is busy meanwhile, and sends the same request again", async () => {
    const h = harness();
    let refusals = RETRY_WAITS_MS.length + 1;
    const notes: { busy: boolean; waiting: boolean }[] = [];
    h.set.links = (ids) => (refusals-- > 0 ? { ok: false, error: "session_busy", retryAfter: 60 } : { ok: true, value: { links: ids.map((one) => ({ id: one, link: `https://storage.example/${one}` })) } });
    h.run.subscribe(() => {
      const now = h.run.get();
      if (now.phase === "building") notes.push({ busy: now.busy === true, waiting: now.waiting === true });
    });
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    // More waits than tries: none was spent.
    expect(h.sleeps).toEqual(Array(RETRY_WAITS_MS.length + 1).fill(60_000));
    expect(ready.phase === "part_ready" && ready.failedIds).toEqual([]);
    expect(notes.some((note) => note.busy)).toBe(true);
    expect(notes.some((note) => note.waiting)).toBe(false);
    expect(notes.at(-1)?.busy).toBe(false);
  });

  it("waits on an image download, and fetches that image again", async () => {
    const h = harness();
    let refusals = 1;
    const image: Downloaded = { blob: new Blob([PNG]), crc: crc32(PNG), bytes: PNG.length, sniffed: sniffImage(PNG) };
    h.set.download = () => (refusals-- > 0 ? { sessionBusy: { retryAfter: 30 } } : image);
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    expect(h.sleeps).toEqual([30_000]);
    expect(ready.phase === "part_ready" && ready.failedIds).toEqual([]);
    expect(h.downloads).toHaveLength(3);
  });

  // USE-226: the count's own busy line (B36), and still no try of its own: "Try again" sends it.
  it("says the count met busy, and never counts again by itself", async () => {
    const h = harness();
    h.set.plan = () => ({ ok: false, error: "session_busy", retryAfter: 60 });
    h.run.count();
    expect(await until(h.run, "count_failed")).toEqual({ phase: "count_failed", reason: "session_busy" });
    expect(h.sleeps).toEqual([]);
  });

  it("keeps today's server words for any other failure of the count", async () => {
    const h = harness();
    h.set.plan = () => ({ ok: false, error: "server" });
    h.run.count();
    expect(await until(h.run, "count_failed")).toEqual({ phase: "count_failed", reason: "server" });
  });
});

describe("the export ended by the account's image allowance (USE-166)", () => {
  const RESETS = "2027-01-24T00:00:00.000Z";
  const image = (): Downloaded => ({ blob: new Blob([PNG]), crc: crc32(PNG), bytes: PNG.length, sniffed: sniffImage(PNG) });

  it("finishes the part being built with what arrived, makes it the last, and names every image not exported in its missing.json and items.json", async () => {
    const h = harness();
    h.set.download = (link) => (link.endsWith(id(3)) ? { dataBudget: { resetsAt: RESETS } } : image());
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    if (ready.phase !== "part_ready") throw new Error();
    expect(ready.ended).toEqual({ resetsAt: RESETS, notExported: 2, firstFile: expect.stringMatching(/-part-1-of-2\.zip$/) });
    // Refused images are never "Couldn't download", and nothing is tried again.
    expect(ready.failedIds).toEqual([]);
    expect(ready.counts.images).toBe(1);
    expect(h.sleeps).toEqual([]);
    // The file keeps its planned name.
    expect(ready.file.name).toMatch(/-part-1-of-2\.zip$/);

    const zip = await entries(h.blobs.get(ready.file.url)!, "budget.zip");
    expect(zip.names).toEqual(["README.txt", "items.json", "bookmarks.html", `images/${id(2)}.png`, "images.json", "missing.json"]);
    expect(JSON.parse(zip.read("missing.json"))).toEqual({ part: 1, missing: [id(3), id(4)] });
    const items = JSON.parse(zip.read("items.json")).items;
    expect(items[1].image).toEqual({ part: 1, bytes: PNG.length, missing: false, leftOut: false });
    for (const index of [2, 3]) expect(items[index].image).toEqual({ part: null, bytes: null, missing: true, leftOut: false });

    h.run.sent();
    const done = await until(h.run, "done");
    if (done.phase !== "done") throw new Error();
    expect(done.ended?.notExported).toBe(2);
    expect(done.sent).toMatchObject({ parts: 1, images: 1, failed: 0, notClean: 0 });
    // Part 2 was never asked for.
    expect(h.linked).toEqual([[id(2), id(3)]]);
  });

  it("takes no other image once one is refused, and keeps an image that failed before it as couldn't download, without trying it again", async () => {
    const h = harness();
    h.set.download = (link) => (link.endsWith(id(2)) ? "failed" : { dataBudget: { resetsAt: RESETS } });
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    const ready = await until(h.run, "part_ready");
    if (ready.phase !== "part_ready") throw new Error();
    expect(ready.failedIds).toEqual([id(2)]);
    expect(ready.ended?.notExported).toBe(2);
    expect(h.sleeps).toEqual([]);
    expect(h.downloads).toHaveLength(2);
    // Part 1 holds the items, so it is built even with no image in it.
    const zip = await entries(h.blobs.get(ready.file.url)!, "budget-none.zip");
    expect(JSON.parse(zip.read("missing.json"))).toEqual({ part: 1, missing: [id(2), id(3), id(4)] });
  });

  it("doesn't build a later part that would hold no image: the export goes straight to Done", async () => {
    const h = harness();
    h.set.download = (link) => (link.endsWith(id(4)) ? { dataBudget: { resetsAt: RESETS } } : image());
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    await until(h.run, "part_ready");
    h.run.sent();
    await until(h.run, "part_saved");
    h.run.next();
    const done = await until(h.run, "done");
    if (done.phase !== "done") throw new Error();
    expect(done.file).toBeNull();
    expect(done.ended).toEqual({ resetsAt: RESETS, notExported: 1, firstFile: expect.stringMatching(/-part-1-of-2\.zip$/) });
    expect(done.sent).toMatchObject({ parts: 1, images: 2 });
    // Nothing more is built, and Save has nothing to hand over.
    expect(h.blobs.size).toBe(1);
    expect(await h.run.save()).toBeNull();
  });

  it("finishes a later part with its images and makes it the last", async () => {
    const h = harness();
    // Part 2 holds two images; the allowance is reached on its second.
    const three = (): ExportPlan => {
      const base = plan();
      return { ...base, images: 4, parts: [base.parts[0], { number: 2, bytes: PNG.length * 2, images: [{ id: id(4), bytes: PNG.length }, { id: id(6), bytes: PNG.length }] }, { number: 3, bytes: PNG.length, images: [{ id: id(7), bytes: PNG.length }] }] };
    };
    h.set.plan = () => ({ ok: true, value: three() });
    h.set.download = (link) => (link.endsWith(id(6)) ? { dataBudget: { resetsAt: RESETS } } : image());
    h.run.count();
    await until(h.run, "ready");
    h.run.start(true);
    await until(h.run, "part_ready");
    h.run.sent();
    await until(h.run, "part_saved");
    h.run.next();
    const ready = await until(h.run, "part_ready");
    if (ready.phase !== "part_ready") throw new Error();
    expect(ready.part).toBe(2);
    expect(ready.ended?.notExported).toBe(2);
    const zip = await entries(h.blobs.get(ready.file.url)!, "budget-part2.zip");
    expect(JSON.parse(zip.read("missing.json"))).toEqual({ part: 2, missing: [id(6), id(7)] });
    h.run.sent();
    const done = await until(h.run, "done");
    expect(done.phase === "done" && done.sent.parts).toBe(2);
  });
});

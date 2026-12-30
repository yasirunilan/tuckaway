import { describe, expect, it } from "vitest";

import { importCaptureLimit } from "@/lib/limits/requests";
import { saveImage, type Fetcher, type ImageSave, type SaveResult } from "@/lib/save/client";
import type { PreparedImage } from "@/lib/save/prepare";

import { createDriver, createImportStore, LANES, RETRY_WAITS_MS, type DriverDeps } from "./run";
import { countsOf, entryFor, newBatch, type Batch } from "./state";

const IMPORT = "5b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b";

function batchOf(count: number): Batch {
  const entries = Array.from({ length: count }, (_, index) => entryFor({ name: `f${index}.png`, size: index + 1, lastModified: index }, `item-${index}`));
  return newBatch(IMPORT, false, 0, entries);
}

const chosen = (count: number) => Array.from({ length: count }, (_, index) => new Blob([`original ${index}`], { type: "image/png" }));
const shrunk = (index: number) => ({
  blob: new Blob([`small ${index}`], { type: "image/webp" }),
  contentType: "image/webp" as const,
  width: 1,
  height: 1,
  // The list's small copy, from the same decode (USE-115).
  small: { blob: new Blob([`list copy ${index}`], { type: "image/webp" }), contentType: "image/webp" as const },
});

/** Resolves once every queued microtask and timer-free promise has run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

type Harness = {
  deps: DriverDeps;
  saves: ImageSave[];
  sleeps: number[];
  peak: { preparing: number; uploading: number };
  /** The upload gate as the driver sees it: open unless a test shuts it, and how often it was asked. */
  gate: { open: boolean; asked: number };
  /** Release the oldest pending prepare or save. */
  flush(): Promise<void>;
};

/** Prepares and saves that wait until released, so what is in flight at once can be counted. */
function harness(answer: (save: ImageSave, attempt: number) => SaveResult = () => ({ outcome: "saved", skipAi: false }), prepare?: (file: Blob) => PreparedImage): Harness {
  const saves: ImageSave[] = [];
  const sleeps: number[] = [];
  // Prepares are released before saves, so both lanes reach their upload
  // together and the most in flight at once is what the driver allows.
  const pending: { prepare: boolean; release: () => void }[] = [];
  const peak = { preparing: 0, uploading: 0 };
  let preparing = 0;
  let uploading = 0;
  const tries = new Map<string, number>();
  const gate = { open: true, asked: 0 };
  const deps: DriverDeps = {
    mayUpload: () => {
      gate.asked += 1;
      return gate.open;
    },
    prepare: (file) =>
      new Promise((resolve) => {
        preparing += 1;
        peak.preparing = Math.max(peak.preparing, preparing);
        pending.push({
          prepare: true,
          release: () => {
            preparing -= 1;
            void file.text().then((text) => resolve(prepare ? prepare(file) : { ok: true, image: shrunk(Number(text.split(" ")[1])) }));
          },
        });
      }),
    save: (input) =>
      new Promise((resolve) => {
        uploading += 1;
        peak.uploading = Math.max(peak.uploading, uploading);
        saves.push(input);
        const attempt = tries.get(input.id) ?? 0;
        tries.set(input.id, attempt + 1);
        pending.push({
          prepare: false,
          release: () => {
            uploading -= 1;
            resolve(answer(input, attempt));
          },
        });
      }),
    sleep: async (ms) => void sleeps.push(ms),
    recorded: async () => {},
  };
  return {
    deps,
    saves,
    sleeps,
    peak,
    gate,
    async flush() {
      await settle();
      const at = pending.findIndex((call) => call.prepare);
      pending.splice(at >= 0 ? at : 0, 1)[0]?.release();
      await settle();
    },
  };
}

async function drain(h: Harness, store: ReturnType<typeof createImportStore>, rounds = 200) {
  for (let round = 0; round < rounds && countsOf(store.get().entries).left > 0; round++) await h.flush();
}

describe("the import driver", () => {
  it("saves every file with its own item id and the import's id, and finishes", async () => {
    const store = createImportStore(batchOf(5));
    const h = harness();
    createDriver(store, chosen(5), h.deps).start();
    await drain(h, store);
    expect(store.get().phase).toBe("finished");
    expect(h.saves.map((save) => save.id).sort()).toEqual(["item-0", "item-1", "item-2", "item-3", "item-4"]);
    expect(new Set(h.saves.map((save) => save.importId))).toEqual(new Set([IMPORT]));
    // The batch decides "don't analyze": the driver never sends it.
    expect(h.saves.every((save) => save.skipAi === undefined)).toBe(true);
  });

  it("sends the smaller copy, never the chosen file", async () => {
    const store = createImportStore(batchOf(3));
    const files = chosen(3);
    const h = harness();
    createDriver(store, files, h.deps).start();
    await drain(h, store);
    for (const save of h.saves) {
      expect(files).not.toContain(save.blob);
      expect(await save.blob.text()).toMatch(/^small /);
    }
  });

  it("passes each file's small copy on with its save, and saves a file whose small copy couldn't be made all the same (USE-115)", async () => {
    const store = createImportStore(batchOf(3));
    // Files are prepared one at a time, in order.
    let prepared = 0;
    const h = harness(undefined, () => {
      const index = prepared++;
      return { ok: true, image: index === 1 ? { ...shrunk(index), small: null } : shrunk(index) };
    });
    createDriver(store, chosen(3), h.deps).start();
    await drain(h, store);
    expect(countsOf(store.get().entries).saved).toBe(3);
    const smalls = await Promise.all(h.saves.map(async (save) => [save.id, save.small ? await save.small.blob.text() : null]));
    expect(Object.fromEntries(smalls)).toEqual({ "item-0": expect.stringMatching(/^list copy /), "item-1": null, "item-2": expect.stringMatching(/^list copy /) });
  });

  it("decodes one file at a time and uploads at most two at once", async () => {
    const store = createImportStore(batchOf(12));
    const h = harness();
    createDriver(store, chosen(12), h.deps).start();
    await drain(h, store);
    expect(h.peak).toEqual({ preparing: 1, uploading: 2 });
    expect(countsOf(store.get().entries).saved).toBe(12);
  });

  it("marks a file that cannot be prepared as failed, and carries on", async () => {
    const store = createImportStore(batchOf(3));
    const h = harness(undefined, () => ({ ok: false, cause: "unsupported_type" }));
    createDriver(store, chosen(3), h.deps).start();
    await drain(h, store);
    expect(countsOf(store.get().entries)).toMatchObject({ saved: 0, failed: 3 });
    expect(h.saves).toEqual([]);
  });

  it("tries a failing save twice more, after 2 and 10 seconds, then marks it failed", async () => {
    const store = createImportStore(batchOf(1));
    const h = harness(() => ({ outcome: "server" }));
    createDriver(store, chosen(1), h.deps).start();
    await drain(h, store);
    expect(h.saves).toHaveLength(3);
    expect(h.sleeps).toEqual([...RETRY_WAITS_MS]);
    expect(store.get().entries[0]).toMatchObject({ state: "failed", reason: "server" });
  });

  it("does not try again a save that the same request would get refused again", async () => {
    const store = createImportStore(batchOf(1));
    const h = harness(() => ({ outcome: "rejected" }));
    createDriver(store, chosen(1), h.deps).start();
    await drain(h, store);
    expect(h.saves).toHaveLength(1);
    expect(store.get().entries[0]).toMatchObject({ state: "failed", reason: "rejected" });
  });

  it("succeeds on a later try with the same item id", async () => {
    const store = createImportStore(batchOf(1));
    const h = harness((_save, attempt) => (attempt < 2 ? { outcome: "failed" } : { outcome: "saved", skipAi: false }));
    createDriver(store, chosen(1), h.deps).start();
    await drain(h, store);
    expect(new Set(h.saves.map((save) => save.id))).toEqual(new Set(["item-0"]));
    expect(store.get().phase).toBe("finished");
  });

  it("stops the whole import when the session ends", async () => {
    const store = createImportStore(batchOf(6));
    const h = harness(() => ({ outcome: "signed_out" }));
    createDriver(store, chosen(6), h.deps).start();
    await drain(h, store, 20);
    expect(store.get().phase).toBe("signed_out");
    expect(h.saves.length).toBeLessThanOrEqual(2);
  });

  it("starts nothing new while paused, and carries on after Resume", async () => {
    const store = createImportStore(batchOf(6));
    const h = harness();
    const driver = createDriver(store, chosen(6), h.deps);
    driver.start();
    store.dispatch({ type: "pause" });
    await drain(h, store, 20);
    const sentWhilePaused = h.saves.length;
    expect(sentWhilePaused).toBeLessThanOrEqual(2);
    expect(store.get().phase).toBe("paused");
    store.dispatch({ type: "resume" });
    driver.start();
    await drain(h, store);
    expect(store.get().phase).toBe("finished");
    expect(new Set(h.saves.map((save) => save.id)).size).toBe(6);
  });

  it("sends only the files chosen this time", async () => {
    const store = createImportStore(batchOf(3));
    const h = harness();
    const files = chosen(3);
    createDriver(store, [files[0], null, files[2]], h.deps).start();
    await drain(h, store, 30);
    expect(h.saves.map((save) => save.id).sort()).toEqual(["item-0", "item-2"]);
  });
});

describe("the import driver at one of the account's limits (USE-102)", () => {
  const DAILY = { outcome: "daily_limit", limit: 50, resetsAt: "2026-12-10T00:00:00.000Z" } as const;
  const CAP = { outcome: "import_cap", limit: 40, resetsAt: "2026-12-10T00:00:00.000Z" } as const;

  it.each([
    DAILY,
    { outcome: "item_limit", limit: 500 } as const,
    { outcome: "storage_full", limitBytes: 26214400 } as const,
    // Another tab, another device or other saves used the cap first (USE-189).
    CAP,
  ])("never tries $outcome again, stops sending, and keeps the rest to carry on", async (refusal) => {
    const store = createImportStore(batchOf(6));
    // The third save is refused; the ones before it are saved.
    const h = harness((save) => (save.id === "item-2" ? refusal : { outcome: "saved", skipAi: false }));
    createDriver(store, chosen(6), h.deps).start();
    await drain(h, store, 40);
    const batch = store.get();
    expect(batch.phase).toBe("limited");
    expect(batch.limit).toEqual(refusal);
    expect(h.sleeps).toEqual([]);
    expect(h.saves.filter((save) => save.id === "item-2")).toHaveLength(1);
    // Nothing is sent after the refusal but what was already on its way.
    expect(h.saves.length).toBeLessThanOrEqual(4);
    expect(batch.entries[2]).toMatchObject({ state: "waiting", reason: null });
    expect(countsOf(batch.entries).failed).toBe(0);
  });

  it("sends only what fits, then stops at the planned limit with the rest held", async () => {
    const entries = batchOf(5).entries;
    const store = createImportStore(newBatch(IMPORT, false, 0, entries, false, { room: 2, stop: DAILY }));
    const h = harness();
    createDriver(store, chosen(5), h.deps).start();
    await drain(h, store, 40);
    expect(h.saves.map((save) => save.id).sort()).toEqual(["item-0", "item-1"]);
    expect(store.get().phase).toBe("limited");
    expect(store.get().limit).toEqual(DAILY);
    expect(store.get().entries.map((entry) => entry.state)).toEqual(["saved", "saved", "held", "held", "held"]);
  });

  it("stops at the cap when it was planned there, with the day's room kept for the end's words (USE-189)", async () => {
    const day = { perDay: 50, cap: 40, keptFits: true, fillsCap: false, resetsAt: CAP.resetsAt };
    const store = createImportStore(newBatch(IMPORT, false, 0, batchOf(5).entries, false, { room: 3, stop: CAP }, day));
    const h = harness();
    createDriver(store, chosen(5), h.deps).start();
    await drain(h, store, 40);
    expect(h.saves.map((save) => save.id).sort()).toEqual(["item-0", "item-1", "item-2"]);
    expect(store.get()).toMatchObject({ phase: "limited", limit: CAP, day });
    expect(store.get().entries.map((entry) => entry.state)).toEqual(["saved", "saved", "saved", "held", "held"]);
  });
});

describe("the import driver turned away for the account's request limits (USE-116)", () => {
  const slowed = (retryAfter: number, forTheDay: boolean): SaveResult => ({
    outcome: "slow_down",
    slowDown: { retryAfter, forTheDay, resetsAt: "2026-12-10T00:00:00.000Z", at: Date.parse("2026-12-09T20:00:00.000Z") },
  });

  it("waits a minute's refusal out, says it is waiting meanwhile, and sends the same file again without spending a try", async () => {
    const store = createImportStore(batchOf(3));
    const waiting: number[] = [];
    store.subscribe(() => waiting.push(store.get().waiting));
    // The second file is turned away twice, then saved.
    const h = harness((save, attempt) => (save.id === "item-1" && attempt < 2 ? slowed(45, false) : { outcome: "saved", skipAi: false }));
    createDriver(store, chosen(3), h.deps).start();
    await drain(h, store, 60);
    expect(store.get().phase).toBe("finished");
    expect(countsOf(store.get().entries)).toMatchObject({ saved: 3, failed: 0 });
    expect(h.sleeps).toEqual([45_000, 45_000]);
    expect(h.saves.filter((save) => save.id === "item-1")).toHaveLength(3);
    // It said it was waiting, and stopped saying so.
    expect(Math.max(...waiting)).toBe(1);
    expect(store.get().waiting).toBe(0);
  });

  it("stops for the day as at the daily limit, keeping the file and the rest to carry on", async () => {
    const store = createImportStore(batchOf(5));
    const h = harness((save) => (save.id === "item-2" ? slowed(9000, true) : { outcome: "saved", skipAi: false }));
    createDriver(store, chosen(5), h.deps).start();
    await drain(h, store, 40);
    const batch = store.get();
    expect(batch.phase).toBe("limited");
    expect(batch.limit).toEqual({ outcome: "slow_down", resetsAt: "2026-12-10T00:00:00.000Z" });
    expect(h.sleeps).toEqual([]);
    expect(h.saves.filter((save) => save.id === "item-2")).toHaveLength(1);
    expect(batch.entries[2]).toMatchObject({ state: "waiting", reason: null });
    expect(countsOf(batch.entries).failed).toBe(0);
  });

  it("puts the file back to wait when the import was paused during the minute", async () => {
    const store = createImportStore(batchOf(1));
    const h = harness(() => slowed(20, false));
    h.deps.sleep = async () => void store.dispatch({ type: "pause" });
    createDriver(store, chosen(1), h.deps).start();
    await drain(h, store, 10);
    expect(store.get().phase).toBe("paused");
    expect(store.get().entries[0].state).toBe("waiting");
    expect(store.get().waiting).toBe(0);
  });
});

// USE-162: the busy answer is waited out like a minute's slow-down, with its
// own note, and uses up none of the file's tries.
describe("the import driver while Tuckaway is busy", () => {
  const busy: SaveResult = { outcome: "session_busy", retryAfter: 60 };

  it("waits, says it is busy meanwhile, and sends the same file again without spending a try", async () => {
    const store = createImportStore(batchOf(3));
    const seen: boolean[] = [];
    store.subscribe(() => seen.push(store.get().busy));
    // Busy more times than a file has tries, then saved.
    const tries = RETRY_WAITS_MS.length + 2;
    const h = harness((save, attempt) => (save.id === "item-1" && attempt < tries ? busy : { outcome: "saved", skipAi: false }));
    createDriver(store, chosen(3), h.deps).start();
    await drain(h, store, 80);
    expect(store.get().phase).toBe("finished");
    expect(countsOf(store.get().entries)).toMatchObject({ saved: 3, failed: 0 });
    expect(h.sleeps).toEqual(Array(tries).fill(60_000));
    expect(h.saves.filter((save) => save.id === "item-1")).toHaveLength(tries + 1);
    // Every send is the same file, with the same id.
    expect(new Set(h.saves.filter((save) => save.id === "item-1").map((save) => save.blob))).toHaveProperty("size", 1);
    // It said so, and stopped saying so once a save went through.
    expect(seen).toContain(true);
    expect(store.get().busy).toBe(false);
    // Never the minute's note.
    expect(store.get().waiting).toBe(0);
  });

  it("puts the file back to wait when the import was paused while busy", async () => {
    const store = createImportStore(batchOf(1));
    const h = harness(() => busy);
    h.deps.sleep = async () => void store.dispatch({ type: "pause" });
    createDriver(store, chosen(1), h.deps).start();
    await drain(h, store, 10);
    expect(store.get().phase).toBe("paused");
    expect(store.get().entries[0]).toMatchObject({ state: "waiting", reason: null });
    expect(store.get().busy).toBe(false);
  });
});

// The upload gate (USE-149): the driver asks it as each upload starts, and
// sends nothing it refuses, whichever path started the lane.
describe("the import driver and the upload gate", () => {
  const slowed: SaveResult = { outcome: "slow_down", slowDown: { retryAfter: 60, forTheDay: false, resetsAt: "2026-12-10T00:00:00.000Z", at: 0 } };

  it("asks it as each upload starts, every try of every file", async () => {
    const store = createImportStore(batchOf(4));
    // The first file fails once, then is saved on its second try.
    const h = harness((save, attempt) => (save.id === "item-0" && attempt === 0 ? { outcome: "server" } : { outcome: "saved", skipAi: false }));
    createDriver(store, chosen(4), h.deps).start();
    await drain(h, store);
    expect(store.get().phase).toBe("finished");
    expect(h.saves).toHaveLength(5);
    expect(h.gate.asked).toBe(5);
  });

  it("closed from the start, sends nothing: each lane puts its file back to wait and stops", async () => {
    const store = createImportStore(batchOf(4));
    const h = harness();
    h.gate.open = false;
    createDriver(store, chosen(4), h.deps).start();
    await drain(h, store, 20);
    expect(h.saves).toEqual([]);
    expect(store.get().entries.map((entry) => entry.state)).toEqual(["waiting", "waiting", "waiting", "waiting"]);
    // Asked once by each of the two lanes, which then stopped.
    expect(h.gate.asked).toBe(2);
  });

  it("closed while two uploads are on their way, lets them finish and counts them, and starts nothing more", async () => {
    const store = createImportStore(batchOf(6));
    const h = harness();
    createDriver(store, chosen(6), h.deps).start();
    while (h.saves.length < 2) await h.flush();
    h.gate.open = false;
    await drain(h, store, 20);
    expect(h.saves).toHaveLength(2);
    expect(countsOf(store.get().entries)).toMatchObject({ saved: 2, left: 4 });
    expect(store.get().entries.filter((entry) => entry.state === "waiting")).toHaveLength(4);
  });

  it("closed while a failed save waits to be tried again, does not send that try", async () => {
    const store = createImportStore(batchOf(1));
    const h = harness(() => ({ outcome: "server" }));
    h.deps.sleep = async (ms) => {
      h.sleeps.push(ms);
      h.gate.open = false;
    };
    createDriver(store, chosen(1), h.deps).start();
    await drain(h, store, 10);
    expect(h.saves).toHaveLength(1);
    expect(h.sleeps).toEqual([RETRY_WAITS_MS[0]]);
    expect(store.get().entries[0]).toMatchObject({ state: "waiting", reason: null });
  });

  it("closed while a minute's refusal is waited out, does not send the file again", async () => {
    const store = createImportStore(batchOf(1));
    const h = harness(() => slowed);
    h.deps.sleep = async () => void (h.gate.open = false);
    createDriver(store, chosen(1), h.deps).start();
    await drain(h, store, 10);
    expect(h.saves).toHaveLength(1);
    expect(store.get().entries[0].state).toBe("waiting");
    expect(store.get().waiting).toBe(0);
  });

  it("opened again by the next press, carries on from where it stopped, with nothing sent twice", async () => {
    const store = createImportStore(batchOf(5));
    const h = harness();
    const driver = createDriver(store, chosen(5), h.deps);
    driver.start();
    while (h.saves.length < 2) await h.flush();
    h.gate.open = false;
    await drain(h, store, 20);
    expect(h.saves).toHaveLength(2);
    h.gate.open = true;
    driver.start();
    await drain(h, store);
    expect(store.get().phase).toBe("finished");
    expect(h.saves.map((save) => save.id).sort()).toEqual(["item-0", "item-1", "item-2", "item-3", "item-4"]);
  });
});

// USE-194, decision 203: the import with the account's count in front of it.
// The stand-in answers the two capture endpoints and counts every request as
// the database does: one count for the account, a minute that starts at its
// first request and lasts 60 seconds of a fake clock, refused requests
// counted too. A request with the import's mark is let in while the count,
// itself included, is at most the import's part of the minute, worked out
// from `IMPORT_MINUTE_SHARE` by the app's own `importCaptureLimit`; any other
// while it is at most 60. So the cases follow a change to the share. The real
// `saveImage` sends the requests, so the marks are the app's own. A saved
// image's small copy (USE-115) goes to the item's own route, which counts it
// as a request for the item, apart from saves: the stand-in answers it as that
// route does and leaves it out of the minute and the day.
describe("the import driver leaving room in each minute (USE-194)", () => {
  /** Each request takes this long on the fake clock. */
  const REQUEST_MS = 250;
  /** The account's capture requests in each minute. */
  const MINUTE = 60;
  /** The import's part of them, as the app works it out from the share: 48 at four fifths. */
  const PART = importCaptureLimit({ perMinute: MINUTE, perDay: 300 }).perMinute;

  function account({ perDay = 300 } = {}) {
    const clock = { now: 0 };
    let start = Number.NEGATIVE_INFINITY;
    let minutes = 0;
    let minute = 0;
    let day = 0;
    const uploaded = new Set<string>();
    const saved = new Set<string>();
    /** Every request, in order. */
    const log: { marked: boolean; minute: number; count: number; allowed: boolean }[] = [];
    /** The wait in milliseconds of each refusal for the minute, in order. */
    const given: number[] = [];
    /** Each small copy sent (USE-115), in order. */
    const smalls: { marked: boolean }[] = [];
    /** Lanes waiting out a refusal, each until its time on the clock. */
    const sleepers = new Set<{ wake: number; resolve: () => void }>();
    const wakeDue = () => {
      for (const sleeper of [...sleepers]) {
        if (sleeper.wake > clock.now) continue;
        sleepers.delete(sleeper);
        sleeper.resolve();
      }
    };

    /** One request counted, as `take_request` counts it: the wait in seconds, or 0 when let in. */
    function count(marked: boolean): number {
      if (clock.now >= start + 60_000) {
        start = clock.now;
        minutes += 1;
        minute = 0;
      }
      minute += 1;
      day += 1;
      const allowed = day <= perDay && minute <= (marked ? PART : MINUTE);
      log.push({ marked, minute: minutes, count: minute, allowed });
      if (day > perDay) return 7200;
      return allowed ? 0 : Math.max(1, Math.ceil((start + 60_000 - clock.now) / 1000));
    }

    const fetcher: Fetcher = async (url, init) => {
      clock.now += REQUEST_MS;
      wakeDue();
      const marked = new Headers(init.headers).get("x-tuckaway-import") === "1";
      if (/^\/api\/items\/[^/]+\/small-image$/.test(url)) {
        smalls.push({ marked });
        return Response.json({ result: "attached" }, { status: 201 });
      }
      const wait = count(marked);
      if (wait > 0 && wait <= 60) given.push(wait * 1000);
      if (wait > 0) return Response.json({ error: "slow_down", message: "m", retryAfter: wait }, { status: 429, headers: { "retry-after": String(wait) } });
      if (url.startsWith("/api/capture/upload")) {
        const id = new URL(url, "https://tuckaway.example").searchParams.get("id")!;
        if (uploaded.has(id)) return Response.json({ error: "upload_exists", message: "m" }, { status: 409 });
        uploaded.add(id);
        return Response.json({ id, status: "uploaded" }, { status: 201 });
      }
      const { id } = JSON.parse(String(init.body)) as { id: string };
      const first = !saved.has(id);
      saved.add(id);
      return Response.json({ id, status: "saved", skipAi: true }, { status: first ? 201 : 200 });
    };

    /** The driver's sleep: until the clock reaches the wake time, or, when no lane moves it first, the clock jumps there. */
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        const sleeper = { wake: clock.now + ms, resolve };
        sleepers.add(sleeper);
        setTimeout(() => {
          if (!sleepers.has(sleeper)) return;
          clock.now = Math.max(clock.now, sleeper.wake);
          wakeDue();
        }, 0);
      });

    return {
      clock,
      fetcher,
      sleep,
      saved,
      log,
      given,
      smalls,
      /** The minutes in which the import was turned away: each is one wait by itself. */
      waits: () => new Set(log.filter((request) => request.marked && !request.allowed).map((request) => request.minute)).size,
      /** A save from the add sheet, the share sheet or a token at this moment: one request without the mark. True when let in. */
      otherSave: () => count(false) === 0,
    };
  }

  /** An import of `count` images, sent by the driver once, through the stand-in. `onRefused` runs at each refusal. */
  function run(count: number, stood: ReturnType<typeof account>, onRefused: () => void = () => {}) {
    const store = createImportStore(batchOf(count));
    const files = chosen(count);
    const sleeps: number[] = [];
    const deps: DriverDeps = {
      mayUpload: () => true,
      prepare: async (file) => ({ ok: true, image: shrunk(files.indexOf(file as Blob)) }),
      save: async (input) => {
        const result = await saveImage(stood.fetcher, input);
        if (result.outcome === "slow_down") onRefused();
        return result;
      },
      sleep: (ms) => {
        sleeps.push(ms);
        return stood.sleep(ms);
      },
      recorded: async () => {},
    };
    createDriver(store, files, deps).start();
    return { store, sleeps };
  }

  async function finish(store: ReturnType<typeof createImportStore>) {
    for (let round = 0; round < 2000 && store.get().phase === "running"; round++) await settle();
  }

  it("imports 50 images with room in the day for all of them by itself, waiting only once its part of each minute is used, while the minute never holds more than that part and one refusal for each lane", async () => {
    const stood = account();
    const { store, sleeps } = run(50, stood);
    await finish(store);
    expect(store.get().phase).toBe("finished");
    expect(countsOf(store.get().entries)).toMatchObject({ saved: 50, failed: 0 });
    expect(stood.saved.size).toBe(50);
    // Each one's small copy once, after its save, without the import's mark.
    expect(stood.smalls).toEqual(Array.from({ length: 50 }, () => ({ marked: false })));
    // Each image is two requests, its upload and its save. A lane turned away
    // at a save sends the upload again too, so a refusal can add one more.
    const marked = stood.log.filter((request) => request.marked);
    const letIn = marked.filter((request) => request.allowed);
    const refused = marked.filter((request) => !request.allowed);
    expect(letIn.length).toBeGreaterThanOrEqual(100);
    expect(letIn.length).toBeLessThanOrEqual(100 + refused.length);
    // Turned away only once its whole part of the minute was let in.
    for (const minute of new Set(refused.map((request) => request.minute))) {
      expect(letIn.filter((request) => request.minute === minute)).toHaveLength(PART);
    }
    // One wait by itself for each full part (two at four fifths), each a minute's
    // at most: every sleep is a refusal's own Retry-After, once each, so no try
    // was spent (a try's wait is RETRY_WAITS_MS).
    const waits = Math.ceil(letIn.length / PART) - 1;
    expect(stood.waits()).toBe(waits);
    expect(sleeps.length).toBeGreaterThanOrEqual(waits);
    expect([...sleeps].sort()).toEqual([...stood.given].sort());
    for (const ms of sleeps) {
      expect(ms).toBeGreaterThanOrEqual(1000);
      expect(ms).toBeLessThanOrEqual(60_000);
    }
    expect(store.get().waiting).toBe(0);
    // Its part let in a minute, and at most one refusal for each lane, so a
    // save from the add sheet is let in at any moment.
    expect(Math.max(...stood.log.map((request) => request.count))).toBeLessThanOrEqual(PART + LANES);
    expect(stood.log.filter((request) => request.allowed && request.count > PART)).toEqual([]);
    expect(stood.otherSave()).toBe(true);
    // A minute of requests for each wait, and a bit of one more.
    expect(stood.clock.now).toBeGreaterThan(waits * 60_000);
    expect(stood.clock.now).toBeLessThan((waits + 1) * 60_000);
  });

  it("imports 28 images with one wait, while saves from the add sheet, the share sheet and tokens go in at the first press, also in the minute after it ends", async () => {
    const stood = account();
    const others: boolean[] = [];
    // Another save at the fullest moment of each minute: just after the import was turned away.
    const { store, sleeps } = run(28, stood, () => others.push(stood.otherSave()));
    await finish(store);
    expect(store.get().phase).toBe("finished");
    expect(countsOf(store.get().entries)).toMatchObject({ saved: 28, failed: 0 });
    expect(stood.waits()).toBe(1);
    expect([...sleeps].sort()).toEqual([...stood.given].sort());
    expect(store.get().waiting).toBe(0);
    expect(others.length).toBeGreaterThan(0);
    expect(others.every(Boolean)).toBe(true);
    // Straight after it ends, in the same minute.
    stood.clock.now += 1000;
    expect(stood.otherSave()).toBe(true);
    expect(stood.log.filter((request) => !request.marked && !request.allowed)).toEqual([]);
  });

  it("still stops for the day at a refusal for the day, keeping the rest to carry on", async () => {
    const stood = account({ perDay: 30 });
    const { store, sleeps } = run(28, stood);
    await finish(store);
    const batch = store.get();
    expect(batch.phase).toBe("limited");
    expect(batch.limit).toMatchObject({ outcome: "slow_down" });
    expect(sleeps).toEqual([]);
    expect(countsOf(batch.entries)).toMatchObject({ saved: 15, failed: 0 });
  });
});

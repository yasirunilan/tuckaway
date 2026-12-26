import { describe, expect, it } from "vitest";

import { SEALED_FILE_OVERHEAD } from "@/lib/capture/file-size";
import { cleanStoredImage } from "@/lib/images/image-bytes";
import { cameraJpeg, cameraWebp, NOT_IMAGES, PNG_SAMPLE, WEBP_LOSSLESS_SAMPLE, webpChunk, webpFile } from "@/lib/worker/enrichers/image-samples";

import { checkExportSession, downloadImage, fetchItems, fetchLinks, fetchPlan, type Fetcher } from "./client";
import { crc32 } from "./zip";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ITEM = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const ROUTE = `/api/items/${ITEM}/image`;
// A whole PNG with nothing to remove: the export carries whole images only (USE-58).
const PNG = PNG_SAMPLE;
/** The plan's size for a picture of `bytes`: what storage holds, sealed (USE-140). */
const stored = (bytes: number) => bytes + SEALED_FILE_OVERHEAD;

type Seen = { input: string; init: RequestInit };

function answering(response: () => Response): { fetcher: Fetcher; seen: Seen[] } {
  const seen: Seen[] = [];
  return { seen, fetcher: async (input, init) => (seen.push({ input, init }), response()) };
}

/** Storage's answer: the file's bytes. */
const file = (bytes: Uint8Array) => new Response(new Uint8Array(bytes));

const PLAN = {
  asOf: "2026-12-06T12:00:00.000000Z",
  items: 1,
  images: 0,
  bytes: 0,
  missingIds: [],
  parts: [{ number: 1, bytes: 0, images: [] }],
  imageAllowance: { left: 4000, fullExportFrom: "2026-12-06", cap: 4000, today: "2026-12-06", week: [] },
};

describe("the export page's calls to the app", () => {
  it("name the page's account, are never cached, and accept only a reply for that account", async () => {
    const mine = answering(() => Response.json({ ...PLAN, owner: OWNER }));
    expect(await fetchPlan(mine.fetcher, OWNER)).toEqual({ ok: true, value: { ...PLAN, dataBudget: null, owner: OWNER } });
    expect(new Headers(mine.seen[0].init.headers).get("x-tuckaway-account")).toBe(OWNER);
    expect(mine.seen[0].init.cache).toBe("no-store");

    const theirs = answering(() => Response.json({ ...PLAN, owner: OTHER }));
    expect(await fetchPlan(theirs.fetcher, OWNER)).toEqual({ ok: false, error: "account_changed" });
    const items = answering(() => Response.json({ items: [], nextCursor: null, owner: OTHER }));
    expect(await fetchItems(items.fetcher, OWNER, PLAN.asOf, null)).toEqual({ ok: false, error: "account_changed" });
    const links = answering(() => Response.json({ links: [], owner: OTHER }));
    expect(await fetchLinks(links.fetcher, OWNER, [ITEM])).toEqual({ ok: false, error: "account_changed" });

    // USE-162: busy at any step, with its wait.
    const busy = () => answering(() => Response.json({ error: "session_busy", message: "m" }, { status: 503, headers: { "retry-after": "45" } })).fetcher;
    expect(await fetchPlan(busy(), OWNER)).toEqual({ ok: false, error: "session_busy", retryAfter: 45 });
    expect(await fetchItems(busy(), OWNER, PLAN.asOf, null)).toEqual({ ok: false, error: "session_busy", retryAfter: 45 });
    expect(await fetchLinks(busy(), OWNER, [ITEM])).toEqual({ ok: false, error: "session_busy", retryAfter: 45 });
  });

  it("carry the plan's image allowance (USE-166) only when it is well formed", async () => {
    const budget = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2027-01-24T00:00:00.000Z", reached: true };
    const good = answering(() => Response.json({ ...PLAN, dataBudget: budget, owner: OWNER }));
    expect(await fetchPlan(good.fetcher, OWNER)).toEqual({ ok: true, value: { ...PLAN, dataBudget: budget, owner: OWNER } });
    for (const bad of [{ ...budget, reached: "yes" }, { ...budget, budgetBytes: 0 }, { ...budget, resetsAt: "soon" }, "reached"]) {
      const odd = answering(() => Response.json({ ...PLAN, dataBudget: bad, owner: OWNER }));
      expect(await fetchPlan(odd.fetcher, OWNER), JSON.stringify(bad)).toEqual({ ok: true, value: { ...PLAN, dataBudget: null, owner: OWNER } });
    }
  });

  it("take a link only when it is its own item's image route (USE-130)", async () => {
    const linked = (link: string) => answering(() => Response.json({ links: [{ id: ITEM, link }], owner: OWNER })).fetcher;
    expect(await fetchLinks(linked(ROUTE), OWNER, [ITEM])).toEqual({ ok: true, value: { links: [{ id: ITEM, link: ROUTE }] } });
    for (const other of [`/api/items/${OTHER}/image`, "https://storage.example/storage/v1/object/sign/items/x.png?token=t", `${ROUTE}?x=1`]) {
      expect(await fetchLinks(linked(other), OWNER, [ITEM]), other).toEqual({ ok: false, error: "server" });
    }
  });

  it("tell a signed-out session, another account, too large and the weekly limit apart", async () => {
    const reply = (status: number, body: unknown) => answering(() => Response.json(body, { status })).fetcher;
    expect(await fetchPlan(reply(401, {}), OWNER)).toEqual({ ok: false, error: "signed_out" });
    expect(await fetchPlan(reply(409, { error: "account_changed" }), OWNER)).toEqual({ ok: false, error: "account_changed" });
    expect(await fetchPlan(reply(413, { error: "too_large" }), OWNER)).toEqual({ ok: false, error: "too_large" });
    expect(await fetchPlan(reply(500, {}), OWNER)).toEqual({ ok: false, error: "server" });
    const allowance = { cap: 4000, today: "2026-12-06", week: [{ day: "2026-12-06", images: 4000 }] };
    expect(await fetchLinks(reply(429, { error: "export_limit", allowance }), OWNER, [ITEM])).toEqual({ ok: false, error: "export_limit", allowance });
    expect(await fetchPlan(async () => Promise.reject(new TypeError("offline")), OWNER)).toEqual({ ok: false, error: "network" });
  });

  it("refuse an item record that carries a field the server must never send", async () => {
    const row = { id: ITEM, kind: "note", status: "ready", createdAt: PLAN.asOf, updatedAt: PLAN.asOf, url: null, finalUrl: null, sharedTitle: null, note: "x", analyze: true, unreadable: false, description: null, edited: null };
    const leaky = answering(() => Response.json({ items: [{ ...row, file_path: `${OWNER}/x.png` }], nextCursor: null, owner: OWNER }));
    expect(await fetchItems(leaky.fetcher, OWNER, PLAN.asOf, null)).toEqual({ ok: false, error: "server" });
    const clean = answering(() => Response.json({ items: [row], nextCursor: null, owner: OWNER }));
    expect(await fetchItems(clean.fetcher, OWNER, PLAN.asOf, "c")).toMatchObject({ ok: true });
    expect(clean.seen[0].input).toBe(`/api/export/items?asOf=${encodeURIComponent(PLAN.asOf)}&cursor=c`);
  });
});

describe("asking the session before a Save", () => {
  it("names the page's account and tells same, signed out, another account and no answer apart", async () => {
    const status = (code: number) => answering(() => new Response(null, { status: code }));
    const same = status(204);
    expect(await checkExportSession(same.fetcher, OWNER)).toBe("same");
    expect(same.seen[0].input).toBe("/api/session");
    expect(new Headers(same.seen[0].init.headers).get("x-tuckaway-account")).toBe(OWNER);
    expect(same.seen[0].init.cache).toBe("no-store");
    expect(await checkExportSession(status(401).fetcher, OWNER)).toBe("signed_out");
    expect(await checkExportSession(status(409).fetcher, OWNER)).toBe("account_changed");
    expect(await checkExportSession(status(500).fetcher, OWNER)).toBe("unknown");
    expect(await checkExportSession(async () => Promise.reject(new TypeError("offline")), OWNER)).toBe("unknown");
  });
});

describe("downloading one image through the image route (USE-130)", () => {
  const link = ROUTE;

  it("is fetched same-origin with the session, no referrer beyond the app and no cache, and keeps the bytes, their CRC and their type", async () => {
    const { fetcher, seen } = answering(() => file(PNG));
    const got = await downloadImage(fetcher, link, stored(PNG.length));
    if (typeof got === "string" || "slowDown" in got || "dataBudget" in got || "sessionBusy" in got) throw new Error(JSON.stringify(got));
    expect(seen[0].input).toBe(ROUTE);
    expect(seen[0].init).toMatchObject({ method: "GET", credentials: "same-origin", referrerPolicy: "same-origin", cache: "no-store" });
    expect(got.crc).toBe(crc32(PNG));
    expect(got.sniffed.extension).toBe("png");
    expect(new Uint8Array(await got.blob.arrayBuffer())).toEqual(PNG);
  });

  it("refuses a link that is not an item's image route, and asks nothing", async () => {
    for (const other of [
      "https://evil.example/x.png",
      "javascript:alert(1)",
      "https://storage.example/storage/v1/object/sign/items/x.png?token=t",
      `https://tuckaway.example${ROUTE}`,
      `${ROUTE}?size=big`,
      `/api/items/${ITEM.toUpperCase()}/image`,
      `/api/items/${ITEM}/text`,
    ]) {
      const { fetcher, seen } = answering(() => file(PNG));
      expect(await downloadImage(fetcher, other, stored(PNG.length))).toBe("refused");
      expect(seen).toEqual([]);
    }
  });

  it("leaves out a file longer than the plan says, rather than trusting it, and an answer that is not the file", async () => {
    expect(await downloadImage(answering(() => file(PNG)).fetcher, link, stored(PNG.length - 1))).toBe("failed");
    expect(await downloadImage(answering(() => new Response("gone", { status: 400 })).fetcher, link, stored(4))).toBe("failed");
    expect(await downloadImage(answering(() => Response.json({ error: "not_found" }, { status: 404 })).fetcher, link, stored(4))).toBe("failed");
  });

  it("brings back the image limit's wait, so the run can honour Retry-After", async () => {
    const slowed = (wait: number) => answering(() => Response.json({ error: "slow_down", message: "m", retryAfter: wait }, { status: 429, headers: { "retry-after": String(wait) } }));
    expect(await downloadImage(slowed(20).fetcher, link, stored(PNG.length))).toMatchObject({ slowDown: { retryAfter: 20, forTheDay: false } });
    expect(await downloadImage(slowed(5000).fetcher, link, stored(PNG.length))).toMatchObject({ slowDown: { retryAfter: 5000, forTheDay: true } });
  });

  // USE-162: the busy answer, told apart from a plain 503, which is still a failure.
  it("brings back the busy answer's wait, and takes a plain 503 as failed", async () => {
    const busy = answering(() => Response.json({ error: "session_busy", message: "m" }, { status: 503, headers: { "retry-after": "60" } }));
    expect(await downloadImage(busy.fetcher, link, stored(PNG.length))).toEqual({ sessionBusy: { retryAfter: 60 } });
    expect(await downloadImage(answering(() => new Response("Service Unavailable", { status: 503 })).fetcher, link, stored(PNG.length))).toBe("failed");
  });

  it("brings back when the image allowance starts again (USE-166), and never takes it for a slow-down", async () => {
    const reached = answering(() =>
      Response.json({ error: "data_budget", message: "m", resetsAt: "2027-01-24T00:00:00Z" }, { status: 429, headers: { "retry-after": "86400" } }),
    );
    expect(await downloadImage(reached.fetcher, link, stored(PNG.length))).toEqual({ dataBudget: { resetsAt: "2027-01-24T00:00:00.000Z" } });
    // A 429 that is neither the app's slow-down nor its allowance is a failed download.
    expect(await downloadImage(answering(() => Response.json({ error: "other" }, { status: 429 })).fetcher, link, stored(PNG.length))).toBe("failed");
    expect(await downloadImage(answering(() => new Response("busy", { status: 429 })).fetcher, link, stored(PNG.length))).toBe("failed");
  });
});

describe("an exported image is its clean copy (USE-58)", () => {
  const link = ROUTE;
  const MARKER = "PRIVATE-51.5072N-0.1276W";
  const cleanOf = (bytes: Uint8Array) => {
    const result = cleanStoredImage(bytes);
    if (result.status !== "ok") throw new Error(result.status);
    return result.data;
  };

  it.each([
    ["a JPEG", () => cameraJpeg({ marker: MARKER }), "jpg"],
    ["a WebP", () => cameraWebp({ marker: MARKER }), "webp"],
  ])("%s still in storage with its details leaves without them, with the CRC, size and extension of the clean bytes", async (_name, make, extension) => {
    const original = make();
    const got = await downloadImage(answering(() => file(original)).fetcher, link, stored(original.length));
    if (typeof got === "string" || "slowDown" in got || "dataBudget" in got || "sessionBusy" in got) throw new Error(JSON.stringify(got));
    const kept = new Uint8Array(await got.blob.arrayBuffer());
    expect(Buffer.from(kept).toString("latin1")).not.toContain(MARKER);
    expect(Buffer.from(kept).equals(Buffer.from(cleanOf(original)))).toBe(true);
    expect(got).toMatchObject({ crc: crc32(kept), bytes: kept.length, sniffed: { extension } });
    expect(kept.length).toBeLessThan(original.length);
  });

  it("takes a body shorter than planned when it is a whole image: the worker cleaned the file since the plan was made", async () => {
    const original = cameraJpeg({ marker: MARKER });
    const cleaned = cleanOf(original);
    const got = await downloadImage(answering(() => file(cleaned)).fetcher, link, stored(original.length));
    if (typeof got === "string" || "slowDown" in got || "dataBudget" in got || "sessionBusy" in got) throw new Error(JSON.stringify(got));
    expect(Buffer.from(await got.blob.arrayBuffer()).equals(Buffer.from(cleaned))).toBe(true);
  });

  describe("a WebP the worker cleaned after the plan was made, whose copy gained its padding byte", () => {
    // A WebP whose last chunk is odd and lacks its padding byte: the stored
    // file the plan measured. The worker's clean copy is one byte longer.
    const planned = () => {
      const odd = webpFile(webpChunk("VP8L", WEBP_LOSSLESS_SAMPLE.subarray(20, 47)));
      const unpadded = Uint8Array.from(odd.subarray(0, odd.length - 1));
      Buffer.from(unpadded.buffer).writeUInt32LE(unpadded.length - 8, 4);
      return unpadded;
    };

    it("is taken, at its own size: another try would fetch the same bytes", async () => {
      const original = planned();
      const cleaned = cleanOf(original);
      expect(cleaned.length).toBe(original.length + 1);
      const got = await downloadImage(answering(() => file(cleaned)).fetcher, link, stored(original.length));
      if (typeof got === "string" || "slowDown" in got || "dataBudget" in got || "sessionBusy" in got) throw new Error(JSON.stringify(got));
      expect(Buffer.from(await got.blob.arrayBuffer()).equals(Buffer.from(cleaned))).toBe(true);
      expect(got).toMatchObject({ crc: crc32(cleaned), bytes: original.length + 1, sniffed: { extension: "webp" } });
    });

    it("is the only body longer than planned that is taken", async () => {
      const cleaned = cleanOf(planned());
      // Two bytes longer than planned, even for a WebP.
      expect(await downloadImage(answering(() => file(cleaned)).fetcher, link, stored(cleaned.length - 2))).toBe("failed");
      // One byte longer, but a JPEG or a PNG: their clean copies never grow.
      for (const other of [cleanOf(cameraJpeg({ marker: MARKER })), PNG_SAMPLE]) {
        expect(await downloadImage(answering(() => file(other)).fetcher, link, stored(other.length - 1))).toBe("failed");
      }
      // One byte longer and not a whole image: tried again, not left out.
      const cut = cleaned.subarray(0, cleaned.length - 2);
      expect(await downloadImage(answering(() => file(cut)).fetcher, link, stored(cut.length - 1))).toBe("failed");
    });
  });

  it("calls a shorter body that is not a whole image a download that broke off, which is tried again", async () => {
    // Without the second picture and bytes a camera file carries after its own end.
    const original = cameraJpeg({ marker: MARKER, trailing: false });
    const cut = original.subarray(0, original.length - 100);
    expect(await downloadImage(answering(() => file(cut)).fetcher, link, stored(original.length))).toBe("failed");
  });

  it.each(Object.entries(NOT_IMAGES))("never exports a whole file that can't be cleaned (%s): it is not_clean, and not tried again", async (_name, bytes) => {
    expect(await downloadImage(answering(() => file(bytes)).fetcher, link, stored(bytes.length))).toBe("not_clean");
  });
});

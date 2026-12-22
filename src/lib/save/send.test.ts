import { describe, expect, it } from "vitest";

import type { Fetcher } from "./client";
import { answerOf, sendSave } from "./send";

const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-09T15:00:00Z");

function recorder(replies: Response[]) {
  const sent: { url: string; init: RequestInit }[] = [];
  const fetcher: Fetcher = async (url, init) => {
    sent.push({ url, init });
    return replies.shift() ?? new Response(null, { status: 500 });
  };
  return { fetcher, sent };
}

describe("sending a save from home (USE-172)", () => {
  it("sends a link or a note with keepalive, with its own id and the page's account", async () => {
    const { fetcher, sent } = recorder([Response.json({ id: ID }, { status: 201 })]);
    expect(await sendSave(fetcher, { kind: "text", input: { kind: "link", id: ID, url: "https://example.com/a" } }, OWNER)).toEqual({ outcome: "saved", skipAi: null });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("/api/capture");
    expect(sent[0].init.keepalive).toBe(true);
    expect(JSON.parse(sent[0].init.body as string)).toEqual({ kind: "link", id: ID, url: "https://example.com/a" });
    expect(new Headers(sent[0].init.headers).get("x-tuckaway-account")).toBe(OWNER);
  });

  it("sends an image without keepalive, its bytes first and then the confirm", async () => {
    const { fetcher, sent } = recorder([Response.json({ id: ID }, { status: 201 }), Response.json({ id: ID, skipAi: true }, { status: 201 })]);
    const blob = new Blob(["pixels"], { type: "image/webp" });
    expect(await sendSave(fetcher, { kind: "image", input: { id: ID, blob, contentType: "image/webp", note: "" } }, OWNER)).toEqual({ outcome: "saved", skipAi: true });
    expect(sent.map(({ url }) => url)).toEqual([`/api/capture/upload?id=${ID}`, "/api/capture"]);
    expect(sent.every(({ init }) => init.keepalive !== true)).toBe(true);
  });
});

describe("what the state is told", () => {
  it("is saved, with what the server stored", () => {
    expect(answerOf(ID, { outcome: "saved", skipAi: false }, NOW)).toEqual({ type: "saved", id: ID, skipAi: false });
  });

  it("is Not saved, with the reason to read out", () => {
    expect(answerOf(ID, { outcome: "failed" }, NOW)).toEqual({ type: "fail", id: ID, error: "failed", announce: "Not saved. Tuckaway couldn't be reached. Check your connection and try again." });
    expect(answerOf(ID, { outcome: "item_limit", limit: 500 }, NOW)).toEqual({
      type: "fail",
      id: ID,
      error: { outcome: "item_limit", limit: 500 },
      announce: "Not saved. Your library has reached its limit of 500 items. Delete items you don't need to make room.",
    });
  });

  it("reads out nothing for another account or a sign-out, whose sheet says why", () => {
    expect(answerOf(ID, { outcome: "account_changed" }, NOW)).toEqual({ type: "fail", id: ID, error: "account_changed", announce: "" });
    expect(answerOf(ID, { outcome: "signed_out" }, NOW)).toEqual({ type: "fail", id: ID, error: "signed_out", announce: "" });
  });
});

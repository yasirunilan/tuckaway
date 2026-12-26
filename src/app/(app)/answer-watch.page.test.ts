import { render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { clearSeqNow, endedSeqNow, lastSent, resetSpell } from "@/lib/auth/busy-spell";
import { sessionBusyResponse } from "@/lib/auth/session-busy";

import { AnswerWatch } from "./answer-watch";

// USE-226: the (app) layout's watch on the page's answers, which the
// thumbnails' one more try listens to (src/lib/auth/busy-spell.ts).

const pageFetch = window.fetch;

beforeEach(() => {
  resetSpell();
});

afterEach(() => {
  window.fetch = pageFetch;
});

/** As the browser hands back an answer from this app's own address. */
const sameOrigin = (response: Response) => Object.defineProperty(response, "type", { value: "basic" });

it("sees each answer the page gets through fetch, draws nothing, and hands the answer on unchanged", async () => {
  const busy = sameOrigin(sessionBusyResponse());
  const network = vi.fn<typeof fetch>(async () => busy);
  window.fetch = network;
  const { container } = render(createElement(AnswerWatch));
  expect(container.innerHTML).toBe("");
  expect(await fetch("/api/items")).toBe(busy);
  expect(network).toHaveBeenCalledTimes(1);
  expect(lastSent()).toBe(1);
  network.mockImplementation(async () => sameOrigin(new Response("{}", { status: 200 })));
  await fetch("/api/items?cursor=next");
  expect([clearSeqNow(), endedSeqNow()]).toEqual([2, 1]);
});

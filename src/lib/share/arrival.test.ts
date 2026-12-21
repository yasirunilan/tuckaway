import { describe, expect, it } from "vitest";

import { arrivedByRedirect, navigationEntries, type NavigationEntry } from "./arrival";

// How the share page's own document was loaded (USE-212). The entries are
// plain objects shaped as Chrome reports them: headless Chrome 159 gives a
// share posted in the window `redirectCount` 1 and the share's address, a new
// page load 0, and a page reached through another origin's 307 or 308 0
// (tests/built/share-gate.test.ts).

const ORIGIN = "https://app.example.com";
const SHARE = "5b2c9d1e-3f4a-4b6c-8d7e-9f0a1b2c3d4e";
const OTHER_SHARE = "0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d";
const ADDRESS = `${ORIGIN}/share?id=${SHARE}`;

const entry = (fields: NavigationEntry = {}): NavigationEntry => ({ type: "navigate", redirectCount: 1, name: ADDRESS, ...fields });

describe("arriving at the share page by its own redirect", () => {
  it.each([1, 2])("is true for a navigation that followed %i redirects to exactly this share's address", (redirectCount) => {
    expect(arrivedByRedirect([entry({ redirectCount })], SHARE, ORIGIN)).toBe(true);
  });

  it.each<[string, NavigationEntry[]]>([
    ["a new page load, as when Chrome hands the address to the app", [entry({ redirectCount: 0 })]],
    ["a reload", [entry({ type: "reload" })]],
    ["Back or Forward", [entry({ type: "back_forward" })]],
    ["a page loaded ahead of time", [entry({ type: "prerender" })]],
    ["another share's address", [entry({ name: `${ORIGIN}/share?id=${OTHER_SHARE}` })]],
    ["this share's address with more after it", [entry({ name: `${ADDRESS}&x=1` })]],
    ["this share's address with a fragment", [entry({ name: `${ADDRESS}#saved` })]],
    ["the sign-in page, which the router left for /share without a page load", [entry({ name: `${ORIGIN}/sign-in?next=${encodeURIComponent(`/share?id=${SHARE}`)}` })]],
    ["the share target itself", [entry({ name: `${ORIGIN}/share-target` })]],
    ["another origin", [entry({ name: `https://other.example.com/share?id=${SHARE}` })]],
    ["the same host on another scheme", [entry({ name: `http://app.example.com/share?id=${SHARE}` })]],
    ["no entry, as in a browser without navigation timing", []],
    ["an entry that is not an object", [null as unknown as NavigationEntry]],
    ["a count that is not a number", [entry({ redirectCount: "1" })]],
    ["a count that is not a number at all", [entry({ redirectCount: Number.NaN })]],
    ["no type", [entry({ type: undefined })]],
    ["no address", [entry({ name: undefined })]],
  ])("is false for %s", (_what, entries) => {
    expect(arrivedByRedirect(entries, SHARE, ORIGIN)).toBe(false);
  });

  it("reads only the first entry: a later one never counts", () => {
    expect(arrivedByRedirect([entry({ redirectCount: 0 }), entry()], SHARE, ORIGIN)).toBe(false);
  });
});

describe("the document's navigation entries", () => {
  it("are the browser's list of navigation entries", () => {
    const asked: string[] = [];
    const list = [entry()];
    expect(navigationEntries({ getEntriesByType: (type) => (asked.push(type), list) })).toBe(list);
    expect(asked).toEqual(["navigation"]);
  });

  it.each<[string, Parameters<typeof navigationEntries>[0]]>([
    ["there is no timing at all", undefined],
    ["the browser has no list of entries", {}],
    ["reading the list throws", { getEntriesByType: () => { throw new Error("no timing here"); } }],
    ["the list is not an array", { getEntriesByType: () => ({ length: 1, 0: entry() }) }],
  ])("are none when %s, so the page asks", (_what, timing) => {
    expect(navigationEntries(timing)).toEqual([]);
  });
});

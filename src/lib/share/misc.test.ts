import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";

import { config } from "@/proxy";

import type { ItemDetail } from "@/lib/items/detail";

import { missedShare, MISSED_SHARE_PATH } from "./fallback";
import { savedItemRow, savedRow } from "./saved";
import { leadsToShare, shareIn } from "./sign-in";

const ROOT = process.cwd();
const ID = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";

describe("the share target's server fallback", () => {
  it("sends every caller to 'Not saved', uncached", () => {
    const reply = missedShare();
    expect(reply.status).toBe(303);
    expect(reply.headers.get("location")).toBe(MISSED_SHARE_PATH);
    expect(MISSED_SHARE_PATH).toBe("/share?missed=1");
    expect(reply.headers.get("cache-control")).toBe("private, no-store");
  });

  it("is the route's GET and POST, which take no request and so never read the body", async () => {
    const route = await import("@/app/(app)/share-target/route");
    // A body that fails when read: nothing reads it.
    const body = new ReadableStream({
      pull() {
        throw new Error("the body was read");
      },
    });
    const request = new Request("http://localhost/share-target", { method: "POST", body, duplex: "half" } as RequestInit);
    for (const handler of [route.GET, route.POST] as ((request?: Request) => Response)[]) {
      expect(handler.length).toBe(0);
      const reply = handler(request);
      expect(reply.status).toBe(303);
      expect(reply.headers.get("location")).toBe("/share?missed=1");
    }
    expect(request.bodyUsed).toBe(false);
    const source = readFileSync(path.join(ROOT, "src/app/(app)/share-target/route.ts"), "utf8");
    expect(source).not.toMatch(/formData|\.json\(|\.text\(|arrayBuffer|\.body\b/);
  });
});

describe("the manifest", () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "public", "manifest.webmanifest"), "utf8"));
  // The icon addresses the proxy lets through without a session (src/proxy.ts). Any other is sent to sign-in.
  const PROXY_SKIPS_ICONS = ["/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png", "/icons/icon-monochrome-512.png"];

  it("names icons the proxy lets through, and nothing else under /icons/ is", () => {
    for (const address of PROXY_SKIPS_ICONS) expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: address })).toBe(false);
    expect(readdirSync(path.join(ROOT, "public", "icons")).map((name) => `/icons/${name}`).sort()).toEqual([...PROXY_SKIPS_ICONS].sort());
  });

  it("installs as its own window, which the auto-save gate depends on", () => {
    expect(manifest).toMatchObject({ id: "/", name: "Tuckaway", short_name: "Tuckaway", start_url: "/", scope: "/", display: "standalone" });
    expect(manifest.background_color).toBe("#FAF7F2");
    expect(manifest.theme_color).toBe("#FAF7F2");
  });

  it("offers Tuckaway for links, text and three image types, posted as a form to the share target", () => {
    expect(manifest.share_target).toEqual({
      action: "/share-target",
      method: "POST",
      enctype: "multipart/form-data",
      params: { title: "title", text: "text", url: "url", files: [{ name: "file", accept: ["image/jpeg", "image/png", "image/webp"] }] },
    });
  });

  it("names only addresses on this site, and each icon is shipped", () => {
    const addresses = [manifest.id, manifest.start_url, manifest.scope, manifest.share_target.action, ...manifest.icons.map((icon: { src: string }) => icon.src)];
    for (const address of addresses) expect(address).toMatch(/^\/(?!\/)/);
    expect(manifest.icons.map((icon: { purpose: string; sizes: string }) => `${icon.sizes} ${icon.purpose}`)).toEqual(["192x192 any", "512x512 any", "512x512 maskable", "512x512 monochrome"]);
    for (const icon of manifest.icons) {
      expect(PROXY_SKIPS_ICONS).toContain(icon.src);
      const file = path.join(ROOT, "public", icon.src);
      expect(existsSync(file)).toBe(true);
      const png = readFileSync(file);
      expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
      const [width, height] = icon.sizes.split("x").map(Number);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([width, height]);
    }
  });
});

describe("the sign-in page on the way to a share", () => {
  it.each([
    [`/share?id=${ID}`, true],
    ["/share", true],
    ["/share?missed=1", true],
    ["/", false],
    ["/shared", false],
    ["/share-target", false],
    ["/settings", false],
    ["https://evil.example/share", false],
    ["//evil.example/share", false],
    [null, false],
    [undefined, false],
  ])("next=%s keeps the inbox: %s", (next, keeps) => {
    expect(leadsToShare(next)).toBe(keeps);
  });

  // USE-403: which share the page asks this phone about.
  it.each([
    [`/share?id=${ID}`, ID],
    [`/share?missed=1&id=${ID}#top`, ID],
    ["/share", null],
    ["/share?missed=1", null],
    ["/share?id=x", null],
    [`/share?id=${ID.toUpperCase()}`, null],
    [`/share?id=../record/${ID}`, null],
    [`/settings?id=${ID}`, null],
    [`https://evil.example/share?id=${ID}`, null],
    [null, null],
  ])("next=%s leads to the share %s", (next, id) => {
    expect(shareIn(next)).toBe(id);
  });
});

describe("the saved row", () => {
  it("is pending, titled by the address without https://, until the server says it is not analyzed", () => {
    const at = "2026-12-06T10:00:00.000Z";
    expect(savedRow({ kind: "link", url: "https://example.com/a", sharedTitle: null }, ID, at, null, null, true)).toEqual({
      id: ID,
      kind: "link",
      status: "pending",
      title: "example.com/a",
      site: "example.com",
      notAnalyzed: false,
      createdAt: at,
      thumbUrl: null,
      unreadable: false,
      heading: "example.com",
    });
    expect(savedRow({ kind: "note", note: "n" }, ID, at, true, null, true)).toMatchObject({ status: "ready", notAnalyzed: true, title: "n" });
    expect(savedRow({ kind: "image" }, ID, at, false, "blob:x", true)).toMatchObject({ status: "pending", thumbUrl: "blob:x", title: "Image" });
  });

  it("shows a link's address, not the title its sharing app sent, while it waits to be read (USE-209)", () => {
    const at = "2026-12-06T10:00:00.000Z";
    for (const skipAi of [null, false]) {
      expect(savedRow({ kind: "link", url: "https://example.com/a", sharedTitle: "A page" }, ID, at, skipAi, null, true)).toMatchObject({ status: "pending", title: "example.com/a", heading: "example.com" });
    }
  });

  it("shows the title its sharing app sent on a link saved as don't analyze, only when the save sent it (USE-261)", () => {
    const at = "2026-12-06T10:00:00.000Z";
    const row = (sharedTitle: string | null, titleSent: boolean) => savedRow({ kind: "link", url: "https://example.com/a", sharedTitle }, ID, at, true, null, titleSent);
    expect(row("A page", true)).toMatchObject({ status: "ready", notAnalyzed: true, title: "A page", site: "example.com", heading: "A page" });
    // Saved after asking: the link keeps no title, so home shows its address.
    expect(row("A page", false)).toMatchObject({ status: "ready", notAnalyzed: true, title: "example.com/a", heading: "example.com" });
    expect(row(null, true)).toMatchObject({ status: "ready", notAnalyzed: true, title: "example.com/a", heading: "example.com" });
  });
});

describe("the row of an item the share worker saved (USE-404)", () => {
  const at = "2026-12-30T10:00:00.000000Z";
  const item: ItemDetail = {
    id: ID,
    kind: "link",
    status: "pending",
    readFailure: null,
    createdAt: at,
    skipAi: false,
    title: null,
    sharedTitle: null,
    titleChanged: false,
    tagsChanged: false,
    url: "https://example.com/a",
    finalUrl: null,
    note: null,
    summary: null,
    tags: [],
    text: null,
    tokenLabel: null,
    image: null,
    unreadable: false,
  };

  it("is the one the page draws for a share it saved itself", () => {
    expect(savedItemRow(item)).toEqual(savedRow({ kind: "link", url: "https://example.com/a", sharedTitle: null }, ID, at, false, null, true));
    expect(savedItemRow({ ...item, kind: "note", url: null, note: "n", skipAi: true, status: "ready" })).toEqual(savedRow({ kind: "note", note: "n" }, ID, at, true, null, true));
  });

  it("has the title the sharing app sent when Tuckaway couldn't read the page, and the item's own before it", () => {
    const unread = { ...item, status: "failed" as const, sharedTitle: "A made-up shared title" };
    expect(savedItemRow(unread)).toMatchObject({ status: "failed", title: "A made-up shared title" });
    expect(savedItemRow({ ...unread, title: "A made-up page" })).toMatchObject({ title: "A made-up page" });
  });

  it("has the item's title once it has one, and nothing of an item that can't be read", () => {
    expect(savedItemRow({ ...item, status: "ready", title: "A made-up page" })).toMatchObject({ status: "ready", title: "A made-up page" });
    expect(savedItemRow({ ...item, url: null, unreadable: true })).toMatchObject({ id: ID, unreadable: true, thumbUrl: null });
  });
});

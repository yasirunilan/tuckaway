import { readFile } from "node:fs/promises";

import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AiNoteFacts } from "@/lib/guide/ai-note";
import { searchSendsQueries } from "@/lib/search/meaning";
import type { SkipAiValue } from "@/lib/settings/version";

import GuidePage from "./guide/page";
import { ItemList } from "./item-list";
import Home from "./page";
import { WaysToSave } from "./ways-to-save";

// What home and /guide pass into the AI note about search (USE-177): the
// server's own `searchSendsQueries()`, whether the owner's setting was read or
// not. The note's words for each fact are checked in ways-to-save.page.test.ts,
// which passes the facts in itself; this file checks that the pages pass the
// one the server works out.

// The request reads are made-up here, for one account: the setting is
// whatever a case sets, and null is a setting that could not be read.
const read = vi.hoisted(() => ({ setting: null as SkipAiValue | null }));
vi.mock("next/headers", async (original) => ({ ...(await original<typeof import("next/headers")>()), headers: async () => new Headers() }));
vi.mock("@/lib/auth/session", async (original) => ({
  ...(await original<typeof import("@/lib/auth/session")>()),
  requireUser: async () => ({ id: "5f0c6a8e-2b1d-4c3e-9f4a-7b8c9d0e1f2a" }),
}));
vi.mock("@/lib/supabase/server", async (original) => ({ ...(await original<typeof import("@/lib/supabase/server")>()), createClient: async () => ({}) }));
vi.mock("@/lib/settings/read", async (original) => ({ ...(await original<typeof import("@/lib/settings/read")>()), readSkipAiByDefault: async () => read.setting }));
// A setting that could not be read, with a session that has not ended: the guide is drawn.
vi.mock("@/lib/auth/session-live", async (original) => ({ ...(await original<typeof import("@/lib/auth/session-live")>()), signInIfEnded: async () => {} }));
vi.mock("@/lib/items/deps", async (original) => ({
  ...(await original<typeof import("@/lib/items/deps")>()),
  loadFirstPage: async () => ({
    owner: "5f0c6a8e-2b1d-4c3e-9f4a-7b8c9d0e1f2a",
    page: { items: [], nextCursor: null },
    skipAi: read.setting,
    importBacklog: null,
    budget: null,
    dataBudget: null,
    playTest: null,
    reviewAccount: false,
    loadedAt: Date.parse("2026-12-18T12:00:00Z"),
  }),
}));

/**
 * The names of the functions a page file declares at its top level, its own
 * components among them. A page may export only what Next.js reads, so they
 * are found by name.
 */
async function declaredIn(file: URL): Promise<Set<string>> {
  const source = await readFile(file, "utf8");
  return new Set([...source.matchAll(/^(?:export default )?(?:async )?function (\w+)\(/gm)].map(([, name]) => name));
}

/**
 * The first element of `type` in the page as the server draws it: each
 * component the page declares runs, awaited as the server awaits it, and
 * each one it imports is left as written, with its children looked into.
 */
async function drawnUntil(node: unknown, own: Set<string>, type: unknown): Promise<ReactElement<Record<string, unknown>> | null> {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = await drawnUntil(child, own, type);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) return null;
  if (node.type === type) return node as ReactElement<Record<string, unknown>>;
  if (typeof node.type === "function" && own.has(node.type.name)) return drawnUntil(await (node.type as (props: unknown) => unknown)(node.props), own, type);
  return drawnUntil(node.props.children, own, type);
}

/** The AI note's facts as each page passes them on: home to its list, which draws the guide while nothing is saved, and /guide to the guide. */
const PAGES = [
  {
    name: "home",
    facts: async () => (await drawnUntil(createElement(Home), await declaredIn(new URL("./page.tsx", import.meta.url)), ItemList))?.props.guide as AiNoteFacts | undefined,
  },
  {
    name: "/guide",
    facts: async () => (await drawnUntil(createElement(GuidePage), await declaredIn(new URL("./guide/page.tsx", import.meta.url)), WaysToSave))?.props.facts as AiNoteFacts | undefined,
  },
];

/** The embedding settings: a model that works, no model, and a model whose settings are wrong, when search runs by keyword and sends nothing. */
const SEARCH = [
  { search: "an embedding model set", sends: true, env: { AI_EMBED_PROVIDER: "openai", AI_EMBED_MODEL: "text-embedding-3-small", AI_EMBED_API_KEY: "k" } },
  { search: "no embedding model", sends: false, env: { AI_EMBED_PROVIDER: "", AI_EMBED_MODEL: "", AI_EMBED_API_KEY: "" } },
  { search: "an embedding model with no key", sends: false, env: { AI_EMBED_PROVIDER: "openai", AI_EMBED_MODEL: "text-embedding-3-small", AI_EMBED_API_KEY: "" } },
];

const SETTINGS = [
  { setting: "off", value: { skipAiByDefault: false, updatedAt: null } },
  { setting: "on", value: { skipAiByDefault: true, updatedAt: "2026-12-18T11:00:00+00:00" } },
  { setting: "not readable", value: null },
];

afterEach(() => {
  vi.unstubAllEnvs();
  read.setting = null;
});

describe.each(PAGES)("$name's AI note", ({ facts }) => {
  it.each(SEARCH.flatMap((search) => SETTINGS.map((setting) => ({ ...search, ...setting }))))(
    "with $search and the setting $setting, is told search sends what is typed exactly when the server says it does",
    async ({ sends, env, value }) => {
      for (const [name, setting] of Object.entries(env)) vi.stubEnv(name, setting);
      read.setting = value;
      // The case is the one it names, whatever the machine's own settings.
      expect(searchSendsQueries()).toBe(sends);
      const passed = await facts();
      expect(passed, "the page drew the AI note's facts").toBeDefined();
      expect(passed?.searchSendsQueries).toBe(sends);
    },
  );
});

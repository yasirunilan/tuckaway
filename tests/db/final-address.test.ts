import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { createAiAdapterFromConfig, type AiAdapter } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { readAiConfig } from "@/lib/ai/config";
import type { FetchPage } from "@/lib/fetcher";
import { createFakeWeb, type FakePage } from "@/lib/fetcher/testing";
import { fitsFinalUrlColumn } from "@/lib/items/url";
import { createLinkEnricher } from "@/lib/worker/enrichers/link";
import { enrichNote } from "@/lib/worker/enrichers/note";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { admin, anon, createUserWithData, deleteUser, type TestUser } from "./helpers";
import { foundByWords, openedFinalUrl, readableColumnsOf } from "./opened";
import { completeArgs, getJob, getJobForItem, itemStatus, SEALED_SHAPE, snapshot } from "./queue-helpers";

// USE-57: a saved link keeps the address the fetcher finally reached. Links
// are read through the whole worker and the local database, from a pretend
// web served through the real fetcher, with the fake AI. Any network call
// other than to the local database fails the test.
//
// User A is the owner in every test; user B is the other account.

let a: TestUser;
let b: TestUser;
let added: string[] = [];

const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {}, unref_sockets: true });
const realFetch = globalThis.fetch;
const FAKE_AI = () => createAiAdapterFromConfig(readAiConfig({ AI_DESCRIBE_PROVIDER: "fake", AI_EMBED_PROVIDER: "fake" }));
const PAGE = (word: string): FakePage => ({ body: `<html><head><title>${word} title</title></head><body><p>${word} body</p></body></html>` });

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("final-alice"), createUserWithData("final-bob")]);
  // The helper's seeded link jobs are finished, so the runs below work on the links each test adds.
  const seeded = await admin.from("jobs").update({ status: "done" }).in("item_id", [a.itemId, b.itemId]).select("id");
  if (seeded.error || seeded.data.length !== 2) throw new Error("could not finish the seeded link jobs");
});

beforeEach(() => {
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("a final-address test tried to use the network");
    return realFetch(input, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  const { error } = await admin.from("items").delete().in("id", added);
  if (error) throw new Error(`delete links: ${error.message}`);
  added = [];
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

/** Save a link for a user. The insert trigger queues its job. */
async function addLink(user: TestUser, url: string) {
  const item = await admin.from("items").insert({ user_id: user.id, kind: "link", source_url: url }).select("id").single();
  if (item.error) throw new Error(`add link: ${item.error.message}`);
  added.push(item.data.id);
  const job = await getJobForItem(item.data.id);
  return { itemId: item.data.id, jobId: job.id };
}

const finalOf = openedFinalUrl;
/** The sealed final address, as it is stored. */
const sealedFinalOf = async (itemId: string) => (await admin.from("items").select("final_url_sealed").eq("id", itemId).single()).data?.final_url_sealed as string | null;

/** Put a link's finished job back in the queue, due now, as a later read. */
async function queueAgain(jobId: string) {
  const updated = await sql`update public.jobs set status = 'queued', run_after = now() - interval '1 second', attempts = 0, locked_at = null, lock_token = null where id = ${jobId}`;
  if (updated.count !== 1) throw new Error("queue again: no such job");
}

/** One worker run over the pretend web, or over a fetcher the test supplies. Logs are kept. */
function run(pages: Record<string, FakePage>, options: { dns?: Record<string, string[]>; fetchPage?: FetchPage; afterFetch?: () => Promise<void>; createAi?: () => AiAdapter } = {}) {
  const web = createFakeWeb(pages, { dns: options.dns });
  const fetchPage: FetchPage = async (url, fetchOptions) => {
    const page = await (options.fetchPage ?? web.fetchPage)(url, fetchOptions);
    await options.afterFetch?.();
    return page;
  };
  const lines: string[] = [];
  const result = runWorker(
    {
      queue: createQueue(admin),
      createAi: options.createAi ?? FAKE_AI,
      readBudget: () => FAR_CEILINGS,
      now: Date.now,
      log: createWorkerLogger((line) => lines.push(line)),
      enrichers: { note: enrichNote, link: createLinkEnricher(fetchPage) },
    },
    {},
  );
  return { result, lines, web };
}

describe("a link that redirects", () => {
  it("keeps the address of the last hop, with the saved address unchanged, and logs neither", async () => {
    const tag = randomUUID().slice(0, 8);
    const saved = `https://short.test/s${tag}`;
    const pages = {
      [saved]: { status: 301, headers: { location: `https://hop.test/one?c=${tag}` } },
      "https://hop.test/one": { status: 302, headers: { location: `https://www.landing${tag}.test/article?utm=${tag}` } },
      [`https://www.landing${tag}.test/article`]: PAGE("Landing"),
    };
    const link = await addLink(a, saved);
    const { result, lines, web } = run(pages);
    expect(await result).toMatchObject({ claimed: 1, done: 1 });
    expect(web.requested).toHaveLength(3);

    const item = await admin.from("items").select("source_url, status").eq("id", link.itemId).single();
    expect(item.data).toEqual({ source_url: saved, status: "ready" });
    expect(await finalOf(link.itemId)).toBe(`https://www.landing${tag}.test/article?utm=${tag}`);
    // Only the link, which this file stores as one saved before USE-137.
    expect(await readableColumnsOf(link.itemId)).toEqual(["source_url"]);
    // Not in the logs, the job or the stored error.
    const logged = lines.join("\n");
    for (const sentinel of [tag, "landing", "hop.test", "short.test"]) expect(logged).not.toContain(sentinel);
    expect(JSON.stringify(await getJob(link.jobId))).not.toContain(tag);
  });

  it("is found by a word that is only in the address it led to, with the reason link, by its owner only", async () => {
    const tag = randomUUID().replace(/-/g, "").slice(0, 10);
    const word = `zq${tag}`;
    const saved = "https://short.test/abc";
    const link = await addLink(a, saved);
    expect(await run({ [saved]: { status: 302, headers: { location: `https://${word}.test/page` } }, [`https://${word}.test/page`]: PAGE("Found") }).result).toMatchObject({ done: 1 });
    expect(await finalOf(link.itemId)).toBe(`https://${word}.test/page`);

    const mine = await foundByWords(a, word);
    const row = mine.find((hit) => hit.id === link.itemId);
    expect(row?.match).toEqual({ in: ["link"], meaning: false });
    // The row carries no final address: search answers with the saved one.
    expect(JSON.stringify(mine)).not.toContain(`${word}.test`);
    // B searches for the same word and finds nothing.
    expect(await foundByWords(b, word)).toEqual([]);
    // A word in neither address finds nothing.
    expect(await foundByWords(a, `zz${tag}nothing`)).toEqual([]);
  });

  it.each([
    ["a loopback address", "http://127.0.0.1/TAG", {}, "blocked_address"],
    ["a name that resolves to an internal address", "https://inside.test/TAG", { "inside.test": ["10.0.0.7"] }, "blocked_address"],
    ["a port that is not the default", "https://other.test:8443/TAG", {}, "port_not_allowed"],
    ["a file address", "file:///TAG/passwd", {}, "scheme_not_allowed"],
  ])("fails with the fetcher's reason on a hop to %s, and keeps no address", async (_what, target, dns, code) => {
    const tag = `T${randomUUID().slice(0, 8)}`;
    const saved = `https://short.test/r${tag}`;
    const location = target.replace("TAG", tag);
    const link = await addLink(a, saved);
    const { result, lines } = run({ [saved]: { status: 302, headers: { location } } }, { dns });
    expect(await result).toMatchObject({ claimed: 1, failed: 1 });
    expect(await itemStatus(link.itemId)).toBe("failed");
    expect(await finalOf(link.itemId)).toBeNull();
    const job = await getJob(link.jobId);
    expect(job.last_error).toBe(code);
    // Neither address is in the logs, the job or its stored error.
    expect(lines.join("\n")).not.toContain(tag);
    expect(JSON.stringify(job)).not.toContain(tag);
  });

  it.each([
    ["more than five redirects", (saved: string): Record<string, FakePage> => ({ [saved]: { status: 302, headers: { location: saved } } })],
    ["a chain that ends in 404", (saved: string): Record<string, FakePage> => ({ [saved]: { status: 302, headers: { location: "https://gone.test/page" } }, "https://gone.test/page": { status: 404 } })],
    ["a chain that ends in a file that is not a page", (saved: string): Record<string, FakePage> => ({ [saved]: { status: 302, headers: { location: "https://pdf.test/doc" } }, "https://pdf.test/doc": { contentType: "application/pdf", body: "%PDF" } })],
  ])("keeps no address for %s", async (_what, pages) => {
    const saved = `https://short.test/n${randomUUID().slice(0, 8)}`;
    const link = await addLink(a, saved);
    expect(await run(pages(saved)).result).toMatchObject({ claimed: 1, failed: 1 });
    expect(await finalOf(link.itemId)).toBeNull();
  });
});

describe("a link that does not lead elsewhere", () => {
  it("keeps no address when the page answers at the saved address, fragment and all", async () => {
    const link = await addLink(a, "https://site.test/page#section");
    expect(await run({ "https://site.test/page": PAGE("Same") }).result).toMatchObject({ done: 1 });
    expect(await itemStatus(link.itemId)).toBe("ready");
    expect(await finalOf(link.itemId)).toBeNull();
  });

  it("keeps no address when a redirect comes back to the saved page without its fragment", async () => {
    const link = await addLink(a, "https://site.test/page#section");
    const backAgain: FetchPage = async () => ({ ok: true, finalUrl: "https://site.test/page", kind: "html", title: "Same", description: null, text: "same", truncated: false, redirects: 2 });
    expect(await run({}, { fetchPage: backAgain }).result).toMatchObject({ done: 1 });
    expect(await finalOf(link.itemId)).toBeNull();
  });
});

describe("a link read again", () => {
  it("replaces the address when it leads elsewhere, clears it when it lands on the saved one, and keeps it when the read fails", async () => {
    const saved = "https://short.test/again";
    const link = await addLink(a, saved);
    const leadsTo = (target: string): Record<string, FakePage> => ({ [saved]: { status: 302, headers: { location: target } }, [target]: PAGE("Again") });

    expect(await run(leadsTo("https://first.test/x")).result).toMatchObject({ done: 1 });
    expect(await finalOf(link.itemId)).toBe("https://first.test/x");

    await queueAgain(link.jobId);
    expect(await run(leadsTo("https://second.test/y")).result).toMatchObject({ done: 1 });
    expect(await finalOf(link.itemId)).toBe("https://second.test/y");

    await queueAgain(link.jobId);
    expect(await run({ [saved]: PAGE("Home") }).result).toMatchObject({ done: 1 });
    expect(await finalOf(link.itemId)).toBeNull();

    await queueAgain(link.jobId);
    expect(await run(leadsTo("https://third.test/z")).result).toMatchObject({ done: 1 });
    await queueAgain(link.jobId);
    expect(await run({ [saved]: { status: 404 } }).result).toMatchObject({ failed: 1 });
    expect(await itemStatus(link.itemId)).toBe("failed");
    expect(await finalOf(link.itemId)).toBe("https://third.test/z");
  });

  it("writes nothing when \"don't analyze\" is switched on mid-fetch, and keeps an earlier address", async () => {
    const saved = "https://short.test/private";
    const link = await addLink(a, saved);
    await admin.from("items").update({ final_url: "https://earlier.test/kept" }).eq("id", link.itemId);
    const { result } = run(
      { [saved]: { status: 302, headers: { location: "https://later.test/new" } }, "https://later.test/new": PAGE("Later") },
      {
        afterFetch: async () => {
          // The service role stands in for the setting's trigger, the one app path that
          // marks an item after saving: a session cannot update the mark (USE-85).
          const switched = await admin.from("items").update({ skip_ai: true }).eq("id", link.itemId).eq("user_id", a.id).select("id");
          expect(switched.data).toHaveLength(1);
        },
      },
    );
    expect(await result).toMatchObject({ claimed: 1, done: 1 });
    expect(await itemStatus(link.itemId)).toBe("ready");
    expect(await finalOf(link.itemId)).toBe("https://earlier.test/kept");
  });
});

describe("complete_enrich_job and the final address", () => {
  /** A link of the user's whose job is running under a known lock, as a claim leaves it. */
  async function running(user: TestUser) {
    const link = await addLink(user, `https://short.test/${randomUUID()}`);
    const lockToken = randomUUID();
    const updated = await sql`update public.jobs set status = 'running', attempts = 1, locked_at = now(), claimed_at = now(), lock_token = ${lockToken} where id = ${link.jobId}`;
    if (updated.count !== 1) throw new Error("running: no such job");
    return { ...link, job: { job_id: link.jobId, user_id: user.id, lock_token: lockToken } };
  }
  // What a job hands over: a sealed address. The function never looks inside.
  const FINAL = `${SEALED_SHAPE}0a`;

  it("writes it for the job's own user with the job's own lock (so the refusals below mean something)", async () => {
    const job = await running(a);
    const { data, error } = await admin.rpc("complete_enrich_job", completeArgs(job.job, { p_final_url_sealed: FINAL }));
    expect(error).toBeNull();
    expect(data).toBe("done");
    expect(await sealedFinalOf(job.itemId)).toBe(FINAL);
  });

  it("writes nothing for a stale lock", async () => {
    const job = await running(a);
    const { data } = await admin.rpc("complete_enrich_job", completeArgs({ ...job.job, lock_token: randomUUID() }, { p_final_url_sealed: FINAL }));
    expect(data).toBe("stale");
    expect(await sealedFinalOf(job.itemId)).toBeNull();
    expect(await getJob(job.jobId)).toMatchObject({ status: "running" });
  });

  it("writes nothing when the call names user B for user A's job, and leaves B's rows alone", async () => {
    const job = await running(a);
    const before = await snapshot(b);
    const { data } = await admin.rpc("complete_enrich_job", completeArgs({ ...job.job, user_id: b.id }, { p_final_url_sealed: FINAL }));
    expect(data).toBe("stale");
    expect(await sealedFinalOf(job.itemId)).toBeNull();
    expect(await snapshot(b)).toBe(before);
  });

  it("leaves the address as it was when no description is stored", async () => {
    const job = await running(a);
    await admin.from("items").update({ final_url_sealed: `${SEALED_SHAPE}0b` }).eq("id", job.itemId);
    const { data } = await admin.rpc("complete_enrich_job", completeArgs(job.job, { p_store_content: false, p_final_url_sealed: FINAL }));
    expect(data).toBe("done");
    expect(await sealedFinalOf(job.itemId)).toBe(`${SEALED_SHAPE}0b`);
  });

  it("exists once, takes it sealed, and only the service role may run it", async () => {
    const rows = await sql`
      select p.oid::regprocedure::text as signature,
             has_function_privilege('service_role', p.oid, 'execute') as service_role,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('public', p.oid, 'execute') as everyone
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'complete_enrich_job'`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      {
        signature:
          "complete_enrich_job(uuid,uuid,uuid,boolean,bytea,bytea,bytea,bytea,bytea,bytea,text,integer[],integer[],integer[],smallint,timestamp with time zone,double precision[],text,bigint,bigint,bigint)",
        service_role: true,
        authenticated: false,
        anon: false,
        everyone: false,
      },
    ]);
    const job = await running(a);
    for (const client of [a.client, anon]) {
      const { error } = await client.rpc("complete_enrich_job", completeArgs(job.job, { p_final_url_sealed: FINAL }));
      expect(error).not.toBeNull();
    }
    expect(await sealedFinalOf(job.itemId)).toBeNull();
  });
});

describe("the column's own rule", () => {
  // The rule the worker applies (`fitsFinalUrlColumn`) and the database's
  // check must agree on every value, or a value the worker hands over could
  // fail a job on every retry.
  const SAMPLES: [string, string][] = [
    ["a plain address", "https://example.com/"],
    ["http", "http://example.com/a?b=c#d"],
    ["percent-encoding", "https://example.com/%E2%80%AE"],
    ["2,048 characters", `https://example.com/${"a".repeat(2048 - 20)}`],
    ["2,049 characters", `https://example.com/${"a".repeat(2049 - 20)}`],
    ["another scheme", "ftp://example.com/"],
    ["a scheme in capitals", "HTTPS://example.com/"],
    ["a script address", "javascript:alert(1)"],
    ["nothing after the scheme", "https://"],
    ["a space", "https://example.com/a b"],
    ["a tab", "https://example.com/a\tb"],
    ["a line break", "https://example.com/a\nb"],
    ["a delete character", "https://example.com/\u007f"],
    ["a control character", "https://example.com/\u0001"],
    ["a letter outside ASCII", "https://bücher.example/"],
    ["a right-to-left override", "https://example.com/‮"],
    ["an empty string", ""],
  ];

  it("takes exactly the values the worker's rule takes", async () => {
    const link = await addLink(a, "https://example.com/rule");
    const agreed: string[] = [];
    for (const [what, value] of SAMPLES) {
      const written = await admin.from("items").update({ final_url: value }).eq("id", link.itemId).select("final_url");
      const takes = written.error === null;
      if (!takes) expect(written.error?.code, what).toBe("23514");
      expect(takes, what).toBe(fitsFinalUrlColumn(value));
      if (takes) agreed.push(what);
    }
    // Both sides of the rule were met: the comparison is not of refusals only.
    expect(agreed).toEqual(["a plain address", "http", "percent-encoding", "2,048 characters"]);
  });

  it.each([
    ["a note", () => ({ kind: "note", user_note: "a note" })],
    ["an image", () => ({ kind: "image", file_path: `${a.id}/${randomUUID()}.png` })],
  ])("refuses an address on %s", async (_what, row) => {
    const inserted = await admin.from("items").insert({ user_id: a.id, skip_ai: true, ...row(), final_url: "https://example.com/" }).select("id");
    expect(inserted.error?.code).toBe("23514");
  });
});

describe("another account", () => {
  /** A link of the user's that led elsewhere, written as the worker writes it. */
  async function ledElsewhere(user: TestUser, word: string) {
    const link = await addLink(user, `https://short.test/${randomUUID()}`);
    await sql`update public.jobs set run_after = now() + interval '1 year' where id = ${link.jobId}`;
    const set = await admin.from("items").update({ final_url: `https://${word}.test/landing` }).eq("id", link.itemId).select("id");
    if (set.error) throw new Error(`led elsewhere: ${set.error.message}`);
    return link;
  }

  it("cannot read B's final address, or find B's link by a word in it, while B can", async () => {
    const word = `zb${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const theirs = await ledElsewhere(b, word);
    // B reads and finds their own.
    expect((await b.client.from("items").select("final_url").eq("id", theirs.itemId)).data).toEqual([{ final_url: `https://${word}.test/landing` }]);
    const byB = await b.client.rpc("search_items", { p_query: word, p_embedding: null, p_embedding_model: null, p_min_similarity: 1, p_limit: 51 });
    expect((byB.data as { id: string }[]).map((row) => row.id)).toContain(theirs.itemId);
    // A gets nothing of it.
    expect((await a.client.from("items").select("final_url").eq("id", theirs.itemId)).data).toEqual([]);
    expect((await a.client.from("items").select("id, final_url").eq("final_url", `https://${word}.test/landing`)).data).toEqual([]);
    const byA = await a.client.rpc("search_items", { p_query: word, p_embedding: null, p_embedding_model: null, p_min_similarity: 1, p_limit: 51 });
    expect(byA.error).toBeNull();
    expect(byA.data).toEqual([]);
    expect((await anon.from("items").select("final_url").eq("id", theirs.itemId)).data ?? []).toEqual([]);
  });

  it("lets a signed-in user change their own note (so the refusals below mean something)", async () => {
    const mine = await ledElsewhere(a, "own");
    const changed = await a.client.from("items").update({ user_note: "mine" }).eq("id", mine.itemId).select("id");
    expect(changed.error).toBeNull();
    expect(changed.data).toHaveLength(1);
  });

  it("cannot write a final address: not on a new item, not on their own, not on B's", async () => {
    const mine = await ledElsewhere(a, "mine");
    const theirs = await ledElsewhere(b, "theirs");
    const [beforeA, beforeB] = [await finalOf(mine.itemId), await finalOf(theirs.itemId)];

    const inserted = await a.client.from("items").insert({ kind: "link", source_url: "https://example.com/new", final_url: "https://planted.test/" }).select("id");
    expect(inserted.error?.code).toBe("42501");
    for (const id of [mine.itemId, theirs.itemId]) {
      const updated = await a.client.from("items").update({ final_url: "https://planted.test/" }).eq("id", id).select("id");
      expect(updated.error?.code).toBe("42501");
      const cleared = await a.client.from("items").update({ final_url: null }).eq("id", id).select("id");
      expect(cleared.error?.code).toBe("42501");
    }
    expect(await finalOf(mine.itemId)).toBe(beforeA);
    expect(await finalOf(theirs.itemId)).toBe(beforeB);
    expect((await admin.from("items").select("id").eq("final_url", "https://planted.test/")).data).toEqual([]);
  });
});

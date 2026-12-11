import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import type { AiAdapter } from "@/lib/ai/adapter";
import { createQueue } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { admin, createUserWithData, deleteUser, type TestUser } from "./helpers";
import { addNote, claim, completeArgs, deleteNotes, getJob, itemStatus, NOTES_ONLY, usageTotal } from "./queue-helpers";

// "Don't analyze" can be switched on at any moment while a job is in
// progress. Whenever that happens, no description or vector may be stored,
// and nothing more may be sent to a provider.
let a: TestUser;

beforeAll(async () => {
  a = await createUserWithData("skip-alice");
});

afterEach(() => deleteNotes(a));

afterAll(() => deleteUser(a));

/**
 * Switch "don't analyze" on mid-job. The service role stands in for the
 * setting's trigger, the one app path that marks an item after saving: a
 * signed-in session can no longer update the mark itself (USE-85).
 */
async function switchOn(itemId: string) {
  const { data, error } = await admin.from("items").update({ skip_ai: true }).eq("id", itemId).eq("user_id", a.id).select("id");
  if (error || data?.length !== 1) throw new Error("could not switch on skip_ai");
}

const stored = async (itemId: string) => ({
  content: (await admin.from("item_content").select("item_id").eq("item_id", itemId)).data,
  vectors: (await admin.from("item_embeddings").select("item_id").eq("item_id", itemId)).data,
});

const description = { title: "A title", summary: "A summary", itemType: "note" as const, tags: ["t"], extractedText: "" };

function run(ai: AiAdapter) {
  return runWorker({ queue: createQueue(admin), createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: () => {}, enrichers: NOTES_ONLY });
}

describe("complete_enrich_job and \"don't analyze\"", () => {
  it("stores a description and a vector when the switch is off (so the next test means something)", async () => {
    const note = await addNote(a, "analyze me");
    const [job] = await claim();
    expect((await admin.rpc("complete_enrich_job", completeArgs(job))).data).toBe("done");
    const rows = await stored(note.itemId);
    expect(rows.content).toHaveLength(1);
    expect(rows.vectors).toHaveLength(1);
  });

  it("discards the description and the vector when the switch is on at the moment of writing", async () => {
    const note = await addNote(a, "changed my mind");
    const [job] = await claim();
    await switchOn(note.itemId);
    const usageBefore = await usageTotal(a);

    // The worker still passes a full result, as it would if it had not noticed.
    const { data, error } = await admin.rpc("complete_enrich_job", completeArgs(job));
    expect(error).toBeNull();
    expect(data).toBe("done");

    expect(await stored(note.itemId)).toEqual({ content: [], vectors: [] });
    expect(await itemStatus(note.itemId)).toBe("ready");
    expect(await getJob(note.jobId)).toMatchObject({ status: "done", lock_token: null });
    // The tokens were spent before the switch was seen, so they are still counted.
    const usageAfter = await usageTotal(a);
    expect(usageAfter.input - usageBefore.input).toBe(100);
    expect(usageAfter.embedding - usageBefore.embedding).toBe(7);
  });
});

describe("the worker and \"don't analyze\" switched on mid-job", () => {
  it("while the describe call is in flight: nothing is stored and nothing further is sent", async () => {
    const note = await addNote(a, "switch during describe");
    let describeCalls = 0;
    let embedCalls = 0;
    const ai: AiAdapter = {
      async describe(_input, options) {
        describeCalls++;
        // The owner flips the switch while the provider is still working.
        await switchOn(note.itemId);
        options?.onUsage?.({ inputTokens: 9, outputTokens: 2, embeddingTokens: 0 });
        return { status: "ok", model: "test/describe", inputTokens: 9, outputTokens: 2, description };
      },
      async embed() {
        embedCalls++;
        return { embedding: [0.6, 0.8], dimensions: 2, model: "test/embed", tokens: 4 };
      },
    };
    const usageBefore = await usageTotal(a);

    expect(await run(ai)).toMatchObject({ status: "ok", claimed: 1, done: 1 });

    expect(describeCalls).toBe(1);
    expect(embedCalls).toBe(0);
    expect(await stored(note.itemId)).toEqual({ content: [], vectors: [] });
    expect(await itemStatus(note.itemId)).toBe("ready");
    expect((await getJob(note.jobId)).status).toBe("done");
    const usageAfter = await usageTotal(a);
    expect(usageAfter.input - usageBefore.input).toBe(9);
    expect(usageAfter.embedding - usageBefore.embedding).toBe(0);
  });

  it("while the embed call is in flight: the database refuses the result the worker hands over", async () => {
    const note = await addNote(a, "switch during embed");
    const ai: AiAdapter = {
      async describe() {
        return { status: "ok", model: "test/describe", inputTokens: 9, outputTokens: 2, description };
      },
      async embed() {
        // After the worker's last read of the switch: only the database can catch this.
        await switchOn(note.itemId);
        return { embedding: [0.6, 0.8], dimensions: 2, model: "test/embed", tokens: 4 };
      },
    };

    expect(await run(ai)).toMatchObject({ status: "ok", claimed: 1, done: 1 });

    expect(await stored(note.itemId)).toEqual({ content: [], vectors: [] });
    expect(await itemStatus(note.itemId)).toBe("ready");
    expect((await getJob(note.jobId)).status).toBe("done");
  });
});

describe("a note of nothing but spaces", () => {
  it("fails once with its own code, without an AI call and without a retry", async () => {
    const note = await addNote(a, "  \n\t  ");
    let calls = 0;
    const ai: AiAdapter = {
      async describe() {
        calls++;
        return { status: "invalid", model: "test/describe", inputTokens: 0, outputTokens: 0 };
      },
      async embed() {
        calls++;
        return null;
      },
    };

    expect(await run(ai)).toMatchObject({ status: "ok", claimed: 1, failed: 1, retried: 0 });
    expect(calls).toBe(0);
    expect(await getJob(note.jobId)).toMatchObject({ status: "failed", attempts: 1, last_error: "empty_note" });
    expect(await itemStatus(note.itemId)).toBe("failed");
  });
});

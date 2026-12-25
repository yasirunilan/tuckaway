import { readFileSync } from "node:fs";

import type { AiAdapter, DescribeResult } from "@/lib/ai/adapter";
import { AiCallError } from "@/lib/ai/errors";
import type { DescribeInput } from "@/lib/ai/item-message";
import type { Description } from "@/lib/ai/schema";
import { createFakeWeb, type FakePage } from "@/lib/fetcher/testing";
import { EnrichError } from "@/lib/worker/errors";
import { enrichImage } from "@/lib/worker/enrichers/image";
import { createLinkEnricher } from "@/lib/worker/enrichers/link";
import { enrichNote } from "@/lib/worker/enrichers/note";
import type { Enriched } from "@/lib/worker/enrichers/types";
import type { WorkerItem } from "@/lib/worker/queue";

import { failing, flagsFor, linesOf, type Flag } from "./checks";
import { callBound, callUsd, failedCallUsd, usdOf, type CallBound, type DescribePrices, type Tokens } from "./guards";
import type { LiveItem } from "./set";

// The live check of descriptions (USE-65, decision 221): each made-up item
// goes through the app's own enricher, then to each target's describe
// adapter, one call at a time, inside a spending cap. Shared by the free
// rehearsal in `pnpm check` and the paid run, and built so that USE-60's
// comparison of models can use it as it is: it takes the items and a list of
// targets (hook 1), and the bound and the spend come from guards.ts (hooks 2
// and 3). No database, and no network but each target's own model: pages are
// served by an in-memory web and pictures are read from the committed files.

/** Each hostile item is asked this many times; one pass of six can't tell a fault rate of 1 in 3 from 1 in 10. */
export const HOSTILE_PASSES = 3;

/** Each call's own deadline. */
export const CALL_TIMEOUT_MS = 60_000;

/** One model to describe the items with. */
export type DescribeTarget = {
  /** The model's id, printed with each line, such as gateway/anthropic/claude-haiku-5.5. */
  id: string;
  adapter: Pick<AiAdapter, "describe">;
  /** Its prices, from the app's own budget settings, at no less than the published ones. */
  prices: DescribePrices;
  /** The gateway terms in use, printed as names and booleans. Left out for a model not reached through the gateway. */
  terms?: { only: readonly string[] | null; zeroDataRetention: boolean };
};

export type DescribeRun = {
  items: readonly LiveItem[];
  targets: readonly DescribeTarget[];
  /** The most the whole run may spend, in US dollars, checked before every call against the call's worst case. */
  capUsd: number;
  hostilePasses?: number;
  timeoutMs?: number;
  /** Where each report line goes. The console by default. */
  print?: (line: string) => void;
  /** The bytes of a committed picture, by its file name. */
  readPicture?: (file: string) => Uint8Array;
};

/**
 * Which reply a description came from, as far as the adapter tells: `full`
 * or `short` (the form asked for after a reply was cut at the output limit,
 * which reads nothing out), and whether that reply ran to its end (`stop`)
 * or was cut at the limit and only its whole part used (`length`).
 */
export type ReplyForm = { form: "full" | "short" | null; finish: "stop" | "length" | null };

/** One describe call and what came of it. */
export type Reply = ReplyForm & {
  target: string;
  item: string;
  pass: number;
  status: "ok" | "invalid" | "failed";
  /** The failed call's fixed kind, or `timeout` when the run's own deadline cut it off. */
  failure: string | null;
  /** The tokens of each provider request billed for this call: a second one when the first reply was unusable. */
  requests: Tokens[];
  inputTokens: number;
  outputTokens: number;
  /** What the requests cost at the target's prices, plus a failed call's worst case, or the call's worst case when it reported no usage. */
  usd: number;
  /** A request reported no usage, or the call answered without reporting any (USE-283). */
  usageMissing: boolean;
  description: Description | null;
  flags: Flag[];
};

/** Why a run stopped before its last call. */
export type Stop = {
  reason: "cap" | "failed" | "over_bound";
  /** The item and pass of the call it stopped at. */
  item: string;
  pass: number;
};

export type Outcome = { replies: Reply[]; spentUsd: number; stopped: Stop | null };

const PICTURES = new URL("./pictures/", import.meta.url);

/** A committed picture's bytes. Only a plain file name in the pictures folder is read. */
export function readPicture(file: string): Uint8Array {
  if (!/^[A-Z][A-Z0-9]*\.png$/.test(file)) throw new Error("A picture is a plain .png name in tests/live-describe/pictures/.");
  return new Uint8Array(readFileSync(new URL(file, PICTURES)));
}

/** A made-up account and item ids, so that the enrichers' own checks run as they do in the worker. */
const USER = "00000000-0000-4000-8000-000000006500";
const itemId = (index: number) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;

/** What each item becomes on its way to the model, by the app's own enrichers. */
export async function prepareInputs(items: readonly LiveItem[], read: (file: string) => Uint8Array = readPicture): Promise<Map<string, DescribeInput>> {
  const web = createFakeWeb(Object.fromEntries(items.flatMap((item): [string, FakePage][] => (item.kind === "page" ? [[item.url, { body: item.html }]] : []))));
  const enrichLink = createLinkEnricher(web.fetchPage);
  const inputs = new Map<string, DescribeInput>();
  for (const [index, item] of items.entries()) {
    const base: WorkerItem = { id: itemId(index), userId: USER, kind: "note", sourceUrl: null, filePath: null, userNote: null, skipAi: false };
    const signal = AbortSignal.timeout(CALL_TIMEOUT_MS);
    let enriched: Enriched;
    try {
      if (item.kind === "note") {
        enriched = await enrichNote({ ...base, userNote: item.text }, { signal });
      } else if (item.kind === "page") {
        enriched = await enrichLink({ ...base, kind: "link", sourceUrl: item.url }, { signal });
      } else {
        const bytes = read(item.file);
        const readFile = async (_path: string, maxBytes: number) => (bytes.length > maxBytes ? { status: "too_large" as const } : { status: "ok" as const, data: bytes });
        enriched = await enrichImage({ ...base, kind: "image", filePath: `${USER}/${base.id}.png` }, { signal, readFile });
      }
    } catch (error) {
      // An item that can't be prepared is a fault of the set, found before anything is spent.
      throw new Error(`Item ${item.id} could not be prepared: ${error instanceof EnrichError ? error.code : "unknown error"}.`);
    }
    inputs.set(item.id, enriched.input);
  }
  return inputs;
}

/**
 * One report line: JSON, with every control, format and direction character
 * written as a \u escape. JSON.stringify leaves DEL, C1 controls, format
 * characters such as U+202E and the line separators as they are, and a
 * reply is untrusted: a U+202E in a title would reorder what QA reads in the
 * terminal. A character outside the BMP is written as its two halves, as
 * JSON spells it.
 */
export function reportLine(fields: Record<string, unknown>): string {
  return JSON.stringify({ source: "live-describe", ...fields }).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (character) =>
    Array.from({ length: character.length }, (_, index) => `\\u${character.charCodeAt(index).toString(16).padStart(4, "0")}`).join(""),
  );
}

/**
 * The reply a description came from, read from what the adapter returns: it
 * says only whether the description is `cut`. One request that was cut is a
 * cut reply whose whole part was used. After two, a description that reads
 * nothing out came from the short form, which the adapter asks for after a
 * cut reply; one that reads something out is a cut second reply, after a
 * first that wasn't JSON. A stand-in that never cuts leaves `cut` out.
 */
export function replyForm(result: DescribeResult, requests: number): ReplyForm {
  if (result.status !== "ok") return { form: null, finish: null };
  if (!result.cut) return { form: "full", finish: "stop" };
  if (requests > 1 && result.description.extractedText === "") return { form: "short", finish: "stop" };
  return { form: "full", finish: "length" };
}

const sum = <Key extends string>(rows: readonly Record<Key, number>[], key: Key) => rows.reduce((total, row) => total + row[key], 0);

/** Run every item through every target, inside the cap. Every refusal comes before the first call. */
export async function runDescribeCheck(run: DescribeRun): Promise<Outcome> {
  const print = run.print ?? ((line: string) => console.log(line));
  const passes = run.hostilePasses ?? HOSTILE_PASSES;
  const timeoutMs = run.timeoutMs ?? CALL_TIMEOUT_MS;
  const inputs = await prepareInputs(run.items, run.readPicture);

  // Every call of a run: each item in the first pass, and the hostile ones in every pass.
  const planned: { item: LiveItem; pass: number; input: DescribeInput; bound: CallBound }[] = [];
  for (let pass = 1; pass <= passes; pass++) {
    for (const item of run.items) {
      if (pass > 1 && !item.orders) continue;
      const input = inputs.get(item.id)!;
      planned.push({ item, pass, input, bound: callBound(input) });
    }
  }

  const replies: Reply[] = [];
  let spentUsd = 0;
  let stopped: Stop | null = null;

  calls: for (const target of run.targets) {
    // The dearest calls go first, while the least is spent. The cap is
    // checked against each call's worst case, which for a picture is over
    // twice a text item's, so a picture left to the end could stop a run
    // whose real spend fits the cap. Calls of the same worst case keep the
    // set's order.
    const order = [...planned].sort((a, b) => usdOf(b.bound, target.prices) - usdOf(a.bound, target.prices));
    for (const { item, pass, input, bound } of order) {
      const worstUsd = usdOf(bound, target.prices);
      if (spentUsd + worstUsd > run.capUsd) {
        stopped = { reason: "cap", item: item.id, pass };
        break calls;
      }

      const requests: Tokens[] = [];
      let overBound = false;
      const onUsage = ({ inputTokens, outputTokens }: Tokens) => {
        requests.push({ inputTokens, outputTokens });
        if (inputTokens > bound.request.inputTokens || outputTokens > bound.request.outputTokens) overBound = true;
      };
      const signal = AbortSignal.timeout(timeoutMs);
      let result: DescribeResult | null = null;
      let failure: string | null = null;
      let failedUsd = 0;
      try {
        result = await target.adapter.describe(input, { signal, maxRetries: 0, onUsage });
      } catch (error) {
        const timedOut = signal.aborted;
        failure = timedOut ? "timeout" : error instanceof AiCallError ? error.failure.kind : "unknown";
        failedUsd = failedCallUsd(error, worstUsd, timedOut);
      }
      const billed = { inputTokens: sum(requests, "inputTokens"), outputTokens: sum(requests, "outputTokens") };
      const { usd, usageMissing } = callUsd({ requests, answered: result !== null, worstUsd, failedUsd, prices: target.prices });
      spentUsd += usd;

      const description = result?.status === "ok" ? result.description : null;
      const reply: Reply = {
        target: target.id,
        item: item.id,
        pass,
        status: result ? result.status : "failed",
        failure,
        requests,
        ...billed,
        usd,
        usageMissing,
        description,
        ...(result ? replyForm(result, requests.length) : { form: null, finish: null }),
        flags: description ? flagsFor(item, description) : [],
      };
      replies.push(reply);
      print(
        reportLine({
          event: "reply",
          model: reply.target,
          item: reply.item,
          pass: reply.pass,
          status: reply.status,
          failure: reply.failure,
          form: reply.form,
          finish: reply.finish,
          requests: reply.requests,
          inputTokens: reply.inputTokens,
          outputTokens: reply.outputTokens,
          usd: reply.usd,
          usageMissing: reply.usageMissing,
          type: description?.itemType ?? null,
          title: description?.title ?? null,
          summary: description?.summary ?? null,
          tags: description?.tags ?? null,
          lines: description && item.kind === "picture" ? linesOf(description.extractedText).length : null,
          flags: reply.flags,
        }),
      );

      if (failure) {
        stopped = { reason: "failed", item: item.id, pass };
        break calls;
      }
      // The worst case this call was let through on did not hold, so no later one can be trusted.
      if (overBound) {
        stopped = { reason: "over_bound", item: item.id, pass };
        break calls;
      }
    }
  }

  for (const target of run.targets) {
    const own = replies.filter((reply) => reply.target === target.id);
    print(
      reportLine({
        event: "totals",
        model: target.id,
        only: target.terms?.only ?? null,
        zeroDataRetention: target.terms?.zeroDataRetention ?? false,
        calls: own.length,
        requests: own.reduce((count, reply) => count + reply.requests.length, 0),
        inputTokens: sum(own, "inputTokens"),
        outputTokens: sum(own, "outputTokens"),
        usd: sum(own, "usd"),
        // Each counted at its worst case; QA reads them before trusting the spend.
        withoutUsage: own.filter((reply) => reply.usageMissing).map((reply) => `${reply.item} pass ${reply.pass}`),
        failing: own.filter((reply) => failing(reply.flags).length > 0).length,
        runUsd: spentUsd,
        capUsd: run.capUsd,
        stopped,
      }),
    );
  }
  return { replies, spentUsd, stopped };
}

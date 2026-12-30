import { z } from "zod";

import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { readSessionBusy } from "@/lib/auth/session-busy";
import { parseBudgetStatus } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import { parseDataBudget, type DataBudget } from "@/lib/limits/data-budget";
import type { Fetcher } from "@/lib/save/client";

// The import screen's calls to the app (USE-24). Each names the account the
// page was drawn for. Nothing a person chose, such as a file name, is sent.

const TIMEOUT_MS = 15_000;

export type CallError = "signed_out" | "account_changed" | "failed";
/**
 * Starting an import can also meet Tuckaway busy (USE-226), or an account that
 * has started too many of them (USE-395): then nothing was made, and the
 * images stay chosen.
 */
export type StartError = CallError | "session_busy" | "import_limit";

function post(fetcher: Fetcher, path: string, body: unknown, owner: string): Promise<Response> {
  return fetcher(path, {
    method: "POST",
    headers: { "content-type": "application/json", [PAGE_ACCOUNT_HEADER]: owner },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

async function errorOf(response: Response): Promise<CallError> {
  if (response.status === 401) return "signed_out";
  if (response.status === 409) {
    try {
      const code = ((await response.json()) as { error?: unknown } | null)?.error;
      if (code === "account_changed") return "account_changed";
    } catch {
      // Not the app's reply.
    }
  }
  return "failed";
}

async function startErrorOf(response: Response): Promise<StartError> {
  if (await readSessionBusy(response)) return "session_busy";
  if (response.status === 429) {
    try {
      const code = ((await response.json()) as { error?: unknown } | null)?.error;
      if (code === "import_limit") return "import_limit";
    } catch {
      // Not the app's reply.
    }
  }
  return errorOf(response);
}

const created = z.object({ skipAi: z.boolean() });

/**
 * Start the import. `skipAi` as USE-25's rule for the add sheet: true when the
 * switch is on, false only when the owner turned it off while their setting
 * is on, otherwise left out. The answer is the batch's choice as the server
 * fixed it. Never throws.
 */
export async function createImport(fetcher: Fetcher, id: string, skipAi: boolean | undefined, owner: string): Promise<{ ok: true; skipAi: boolean } | { ok: false; error: StartError }> {
  try {
    const body: Record<string, unknown> = { id };
    if (skipAi !== undefined) body.skipAi = skipAi;
    const response = await post(fetcher, "/api/imports", body, owner);
    if (response.status !== 201 && response.status !== 200) return { ok: false, error: await startErrorOf(response) };
    const parsed = created.safeParse(await response.json());
    return parsed.success ? { ok: true, skipAi: parsed.data.skipAi } : { ok: false, error: "failed" };
  } catch {
    return { ok: false, error: "failed" };
  }
}

const counts = z.object({ pending: z.number().int().nonnegative(), ready: z.number().int().nonnegative(), failed: z.number().int().nonnegative() });

export type ReadCounts = z.infer<typeof counts>;

/**
 * The import's items by status. While any are pending, the server may start
 * reading them. `skipAi`: the batch's "don't analyze" now, which the owner's
 * setting can turn on while the import runs (USE-54); null when the reply did
 * not carry it. Never throws.
 */
export async function checkImport(
  fetcher: Fetcher,
  id: string,
  owner: string,
): Promise<{ ok: true; counts: ReadCounts; budget: BudgetStatus | null; importsWaiting: number | null; skipAi: boolean | null; dataBudget: DataBudget | null } | { ok: false; error: CallError }> {
  try {
    const response = await post(fetcher, `/api/imports/${encodeURIComponent(id)}/check`, {}, owner);
    if (response.status !== 200) return { ok: false, error: await errorOf(response) };
    const body: unknown = await response.json();
    const parsed = counts.safeParse(body);
    // The daily AI ceiling, while images wait (USE-38). A field that cannot be read is no news.
    const budget = parseBudgetStatus((body as { budget?: unknown } | null)?.budget);
    // Every imported image still waiting, for the estimate (USE-56). Anything but a whole number is none.
    const waiting = (body as { importsWaiting?: unknown } | null)?.importsWaiting;
    const importsWaiting = typeof waiting === "number" && Number.isSafeInteger(waiting) && waiting >= 0 ? waiting : null;
    const skipAi = (body as { skipAi?: unknown } | null)?.skipAi;
    // The image allowance (USE-166), while items wait; null when it is not known.
    const dataBudget = parseDataBudget((body as { dataBudget?: unknown } | null)?.dataBudget);
    return parsed.success ? { ok: true, counts: parsed.data, budget, importsWaiting, skipAi: typeof skipAi === "boolean" ? skipAi : null, dataBudget } : { ok: false, error: "failed" };
  } catch {
    return { ok: false, error: "failed" };
  }
}

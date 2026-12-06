import { createAiAdapterFromConfig } from "@/lib/ai/adapter";
import { isAuthorizedWorkerRequest } from "@/lib/worker/auth";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue } from "@/lib/worker/queue";
import { readWorkerOptions, runWorker } from "@/lib/worker/run";

// Must stay above the worker's run budget and below its visibility timeout.
// `src/lib/worker/run.test.ts` checks both.
export const maxDuration = 120;

const NO_STORE = { "cache-control": "no-store" };

async function handle(request: Request): Promise<Response> {
  // Every refusal looks the same, so a caller learns nothing about why.
  if (!isAuthorizedWorkerRequest(request, process.env)) {
    return new Response(null, { status: 401, headers: NO_STORE });
  }

  const log = createWorkerLogger();
  let result;
  try {
    result = await runWorker(
      { queue: createQueue(), createAi: createAiAdapterFromConfig, now: Date.now, log },
      readWorkerOptions(),
    );
  } catch {
    // Missing database settings or a bad worker setting. The cause is not
    // logged or returned: only fixed codes leave the worker.
    log({ event: "run_finished", outcome: "config_error" });
    return Response.json({ status: "config_error" }, { status: 500, headers: NO_STORE });
  }

  // Counts only: no identifiers and no content. A busy provider is an
  // expected outcome, not a fault of this server: the run stopped claiming
  // and its jobs wait as the provider asked, so it answers 200 and the body
  // says so.
  const expected = result.status === "ok" || result.status === "ai_busy";
  return Response.json(result, { status: expected ? 200 : 500, headers: NO_STORE });
}

// GET exists because schedulers such as Vercel's call with GET and send the
// same bearer header. Both methods run the same check.
export const GET = handle;
export const POST = handle;

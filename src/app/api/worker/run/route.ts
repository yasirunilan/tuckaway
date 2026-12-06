import { isAuthorizedWorkerRequest } from "@/lib/worker/auth";
import { startWorkerRun } from "@/lib/worker/start";

// Must stay above the worker's run budget and below its visibility timeout.
// `src/lib/worker/run.test.ts` checks both.
export const maxDuration = 120;

const NO_STORE = { "cache-control": "no-store" };

async function handle(request: Request): Promise<Response> {
  // Every refusal looks the same, so a caller learns nothing about why.
  if (!isAuthorizedWorkerRequest(request, process.env)) {
    return new Response(null, { status: 401, headers: NO_STORE });
  }

  const result = await startWorkerRun();
  if (result.status === "config_error") {
    return Response.json(result, { status: 500, headers: NO_STORE });
  }

  // Counts only: no identifiers and no content. A busy provider and a
  // reached daily AI ceiling are expected outcomes, not faults of this
  // server: the run stopped claiming and its jobs wait, so it answers 200 and
  // the body says so.
  const expected = result.status === "ok" || result.status === "ai_busy" || result.status === "ai_ceiling";
  return Response.json(result, { status: expected ? 200 : 500, headers: NO_STORE });
}

// GET exists because schedulers such as Vercel's call with GET and send the
// same bearer header. Both methods run the same check. Vercel's schedule in
// `vercel.json` sends POST.
export const GET = handle;
export const POST = handle;

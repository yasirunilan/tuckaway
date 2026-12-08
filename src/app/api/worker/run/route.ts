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

  // The scheduled run is the only one that sweeps unconfirmed uploads
  // (USE-28): this route is the only caller that passes the secret check.
  const result = await startWorkerRun({ sweepOrphans: true });
  if (result.status === "config_error") {
    return Response.json(result, { status: 500, headers: NO_STORE });
  }

  // Counts only: no identifiers and no content. A busy provider is an
  // expected outcome, not a fault of this server: the run stopped claiming
  // and its jobs wait as the provider asked, so it answers 200 and the body
  // says so.
  const expected = result.status === "ok" || result.status === "ai_busy";
  return Response.json(result, { status: expected ? 200 : 500, headers: NO_STORE });
}

// GET exists because schedulers such as Vercel's call with GET and send the
// same bearer header. Both methods run the same check. Vercel's schedule in
// `vercel.json` sends POST.
export const GET = handle;
export const POST = handle;

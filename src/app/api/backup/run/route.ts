import { isAuthorizedWorkerRequest } from "@/lib/worker/auth";
import { EXPECTED_OUTCOMES } from "@/lib/worker/backup/run";
import { startBackupRun } from "@/lib/worker/backup/start";

// The daily backup (USE-47), on its own schedule (vercel.json). Hobby's
// longest run: the job starts no account after 185 seconds and stops itself
// at 270 (src/lib/worker/backup/run.ts), counted from when the request
// arrived.
export const maxDuration = 300;

const NO_STORE = { "cache-control": "no-store" };

async function handle(request: Request): Promise<Response> {
  // First: the run's limits count from here, not from when its work starts.
  const requestAt = Date.now();
  // The worker route's secret and check: every refusal looks the same.
  if (!isAuthorizedWorkerRequest(request, process.env)) {
    return new Response(null, { status: 401, headers: NO_STORE });
  }
  // Counts and fixed codes only: no account, name, address or content.
  const result = await startBackupRun(process.env, requestAt);
  return Response.json(result, { status: EXPECTED_OUTCOMES.has(result.outcome) ? 200 : 500, headers: NO_STORE });
}

// GET as on the worker route; Vercel's schedule sends POST.
export const GET = handle;
export const POST = handle;

import { connection } from "next/server";

// The answer to a warm-up (USE-172, decision 209): a GET to a save's path,
// sent with no cookie while the person is still choosing what to save, so
// that the function behind the path has started by the time the save itself
// arrives. Saving runs in a function of its own, which on a quiet app starts
// cold, and a cold start was most of the wait for "Saved".
//
// It reads nothing: no cookie, no header, no body and no setting. It calls
// nothing, counts nothing against any limit and logs nothing. So it costs an
// invocation and a moment of CPU, and nothing a caller sends can change what
// it does or what it answers. The same path answered 405 to anyone before.

/** 204, no body, and never kept by a cache. */
export async function warmUp(): Promise<Response> {
  // Without this the build would prerender the reply, which reads nothing,
  // and serve it from its output: the function would never start.
  await connection();
  return new Response(null, { status: 204, headers: { "cache-control": "private, no-store" } });
}

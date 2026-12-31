import { readRequest, type WorkerRequest } from "../messages";
import { dismissRecord, forgetAccount, SHARE_CACHE, signedIn } from "../store";
import type { WorkerContext } from "./context";
import type { Emptying } from "./emptying";
import { decide, keep } from "./keep";
import type { MessageEvent, MessageSource } from "./scope";
import type { Sender } from "./send";

// What the share worker does when a page of the app asks (USE-389, USE-404).
// ../messages.ts has the requests and what each is answered.
//
// A page of another website can't reach the worker, and a request in any other
// form is ignored. A share is only ever kept for the page at that share's own
// address: the worker's, or the share page.

export function createRequests(context: WorkerContext, emptying: Emptying, sender: Sender): (event: Pick<MessageEvent, "data" | "source" | "ports">) => Promise<void> {
  const { scope, inTurn } = context;

  async function withCache(work: (cache: Cache) => Promise<void>): Promise<true> {
    // Looked for first: opening it would make it.
    if (await scope.caches.has(SHARE_CACHE)) await work(await context.cache());
    return true;
  }

  function answer(request: WorkerRequest): Promise<unknown> {
    switch (request.type) {
      case "signed_in":
        // Makes the cache: the first page on a phone can ask before the activation has made it, and asks once.
        return context.cache().then((cache) => signedIn(cache, request.account, Date.now())).then(() => true);
      case "empty":
        return emptying.empty(request.account, request.why).then(() => true);
      case "forget":
        return withCache(forgetAccount);
      case "dismiss":
        return withCache((cache) => dismissRecord(cache, request.id));
      case "facts":
        return decide(context, request);
      case "keep":
        return keep(context, request.id);
      case "send":
        return Promise.resolve(true);
    }
  }

  /** Whether a message comes from a page of this app, and not from another site or another worker. */
  function fromOwnPage(source: MessageSource | null): source is MessageSource {
    return source?.type === "window" && source.url.startsWith(`${scope.location.origin}/`);
  }

  /** Whether it comes from the page at this share's own address, and not from one in a frame. */
  function fromPageOf(id: string, source: MessageSource): boolean {
    return source.frameType === "top-level" && source.url === `${scope.location.origin}/share?id=${id}`;
  }

  return async (event) => {
    const request = readRequest(event.data);
    if (request === null || !fromOwnPage(event.source)) return;
    if ((request.type === "facts" || request.type === "keep") && !fromPageOf(request.id, event.source)) return;
    // Only once it is done: without an answer the page does the work itself.
    const reply = await inTurn(() => answer(request));
    event.ports[0]?.postMessage(reply);
    if (request.type === "send") await sender.sendForPage();
  };
}

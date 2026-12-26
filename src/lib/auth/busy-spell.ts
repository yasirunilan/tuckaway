// Tuckaway's busy spells as this tab sees them (USE-226), for the thumbnails'
// one more try: docs/DESIGN.md "Tuckaway is busy in the other places",
// sections 4 and 8.5, and the architect's conditions for the one wrapper.
//
// A failed picture says nothing about why it failed, so every thumbnail that
// fails is marked, and tries once more at the first answer that isn't busy to
// a request sent after it failed. The answers are the ones the page already
// gets, so no thumbnail asks anything of its own: a session check while busy
// would use up the allowance the proxy is waiting for. Only this app's own
// answers count, since no other address sends the header, so another says
// nothing about the session. One is busy when it carries X-Tuckaway-Busy: 1,
// whatever its status, and any other means the spell is over. A request that
// gets no answer, as when offline, changes nothing. Only that header is read,
// never a body.
//
// Requests are numbered as they are sent, so "sent after it failed" stays
// exact when answers come back out of order.

const BUSY_HEADER = "x-tuckaway-busy";

let sent = 0;
// The highest numbered request answered without the header.
let clearSeq = 0;
// The highest numbered request answered busy.
let busySeq = 0;
// The busy request of the last spell seen to end. Kept, so a picture drawn
// again isn't taken away when the next spell starts.
let endedSeq = 0;
const listeners = new Set<() => void>();

/** Numbers a request as it is sent. */
export function requestSent(): number {
  sent += 1;
  return sent;
}

/** The number of requests sent so far: a picture that fails now waits for the answers to later ones. */
export function lastSent(): number {
  return sent;
}

/** Takes in the answer to request `seq`. */
export function observe(seq: number, response: Pick<Response, "type" | "headers">): void {
  if (response.type !== "basic") return;
  const was = [clearSeq, endedSeq];
  if (response.headers.get(BUSY_HEADER) === "1") busySeq = Math.max(busySeq, seq);
  else clearSeq = Math.max(clearSeq, seq);
  if (clearSeq > busySeq) endedSeq = busySeq;
  if (clearSeq === was[0] && endedSeq === was[1]) return;
  for (const listener of listeners) listener();
}

/** The highest numbered request answered without the header: a picture that first failed before it may try once more. */
export function clearSeqNow(): number {
  return clearSeq;
}

/**
 * The busy request of the last spell seen to end, that is, answered busy and
 * followed by an answer that isn't busy to a request sent after it: a
 * picture whose one more try failed before it may try again.
 */
export function endedSeqNow(): number {
  return endedSeq;
}

export function subscribeSpell(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const WATCHED = Symbol.for("tuckaway.busy-spell.watched");
type Watched = typeof fetch & { [WATCHED]?: true };

/**
 * Sees every answer the page gets through `fetch`: the app's own helpers, the
 * router's requests and server actions alike, which look `fetch` up when they
 * call it. Each answer is handed back as the same object, unread, and a
 * failed request's error passes through as it was. Wraps once, however often
 * it is called, and only in the browser: on the server it would wrap the
 * server's own `fetch`.
 */
export function watchAnswers(target: { fetch: typeof fetch }): void {
  const original: Watched = target.fetch;
  if (original[WATCHED]) return;
  const watched: Watched = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const seq = requestSent();
      const response = await original.call(target, input, init);
      try {
        observe(seq, response);
      } catch {
        // A listener can never break a request.
      }
      return response;
    },
    { [WATCHED]: true as const },
  );
  target.fetch = watched;
}

/** A tab with no requests yet, for tests. */
export function resetSpell(): void {
  sent = 0;
  clearSeq = 0;
  busySeq = 0;
  endedSeq = 0;
}

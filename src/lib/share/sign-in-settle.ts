// The sign-in page clears this device after a sign-out (src/app/session-signal.tsx).
// While it does, "Continue with Google" waits, so a quick press can't take the
// page away first (USE-389). It takes about 2 seconds at most, the longest a
// page waits for the share worker (./ask-worker.ts). What the page says of the
// shares this phone keeps waits for it too (./sign-in-news.ts, USE-403): one
// that is about to be removed would read as kept. In the browser only.

let clearing: Promise<void> | null = null;

let hasLooked: () => void;
const looked = new Promise<void>((resolve) => {
  hasLooked = resolve;
});

/** Starts the clearing, which must not throw. */
export function clearThisDevice(work: () => Promise<void>): void {
  const mine = work().finally(() => {
    if (clearing === mine) clearing = null;
  });
  clearing = mine;
  hasLooked();
}

/** The page has looked, and found no sign-out to clear this device for. */
export function nothingToClear(): void {
  hasLooked();
}

/** The clearing under way, to wait for, or null when there is none. */
export function clearingNow(): Promise<void> | null {
  return clearing;
}

/** Resolves once the page has looked for a sign-out, and has cleared this device if there was one. Never before it has looked. */
export async function whenCleared(): Promise<void> {
  await looked;
  await clearing;
}

// The sign-in page clears this device after a sign-out (src/app/session-signal.tsx).
// While it does, "Continue with Google" waits, so a quick press can't take the
// page away first (USE-389). It takes about 2 seconds at most, the longest a
// page waits for the share worker (./ask-worker.ts). In the browser only.

let clearing: Promise<void> | null = null;

/** Starts the clearing, which must not throw. */
export function clearThisDevice(work: () => Promise<void>): void {
  const mine = work().finally(() => {
    if (clearing === mine) clearing = null;
  });
  clearing = mine;
}

/** The clearing under way, to wait for, or null when there is none. */
export function clearingNow(): Promise<void> | null {
  return clearing;
}

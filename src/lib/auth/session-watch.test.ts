import { describe, expect, it, vi } from "vitest";

import { checkWhileVisible, sessionVerifier, VISIBLE_CHECK_MS } from "./session-watch";

type Answer = "same" | "changed" | "unknown";

/** A check whose answers the test hands out one at a time. */
function heldCheck() {
  const waiting: ((answer: Answer) => void)[] = [];
  const check = vi.fn(() => new Promise<Answer>((resolve) => waiting.push(resolve)));
  const answer = async (value: Answer) => {
    waiting.shift()!(value);
    // Let the verifier act on the answer.
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { check, answer };
}

describe("sessionVerifier", () => {
  it("calls onChanged when the server says the session changed", async () => {
    const onChanged = vi.fn();
    await sessionVerifier(async () => "changed", onChanged).verify();
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it("does nothing on a session that is the same, or an answer that is not usable", async () => {
    const onChanged = vi.fn();
    await sessionVerifier(async () => "same", onChanged).verify();
    await sessionVerifier(async () => "unknown", onChanged).verify();
    expect(onChanged).not.toHaveBeenCalled();
  });

  // USE-32 (found in QA on USE-34): the signal for a sign-out arrived while a
  // check started earlier was still waiting, and was dropped. That check's
  // answer came from before the sign-out, so the tab stayed on the old page.
  it("checks once more when asked while a check is still waiting for its answer", async () => {
    const { check, answer } = heldCheck();
    const onChanged = vi.fn();
    const verifier = sessionVerifier(check, onChanged);

    const first = verifier.verify();
    void verifier.verify();
    expect(check).toHaveBeenCalledTimes(1);

    await answer("same");
    expect(check).toHaveBeenCalledTimes(2);
    await answer("changed");
    await first;
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it("makes one more check, not one per request, for several requests in that time", async () => {
    const { check, answer } = heldCheck();
    const verifier = sessionVerifier(check, vi.fn());

    const first = verifier.verify();
    for (let i = 0; i < 5; i += 1) void verifier.verify();
    await answer("same");
    await answer("same");
    await first;
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("never runs two checks at once", async () => {
    const { check, answer } = heldCheck();
    const verifier = sessionVerifier(check, vi.fn());
    const first = verifier.verify();
    void verifier.verify();
    void verifier.verify();
    expect(check).toHaveBeenCalledTimes(1);
    await answer("same");
    await answer("same");
    await first;
  });

  it("calls onChanged once and checks no more after it", async () => {
    const check = vi.fn(async (): Promise<Answer> => "changed");
    const onChanged = vi.fn();
    const verifier = sessionVerifier(check, onChanged);
    await verifier.verify();
    await verifier.verify();
    expect(onChanged).toHaveBeenCalledOnce();
    expect(check).toHaveBeenCalledOnce();
  });

  it("does nothing once stopped, also with an answer already on its way", async () => {
    const { check, answer } = heldCheck();
    const onChanged = vi.fn();
    const verifier = sessionVerifier(check, onChanged);
    const first = verifier.verify();
    void verifier.verify();
    verifier.stop();
    await answer("changed");
    await first;
    await verifier.verify();
    expect(onChanged).not.toHaveBeenCalled();
    expect(check).toHaveBeenCalledOnce();
  });

  it("can check again after a check is done", async () => {
    const check = vi.fn(async (): Promise<Answer> => "same");
    const verifier = sessionVerifier(check, vi.fn());
    await verifier.verify();
    await verifier.verify();
    expect(check).toHaveBeenCalledTimes(2);
  });
});

describe("checkWhileVisible", () => {
  function timers() {
    const set: { run: () => void; ms: number }[] = [];
    const cleared: unknown[] = [];
    return {
      set,
      cleared,
      timers: {
        setInterval: (run: () => void, ms: number) => {
          set.push({ run, ms });
          return set.length;
        },
        clearInterval: (timer: unknown) => void cleared.push(timer),
      },
    };
  }

  it("asks every five minutes while the tab is on the screen, and not while it is hidden", () => {
    const clock = timers();
    let visible = true;
    const verify = vi.fn();
    checkWhileVisible(verify, () => visible, clock.timers);
    expect(clock.set).toHaveLength(1);
    expect(clock.set[0].ms).toBe(VISIBLE_CHECK_MS);
    expect(VISIBLE_CHECK_MS).toBe(300_000);
    clock.set[0].run();
    expect(verify).toHaveBeenCalledTimes(1);
    visible = false;
    clock.set[0].run();
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it("stops its timer when asked", () => {
    const clock = timers();
    const stop = checkWhileVisible(() => {}, () => true, clock.timers);
    stop();
    expect(clock.cleared).toEqual([1]);
  });
});

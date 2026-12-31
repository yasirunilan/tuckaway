import { describe, expect, it, vi } from "vitest";

import { checkSession, checkWhileVisible, isWatched, seenSoFar, sessionVerifier, VISIBLE_CHECK_MS, type SessionAnswer as Answer } from "./session-watch";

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

describe("checkSession", () => {
  const OWNER = "11111111-1111-4111-8111-111111111111";
  const answered = (status: number, headers: Record<string, string> = {}) => checkSession(async () => new Response(null, { status, headers }), OWNER);

  // USE-389: only the proxy's header tells a session that was ended from one that ran out.
  it("tells a session ended from elsewhere, or an account stopped, from one that ran out", async () => {
    expect(await answered(401, { "x-tuckaway-session-ended": "1" })).toBe("ended");
    expect(await answered(401, { "x-tuckaway-session-ended": "stopped" })).toBe("stopped");
    expect(await answered(401)).toBe("changed");
    expect(await answered(409)).toBe("changed");
    expect(await answered(204)).toBe("same");
  });

  it("knows nothing from any other answer, whatever its headers, or from none", async () => {
    for (const status of [200, 307, 403, 404, 429, 500, 503]) expect(await answered(status, { "x-tuckaway-session-ended": "1" }), String(status)).toBe("unknown");
    expect(await checkSession(async () => Promise.reject(new TypeError("Failed to fetch")), OWNER)).toBe("unknown");
  });
});

describe("sessionVerifier", () => {
  it("calls onChanged when the server says the session changed", async () => {
    const onChanged = vi.fn();
    await sessionVerifier(async () => "changed", onChanged).verify();
    expect(onChanged).toHaveBeenCalledExactlyOnceWith("changed");
    const onEnded = vi.fn();
    await sessionVerifier(async () => "ended", onEnded).verify();
    expect(onEnded).toHaveBeenCalledExactlyOnceWith("ended");
    const onStopped = vi.fn();
    await sessionVerifier(async () => "stopped", onStopped).verify();
    expect(onStopped).toHaveBeenCalledExactlyOnceWith("stopped");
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

describe("sessionVerifier's onSettled", () => {
  it("is called when the session is the same, and when there is no usable answer", async () => {
    for (const answer of ["same", "unknown"] as const) {
      const onSettled = vi.fn();
      await sessionVerifier(async () => answer, vi.fn(), onSettled).verify();
      expect(onSettled).toHaveBeenCalledExactlyOnceWith(answer);
    }
  });

  it("is not called when the session changed or ended", async () => {
    for (const answer of ["changed", "ended"] as const) {
      const onSettled = vi.fn();
      const verifier = sessionVerifier(async () => answer, vi.fn(), onSettled);
      await verifier.verify();
      await verifier.verify();
      expect(onSettled, answer).not.toHaveBeenCalled();
    }
  });

  it("waits for the last answer when there was more than one request", async () => {
    const { check, answer } = heldCheck();
    const onSettled = vi.fn();
    const verifier = sessionVerifier(check, vi.fn(), onSettled);
    const first = verifier.verify();
    void verifier.verify();
    await answer("unknown");
    expect(onSettled).not.toHaveBeenCalled();
    await answer("same");
    await first;
    expect(onSettled).toHaveBeenCalledExactlyOnceWith("same");
  });

  it("is not called once stopped, with an answer already on its way", async () => {
    const { check, answer } = heldCheck();
    const onSettled = vi.fn();
    const verifier = sessionVerifier(check, vi.fn(), onSettled);
    const first = verifier.verify();
    verifier.stop();
    await answer("same");
    await first;
    expect(onSettled).not.toHaveBeenCalled();
  });
});

describe("sessionVerifier's outdate", () => {
  it("has the answer on its way asked for once more", async () => {
    const { check, answer } = heldCheck();
    const onChanged = vi.fn();
    const onSettled = vi.fn();
    const verifier = sessionVerifier(check, onChanged, onSettled);
    const first = verifier.verify();
    verifier.outdate();
    expect(check).toHaveBeenCalledOnce();
    await answer("same");
    expect(check).toHaveBeenCalledTimes(2);
    expect(onSettled).not.toHaveBeenCalled();
    await answer("changed");
    await first;
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it("asks nothing when no answer is on its way, then or later", async () => {
    const check = vi.fn(async (): Promise<Answer> => "same");
    const verifier = sessionVerifier(check, vi.fn());
    verifier.outdate();
    expect(check).not.toHaveBeenCalled();
    await verifier.verify();
    expect(check).toHaveBeenCalledOnce();
  });
});

describe("isWatched", () => {
  it("leaves export, import and share to their own rules, and no other page", () => {
    for (const path of ["/export", "/import", "/share"]) expect(isWatched(path), path).toBe(false);
    for (const path of ["/", "/settings", "/delete-account", "/guide", "/items/0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a", "/items/share"]) expect(isWatched(path), path).toBe(true);
  });
});

describe("seenSoFar", () => {
  const record = (...names: string[]) => names.map((name) => ({ name }));

  it("takes the browser's record of the page since it began to load, and how it is now", () => {
    expect(seenSoFar("visible", record("visible"))).toEqual({ shown: true, behind: false });
    expect(seenSoFar("hidden", record("hidden"))).toEqual({ shown: false, behind: true });
    expect(seenSoFar("visible", record("hidden", "visible"))).toEqual({ shown: true, behind: true });
    expect(seenSoFar("hidden", record("hidden", "visible", "hidden"))).toEqual({ shown: true, behind: true });
    // The record can be a moment behind the page.
    expect(seenSoFar("visible", record("hidden"))).toEqual({ shown: true, behind: true });
  });

  it("goes by how it is now where the browser keeps no record", () => {
    expect(seenSoFar("visible", [])).toEqual({ shown: true, behind: false });
    expect(seenSoFar("hidden", [])).toEqual({ shown: false, behind: true });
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

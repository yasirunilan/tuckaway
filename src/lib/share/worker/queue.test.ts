import { describe, expect, it } from "vitest";

import { createQueue } from "./queue";

describe("the worker's queue", () => {
  it("runs one task at a time, in the order given, whatever each takes", async () => {
    const inTurn = createQueue();
    const steps: string[] = [];
    let finish: () => void = () => {};
    const slow = inTurn(async () => {
      steps.push("first starts");
      await new Promise<void>((resolve) => (finish = resolve));
      steps.push("first ends");
      return 1;
    });
    const quick = inTurn(async () => {
      steps.push("second");
      return 2;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(steps).toEqual(["first starts"]);
    finish();
    expect(await Promise.all([slow, quick])).toEqual([1, 2]);
    expect(steps).toEqual(["first starts", "first ends", "second"]);
  });

  it("goes on after one that fails, which tells only whoever asked for it", async () => {
    const inTurn = createQueue();
    const failed = inTurn(async () => {
      throw new Error("made up");
    });
    const next = inTurn(async () => "done");
    await expect(failed).rejects.toThrow("made up");
    expect(await next).toBe("done");
  });
});

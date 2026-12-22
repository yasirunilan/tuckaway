import { describe, expect, it } from "vitest";
import { z } from "zod";

// The browser's zod never asks whether `eval` works (USE-167): once the file
// Next.js runs first in the browser has run, building and parsing an object
// schema makes no function from a string. A zod update that renames or drops
// `jitless` fails here, in `pnpm check`. The control turns it off again and
// sees zod make one, so a probe that records nothing cannot pass.

const RealFunction = globalThis.Function;

/** Replaces the global Function with one that records each call, as `new Function(…)` or as `Function(…)`. */
function recordFunctions(): string[] {
  const made: string[] = [];
  globalThis.Function = new Proxy(RealFunction, {
    construct(target, args) {
      made.push("new Function");
      return Reflect.construct(target, args);
    },
    apply(target, self, args) {
      made.push("Function()");
      return Reflect.apply(target, self, args);
    },
  });
  return made;
}

describe("the client instrumentation file", () => {
  it("sets zod's jitless, so building and parsing an object schema makes no function from a string", async () => {
    const before = z.config().jitless;
    try {
      await import("./instrumentation-client");
      expect(z.config().jitless).toBe(true);

      const made = recordFunctions();
      const schema = z.object({ title: z.string(), tags: z.array(z.string()).optional() });
      expect(schema.parse({ title: "a", tags: ["b"] })).toEqual({ title: "a", tags: ["b"] });
      expect(schema.parse({ title: "c" })).toEqual({ title: "c" });
      expect(made).toEqual([]);

      // The control: with jitless off, a new object schema is compiled from a string.
      z.config({ jitless: false });
      const compiled = z.object({ title: z.string() });
      expect(compiled.parse({ title: "d" })).toEqual({ title: "d" });
      expect(compiled.parse({ title: "e" })).toEqual({ title: "e" });
      expect(made.length).toBeGreaterThan(0);
    } finally {
      globalThis.Function = RealFunction;
      z.config({ jitless: before });
    }
  });
});

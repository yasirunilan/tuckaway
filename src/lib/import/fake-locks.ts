import type { Locks } from "./sending";

// A browser's Web Locks for tests: the calls `./sending.ts` makes. Each tab
// has a `navigator.locks` of its own, and all of a browser's tabs share the
// locks. As in a browser, an answer and a lock's return come a little later
// than the call, and a tab that is closed lets go of what it had.

const later = async () => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

export type FakeTab = Locks & { close(): void };

export class FakeLocks {
  private readonly held = new Map<string, FakeTab>();

  tab(): FakeTab {
    const held = this.held;
    const request = async (name: string, options: LockOptions, given: LockGrantedCallback<unknown>) => {
      await later();
      if (!options.ifAvailable) throw new Error("no request may wait");
      if (held.has(name)) return given(null);
      held.set(name, tab);
      try {
        return await given({ name, mode: "exclusive" });
      } finally {
        await later();
        if (held.get(name) === tab) held.delete(name);
      }
    };
    const tab: FakeTab = {
      request: request as Locks["request"],
      query: async () => {
        await later();
        return { held: [...held.keys()].map((name) => ({ name, mode: "exclusive", clientId: "a tab" })), pending: [] };
      },
      close: () => {
        for (const [name, by] of held) if (by === tab) held.delete(name);
      },
    };
    return tab;
  }

  /** The names of the locks held now, by any tab. */
  names(): string[] {
    return [...this.held.keys()];
  }
}

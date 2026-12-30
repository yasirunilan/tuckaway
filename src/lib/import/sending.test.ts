import { describe, expect, it, vi } from "vitest";

import { FakeLocks } from "./fake-locks";
import { sendingOf, type Locks } from "./sending";

// Which tab sends an account's import (USE-155), with a made-up browser. That
// a real one lets go of a closed tab's lock is tested in the built app
// (tests/built/import-elsewhere.test.ts).

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

/** A browser with two tabs of the same account. */
function twoTabs() {
  const browser = new FakeLocks();
  const [one, two] = [browser.tab(), browser.tab()];
  return { browser, one, two, here: sendingOf(ALICE, one), there: sendingOf(ALICE, two) };
}

/** A promise the test ends. */
function open() {
  let end = () => {};
  const promise = new Promise<void>((resolve) => (end = resolve));
  return { promise, end };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("sending an import from one tab at a time (USE-155)", () => {
  it("lets one of two tabs that ask at the same moment send, and shows it to the other alone", async () => {
    const { here, there } = twoTabs();
    expect(await Promise.all([here.take(), there.take()])).toEqual([true, false]);
    expect([here.holds(), there.holds()]).toEqual([true, false]);
    expect(await here.elsewhere()).toBe(false);
    expect(await there.elsewhere()).toBe(true);
  });

  it("lets another tab send once this one sends no more, and this one again after that", async () => {
    const { here, there } = twoTabs();
    await here.take();
    here.release();
    expect(here.holds()).toBe(false);
    await settled();
    expect(await there.elsewhere()).toBe(false);
    expect(await there.take()).toBe(true);
    expect(await here.take()).toBe(false);
    there.release();
    await settled();
    expect(await here.take()).toBe(true);
  });

  it("is never refused, or shown as another tab, because of its own lock on its way back", async () => {
    const { here } = twoTabs();
    await here.take();
    here.release();
    expect(await here.elsewhere()).toBe(false);
    expect(await here.take()).toBe(true);
    here.release();
    expect(await here.take()).toBe(true);
  });

  it("isn't shown as another tab when it takes the lock while it still asks the browser", async () => {
    const tab = new FakeLocks().tab();
    const answer = open();
    const slow: Locks = { request: tab.request, query: () => answer.promise.then(() => tab.query()) };
    const here = sendingOf(ALICE, slow);
    const elsewhere = here.elsewhere();
    await settled();
    expect(await here.take()).toBe(true);
    answer.end();
    expect(await elsewhere).toBe(false);
  });

  it("lets go when its tab is closed", async () => {
    const { one, here, there } = twoTabs();
    await here.take();
    one.close();
    expect(await there.elsewhere()).toBe(false);
    expect(await there.take()).toBe(true);
  });

  it("neither holds up nor shows another account's import", async () => {
    const { two, here } = twoTabs();
    await sendingOf(BOB, two).take();
    expect(await here.elsewhere()).toBe(false);
    expect(await here.take()).toBe(true);
  });

  it("lets go only after the last write, and keeps a lock taken again meanwhile", async () => {
    const { here, there } = twoTabs();
    await here.take();
    const write = open();
    here.release(write.promise);
    await settled();
    expect(await there.elsewhere()).toBe(true);
    write.end();
    await settled();
    expect(await there.elsewhere()).toBe(false);

    await here.take();
    const second = open();
    here.release(second.promise);
    expect(await here.take()).toBe(true);
    second.end();
    await settled();
    expect(here.holds()).toBe(true);
    expect(await there.elsewhere()).toBe(true);
  });

  it("drops a record only with the lock, and lets go of it after", async () => {
    const { here, there } = twoTabs();
    const drop = open();
    const act = vi.fn(() => drop.promise);
    const dropped = here.only(act);
    await settled();
    expect(act).toHaveBeenCalledTimes(1);
    expect(here.holds()).toBe(false);
    expect(await there.take()).toBe(false);
    drop.end();
    expect(await dropped).toBe(true);
    await settled();
    expect(await there.take()).toBe(true);

    const refused = vi.fn(async () => {});
    expect(await here.only(refused)).toBe(false);
    expect(refused).not.toHaveBeenCalled();
  });

  it("keeps the lock through a drop while it sends, and until the drop has ended when it sends no more", async () => {
    const { here, there } = twoTabs();
    await here.take();
    await here.only(async () => {});
    expect(here.holds()).toBe(true);

    const drop = open();
    const dropped = here.only(() => drop.promise);
    here.release();
    await settled();
    expect(await there.elsewhere()).toBe(true);
    drop.end();
    await dropped;
    await settled();
    expect(await there.elsewhere()).toBe(false);
  });

  it("is one for a tab and an account, whoever asks", () => {
    const { one, here, there } = twoTabs();
    expect(sendingOf(ALICE, one)).toBe(here);
    expect(there).not.toBe(here);
  });

  it.each<[string, Locks | null]>([
    ["without Web Locks", null],
    ["when the browser refuses them", { request: async () => Promise.reject(new DOMException("no", "SecurityError")), query: async () => Promise.reject(new DOMException("no", "SecurityError")) }],
  ])("%s, sends and drops as if there were no other tab", async (_what, locks) => {
    const sending = sendingOf(ALICE, locks);
    expect(await sending.elsewhere()).toBe(false);
    expect(await sending.take()).toBe(true);
    expect(sending.holds()).toBe(true);
    const act = vi.fn(async () => {});
    expect(await sending.only(act)).toBe(true);
    expect(act).toHaveBeenCalledTimes(1);
    sending.release();
    expect(await sending.take()).toBe(true);
  });
});

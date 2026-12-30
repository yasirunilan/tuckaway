/**
 * Runs tasks one at a time, in the order they were given. One that fails
 * doesn't stop those after it.
 *
 * Every request of a page and every marker the share worker finds takes its
 * turn on one of these (./emptying.ts), so what a page asked first is done
 * first, and none meets another's half-done work.
 */
export type Queue = <T>(task: () => Promise<T>) => Promise<T>;

export function createQueue(): Queue {
  let last: Promise<unknown> = Promise.resolve();
  return (task) => {
    const result = last.then(task);
    last = result.catch(() => undefined);
    return result;
  };
}

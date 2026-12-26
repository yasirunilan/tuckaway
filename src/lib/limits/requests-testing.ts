import type { CountedKind, ImageFileVerdict, ImageUnits, RequestVerdict, SmallImageFileVerdict, TakeImageFile, TakeImageRequest, TakeRequest, TakeSmallImageFile } from "./requests";

// Stand-ins for the request count (USE-116) in the endpoints' unit tests.

/** Lets every request in, as an account far from its limits. */
export const allowEveryRequest: TakeRequest = async () => ({ outcome: "allowed" });

/**
 * A count that answers with `verdict` and records each kind it was asked
 * for, in order. `events`, when given, gets "take_request" pushed, so a test
 * can see what the endpoint did before and after it.
 */
export function recordRequests(verdict: RequestVerdict = { outcome: "allowed" }, events?: string[]): { take: TakeRequest; kinds: CountedKind[] } {
  const kinds: CountedKind[] = [];
  return {
    kinds,
    take: async (_supabase, kind) => {
      kinds.push(kind);
      events?.push("take_request");
      return verdict;
    },
  };
}

/** Lets every image request in, as an account far from its image limit (USE-130). */
export const allowEveryImageRequest: TakeImageRequest = async () => ({ outcome: "allowed" });

/**
 * An image count that answers each call with the next of `verdicts` (the
 * last again once they run out) and records the units it was asked for.
 * `events`, when given, gets "take_image_units" pushed.
 */
export function recordImageRequests(verdicts: RequestVerdict[] = [{ outcome: "allowed" }], events?: string[]): { take: TakeImageRequest; units: ImageUnits[] } {
  const units: ImageUnits[] = [];
  return {
    units,
    take: async (_supabase, count) => {
      units.push(count);
      events?.push("take_image_units");
      return verdicts[Math.min(units.length, verdicts.length) - 1] ?? { outcome: "allowed" };
    },
  };
}

/**
 * A file count (USE-183) that answers each call with the next of `verdicts`
 * (the last again once they run out) and records what it was asked for.
 * `events`, when given, gets "take_image_file" pushed.
 */
export function recordImageFiles(
  verdicts: ImageFileVerdict[] = [{ outcome: "allowed", bytes: 1 }],
  events?: string[],
): { take: TakeImageFile; asked: { itemId: string; ifNoneMatch: string | null }[] } {
  const asked: { itemId: string; ifNoneMatch: string | null }[] = [];
  return {
    asked,
    take: async (_supabase, itemId, ifNoneMatch) => {
      asked.push({ itemId, ifNoneMatch });
      events?.push("take_image_file");
      return verdicts[Math.min(asked.length, verdicts.length) - 1] ?? { outcome: "allowed", bytes: 1 };
    },
  };
}

/**
 * A small copy's count (USE-115) that answers each call with the next of
 * `verdicts`, as `recordImageFiles` does. `events`, when given, gets
 * "take_small_image_file" pushed.
 */
export function recordSmallImageFiles(
  verdicts: SmallImageFileVerdict[] = [{ outcome: "allowed", bytes: 30 }],
  events?: string[],
): { take: TakeSmallImageFile; asked: { itemId: string; ifNoneMatch: string | null }[] } {
  const asked: { itemId: string; ifNoneMatch: string | null }[] = [];
  return {
    asked,
    take: async (_supabase, itemId, ifNoneMatch) => {
      asked.push({ itemId, ifNoneMatch });
      events?.push("take_small_image_file");
      return verdicts[Math.min(asked.length, verdicts.length) - 1] ?? { outcome: "allowed", bytes: 30 };
    },
  };
}

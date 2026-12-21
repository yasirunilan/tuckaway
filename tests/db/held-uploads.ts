import { expect } from "vitest";

import type { CaptureContext } from "@/lib/capture/context";
import type { CaptureDeps } from "@/lib/capture/handlers";

import { admin, PNG } from "./helpers";
import { openStoredImage } from "./sealed-files";

// USE-131: uploads of one new id sent at the same moment. The upload route
// first looks for the file, then has storage store it as a new file only
// (`upsert` off). Uploads sent together can all get past that look, and then
// storage alone decides: it stores one, and the route must answer every
// other 409 `upload_exists`, never a 500, and never with its bytes in place
// of the first. Sent together, uploads can still reach the look one at a
// time on a busy machine, after the first is stored, and then the look turns
// the rest away and storage decides nothing. So each upload is held just
// after its look until every one has looked: none is stored before all have
// looked, and nothing here waits on a clock.

type Handler = (request: Request, deps: CaptureDeps) => Promise<Response>;
type StorageAnswer = Awaited<ReturnType<CaptureContext["storeFile"]>>;

/** `deps` with each upload held after its look for the file until `count` uploads have looked. Send each through `handle`. */
export function holdUploads(deps: CaptureDeps, count: number) {
  let looked = 0;
  let letGo!: () => void;
  const together = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  const arrive = () => {
    looked += 1;
    if (looked === count) letGo();
  };
  const arrived = new WeakSet<Request>();
  const answers: StorageAnswer[] = [];
  let endedEarly = 0;

  const held: CaptureDeps = {
    ...deps,
    async authenticate(request) {
      const ctx = await deps.authenticate(request);
      if (!ctx) return ctx;
      return {
        ...ctx,
        async fileInfo(path) {
          const found = await ctx.fileInfo(path);
          if (!arrived.has(request)) {
            arrived.add(request);
            arrive();
            await together;
          }
          return found;
        },
        async storeFile(path, sealed) {
          const answer = await ctx.storeFile(path, sealed);
          answers.push(answer);
          return answer;
        },
      };
    },
  };

  return {
    /** One upload through `handler`, with the held deps. One that ends before its look counts as having looked, so it never holds the others. */
    async handle(request: Request, handler: Handler): Promise<Response> {
      try {
        return await handler(request, held);
      } finally {
        if (!arrived.has(request)) {
          arrived.add(request);
          endedEarly += 1;
          arrive();
        }
      }
    },
    /** Every upload got past the route's look, so storage was asked for each one, and it stored one. */
    expectStorageDecided() {
      expect(endedEarly).toBe(0);
      expect([...answers].sort()).toEqual([...Array<StorageAnswer>(count - 1).fill("exists"), "stored"]);
    },
  };
}

/** `count` PNG images that differ, so the stored file shows whose bytes it holds. */
export const differentImages = (count: number): Buffer[] => Array.from({ length: count }, (_unused, n) => Buffer.concat([PNG, Buffer.from(`copy ${n}`)]));

/**
 * Exactly one of `replies` stored its image at `id` and was told so with 201;
 * every other was told 409 `upload_exists`. The owner's folder holds one file
 * for the id, and it opens to that one upload's bytes: none was overwritten.
 */
export async function expectOneStored(userId: string, id: string, images: readonly Buffer[], replies: readonly Response[]): Promise<void> {
  const answers = await Promise.all(replies.map(async (response) => ({ status: response.status, body: (await response.json()) as Record<string, unknown> })));
  const stored = answers.flatMap((answer, n) => (answer.status === 201 ? [n] : []));
  expect(stored, JSON.stringify(answers)).toHaveLength(1);
  const [winner] = stored;
  expect(answers[winner].body).toEqual({ id, status: "uploaded" });
  for (const [n, answer] of answers.entries()) {
    if (n !== winner) expect([answer.status, answer.body.error]).toEqual([409, "upload_exists"]);
  }
  const { data, error } = await admin.storage.from("items").list(userId, { limit: 100, search: id });
  if (error) throw new Error(`files: ${error.message}`);
  expect(data.map((file) => file.name)).toEqual([`${id}.png`]);
  const kept = await admin.storage.from("items").download(`${userId}/${id}.png`);
  if (!kept.data) throw new Error("the stored file could not be read");
  expect((await openStoredImage(userId, id, Buffer.from(await kept.data.arrayBuffer()))).equals(images[winner])).toBe(true);
}

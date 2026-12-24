import { expect } from "vitest";

import type { CaptureContext } from "@/lib/capture/context";
import type { CaptureDeps } from "@/lib/capture/handlers";
import { IMAGE_TYPES, type ImageType } from "@/lib/capture/schema";
import { JPEG_SAMPLE, WEBP_LOSSLESS_SAMPLE } from "@/lib/worker/enrichers/image-samples";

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
//
// Since USE-217 the look is one call for each of the id's three names, sent
// together. An upload counts as having looked once all three have answered,
// and none of them returns before then, so no name is looked at after
// another upload has been let go to store its file.

type Handler = (request: Request, deps: CaptureDeps) => Promise<Response>;
type StorageAnswer = Awaited<ReturnType<CaptureContext["storeFile"]>>;

/** The calls one look makes: one for each name an id's file can have. */
const LOOK_CALLS = Object.keys(IMAGE_TYPES).length;

/**
 * `fileInfo` whose first look returns only once each of its calls has
 * answered and `then` has run. A call that fails counts as answered, so the
 * others never wait for it.
 */
function holdFirstLook(fileInfo: CaptureContext["fileInfo"], then: () => Promise<void>): CaptureContext["fileInfo"] {
  let calls = 0;
  let answered = 0;
  let lookDone!: () => void;
  const whole = new Promise<void>((resolve) => {
    lookDone = resolve;
  });
  return async (path) => {
    const inFirstLook = calls++ < LOOK_CALLS;
    try {
      return await fileInfo(path);
    } finally {
      if (inFirstLook) {
        answered += 1;
        if (answered === LOOK_CALLS) {
          await then();
          lookDone();
        } else {
          await whole;
        }
      }
    }
  };
}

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
        fileInfo: holdFirstLook(
          (path) => ctx.fileInfo(path),
          async () => {
            // Counted once, even if `handle` already counted it as ended.
            if (arrived.has(request)) return;
            arrived.add(request);
            arrive();
            await together;
          },
        ),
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

/**
 * Two uploads of one id in a fixed order, as a retry sent while the first
 * try is still being stored (USE-131, QA's finding): the second gets past
 * the route's look for the file before the first is stored, and with
 * `gap: "space"` past its read of the account's space too. It goes on only
 * once the first has been stored. Send both at once, the first through
 * `first` and the second through `second`.
 */
export function repeatWhileStoring(deps: CaptureDeps, gap: "look" | "space") {
  let reachedGap!: () => void;
  const secondAtGap = new Promise<void>((resolve) => {
    reachedGap = resolve;
  });
  let storedFirst!: () => void;
  const firstStored = new Promise<void>((resolve) => {
    storedFirst = resolve;
  });
  let waited = false;
  let firstAnswer: StorageAnswer | undefined;

  const firstDeps: CaptureDeps = {
    ...deps,
    async authenticate(request) {
      const ctx = await deps.authenticate(request);
      if (!ctx) return ctx;
      return {
        ...ctx,
        // Stored only once the second has got that far.
        async storeFile(path, sealed) {
          await secondAtGap;
          try {
            firstAnswer = await ctx.storeFile(path, sealed);
            return firstAnswer;
          } finally {
            storedFirst();
          }
        },
      };
    },
  };
  const secondDeps: CaptureDeps = {
    ...deps,
    async authenticate(request) {
      const ctx = await deps.authenticate(request);
      if (!ctx) return ctx;
      // Once, at the gap: a later look or read goes straight on.
      const wait = async () => {
        if (waited) return;
        waited = true;
        reachedGap();
        await firstStored;
      };
      return {
        ...ctx,
        // At the look: once every name has been looked at (USE-217).
        fileInfo: gap === "look" ? holdFirstLook((path) => ctx.fileInfo(path), wait) : (path) => ctx.fileInfo(path),
        async fileSpace() {
          const space = await ctx.fileSpace();
          if (gap === "space") await wait();
          return space;
        },
      };
    },
  };

  return {
    /** The first upload. One that ends without storing lets the second go on. */
    async first(request: Request, handler: Handler): Promise<Response> {
      try {
        return await handler(request, firstDeps);
      } finally {
        storedFirst();
      }
    },
    /** The second upload. One that ends before the gap lets the first go on. */
    async second(request: Request, handler: Handler): Promise<Response> {
      try {
        return await handler(request, secondDeps);
      } finally {
        reachedGap();
      }
    },
    /** The order was kept: the second waited at the gap, and storage stored the first. */
    expectOrderKept() {
      expect(waited).toBe(true);
      expect(firstAnswer).toBe("stored");
    },
  };
}

/** `count` PNG images that differ, so the stored file shows whose bytes it holds. */
export const differentImages = (count: number): Buffer[] => Array.from({ length: count }, (_unused, n) => Buffer.concat([PNG, Buffer.from(`copy ${n}`)]));

/** An image as an upload sends it: the type it is declared as, and its bytes. */
export type SentImage = { contentType: ImageType; bytes: Buffer };

const SAMPLES: Readonly<Record<ImageType, Uint8Array>> = { "image/jpeg": JPEG_SAMPLE, "image/png": PNG, "image/webp": WEBP_LOSSLESS_SAMPLE };
const IN_TURN: readonly ImageType[] = ["image/jpeg", "image/png", "image/webp"];

/**
 * `count` images that differ, declared as JPEG, PNG and WebP in turn, each
 * beginning as an image of its type does (USE-217). With `size`, each is
 * that many bytes long, so any one of them takes the same space.
 */
export function mixedImages(count: number, size?: number): SentImage[] {
  return Array.from({ length: count }, (_unused, n) => {
    const contentType = IN_TURN[n % IN_TURN.length];
    const bytes = Buffer.concat([SAMPLES[contentType], Buffer.from(`copy ${n}`)]);
    if (size === undefined) return { contentType, bytes };
    if (bytes.length > size) throw new Error(`an image of ${size} bytes cannot hold copy ${n}`);
    return { contentType, bytes: Buffer.concat([bytes, Buffer.alloc(size - bytes.length)]) };
  });
}

/**
 * Exactly one of `replies` stored its image at `id` and was told so with 201;
 * every other was told 409 `upload_exists`. The owner's folder holds one file
 * for the id, under the name of that upload's type, and it opens to that
 * upload's bytes: none was overwritten, and no other type's file was kept
 * (USE-217). A plain image was sent as a PNG.
 */
export async function expectOneStored(userId: string, id: string, images: readonly (Buffer | SentImage)[], replies: readonly Response[]): Promise<void> {
  const sent = images.map((image): SentImage => (Buffer.isBuffer(image) ? { contentType: "image/png", bytes: image } : image));
  const answers = await Promise.all(replies.map(async (response) => ({ status: response.status, body: (await response.json()) as Record<string, unknown> })));
  const stored = answers.flatMap((answer, n) => (answer.status === 201 ? [n] : []));
  expect(stored, JSON.stringify(answers)).toHaveLength(1);
  const [winner] = stored;
  expect(answers[winner].body).toEqual({ id, status: "uploaded" });
  for (const [n, answer] of answers.entries()) {
    if (n !== winner) expect([answer.status, answer.body.error]).toEqual([409, "upload_exists"]);
  }
  const name = `${id}.${IMAGE_TYPES[sent[winner].contentType]}`;
  const { data, error } = await admin.storage.from("items").list(userId, { limit: 100, search: id });
  if (error) throw new Error(`files: ${error.message}`);
  expect(data.map((file) => file.name)).toEqual([name]);
  const kept = await admin.storage.from("items").download(`${userId}/${name}`);
  if (!kept.data) throw new Error("the stored file could not be read");
  expect((await openStoredImage(userId, id, Buffer.from(await kept.data.arrayBuffer()))).equals(sent[winner].bytes)).toBe(true);
}

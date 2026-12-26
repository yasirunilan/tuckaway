import { afterEach, describe, expect, it, vi } from "vitest";

import { drawSmallCopy, shrinkImage, smallCopyOfShown, SMALL_QUALITIES, type Canvas } from "./shrink";

// The browser's canvas, as far as the copies use it: what was drawn at what
// size, what was filled, each encode asked for, and whether the canvas was
// freed. `encodeAs` gives each encode's answer.

type Encode = { type: string; quality: number; width: number; height: number };
type FakeCanvas = { width: number; height: number; draws: { source: unknown; width: number; height: number }[]; fills: string[]; encodes: Encode[] };

function canvases(encodeAs: (encode: Encode) => Blob | null = ({ type }) => bytes(20_000, type)) {
  const made: FakeCanvas[] = [];
  const makeCanvas = (): Canvas => {
    const canvas: FakeCanvas = { width: 300, height: 150, draws: [], fills: [], encodes: [] };
    const context = {
      globalCompositeOperation: "source-over",
      fillStyle: "#000000",
      drawImage(source: unknown, _x: number, _y: number, width: number, height: number) {
        expect([width, height]).toEqual([canvas.width, canvas.height]);
        canvas.draws.push({ source, width, height });
      },
      fillRect(_x: number, _y: number, width: number, height: number) {
        canvas.fills.push(`${context.globalCompositeOperation} ${context.fillStyle} ${width}x${height}`);
      },
    };
    made.push(canvas);
    return Object.assign(canvas, {
      getContext: () => context,
      toBlob(callback: BlobCallback, type?: string, quality?: number) {
        const encode = { type: type ?? "image/png", quality: quality ?? 0.92, width: canvas.width, height: canvas.height };
        canvas.encodes.push(encode);
        queueMicrotask(() => callback(encodeAs(encode)));
      },
    }) as unknown as Canvas;
  };
  return { made, makeCanvas };
}

const bytes = (size: number, type: string) => new Blob([new Uint8Array(size)], { type });
// A browser that can't write WebP (Safari) answers a WebP request with a PNG.
const noWebp = (answer: (encode: Encode) => Blob | null) => (encode: Encode) => (encode.type === "image/webp" ? bytes(90_000, "image/png") : answer(encode));
const SOURCE = { picture: "decoded" } as unknown as CanvasImageSource;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("drawSmallCopy (USE-115)", () => {
  it.each([
    [4000, 3000, 400, 300],
    [3000, 4000, 300, 400],
    [1170, 2532, 185, 400],
    [20_000, 2, 400, 1],
    [400, 400, 400, 400],
  ])("draws %ix%i at %ix%i: the longest side 400, the shape kept", async (width, height, smallWidth, smallHeight) => {
    const { made, makeCanvas } = canvases();
    const copy = await drawSmallCopy(SOURCE, width, height, makeCanvas);
    expect(copy?.contentType).toBe("image/webp");
    expect(made[0].draws).toEqual([{ source: SOURCE, width: smallWidth, height: smallHeight }]);
  });

  it("never enlarges a picture smaller than that", async () => {
    const { made, makeCanvas } = canvases();
    await drawSmallCopy(SOURCE, 120, 90, makeCanvas);
    expect(made[0].draws).toEqual([{ source: SOURCE, width: 120, height: 90 }]);
  });

  it("is WebP at 0.75 when that fits in 60 KiB, with nothing filled behind it", async () => {
    const { made, makeCanvas } = canvases(({ type }) => bytes(61_440, type));
    const copy = await drawSmallCopy(SOURCE, 1000, 800, makeCanvas);
    expect(copy).toEqual({ blob: expect.any(Blob), contentType: "image/webp" });
    expect(copy?.blob.size).toBe(61_440);
    expect(made[0].encodes.map(({ type, quality }) => `${type} ${quality}`)).toEqual(["image/webp 0.75"]);
    expect(made[0].fills).toEqual([]);
  });

  it("tries 0.6, then 0.45, while it is over 60 KiB", async () => {
    const sizes: Record<number, number> = { 0.75: 90_000, 0.6: 61_441, 0.45: 41_000 };
    const { made, makeCanvas } = canvases(({ type, quality }) => bytes(sizes[quality], type));
    const copy = await drawSmallCopy(SOURCE, 1000, 800, makeCanvas);
    expect(copy?.blob.size).toBe(41_000);
    expect(made[0].encodes.map(({ quality }) => quality)).toEqual([...SMALL_QUALITIES]);
    expect(SMALL_QUALITIES).toEqual([0.75, 0.6, 0.45]);
  });

  it("is none when even 0.45 is over 60 KiB", async () => {
    const { made, makeCanvas } = canvases(({ type }) => bytes(61_441, type));
    expect(await drawSmallCopy(SOURCE, 1000, 800, makeCanvas)).toBeNull();
    expect(made[0].encodes).toHaveLength(3);
  });

  it("is JPEG on a white background where the browser can't write WebP, at the same qualities", async () => {
    const sizes: Record<number, number> = { 0.75: 70_000, 0.6: 50_000 };
    const { made, makeCanvas } = canvases(noWebp(({ type, quality }) => bytes(sizes[quality], type)));
    const copy = await drawSmallCopy(SOURCE, 1000, 800, makeCanvas);
    expect(copy?.contentType).toBe("image/jpeg");
    expect(copy?.blob.size).toBe(50_000);
    expect(made[0].encodes.map(({ type, quality }) => `${type} ${quality}`)).toEqual(["image/webp 0.75", "image/jpeg 0.75", "image/jpeg 0.6"]);
    // Behind the picture, once, over the whole canvas.
    expect(made[0].fills).toEqual(["destination-over #ffffff 400x320"]);
  });

  it.each([
    ["no type it asked for", () => bytes(100, "image/png")],
    ["nothing", () => null],
    ["an empty file", ({ type }: Encode) => bytes(0, type)],
  ])("is none when the browser gives %s", async (_what, answer) => {
    const { makeCanvas } = canvases(noWebp(answer));
    expect(await drawSmallCopy(SOURCE, 1000, 800, makeCanvas)).toBeNull();
  });

  it.each([
    [0, 100],
    [100, 0],
    [Number.NaN, 100],
  ])("is none for a size that is not one (%s x %s), and draws nothing", async (width, height) => {
    const { made, makeCanvas } = canvases();
    expect(await drawSmallCopy(SOURCE, width, height, makeCanvas)).toBeNull();
    expect(made).toEqual([]);
  });

  it("frees its canvas, made or failed", async () => {
    for (const answer of [({ type }: Encode) => bytes(10, type), () => null]) {
      const { made, makeCanvas } = canvases(answer);
      await drawSmallCopy(SOURCE, 1000, 800, makeCanvas);
      expect(made.map(({ width, height }) => [width, height])).toEqual([[0, 0]]);
    }
  });

  it("never throws: no 2D context, or a canvas that fails, is no copy", async () => {
    expect(await drawSmallCopy(SOURCE, 1000, 800, () => ({ width: 0, height: 0, getContext: () => null, toBlob() {} }) as unknown as Canvas)).toBeNull();
    const broken = () =>
      ({
        width: 0,
        height: 0,
        getContext: () => {
          throw new Error("out of memory");
        },
        toBlob() {},
      }) as unknown as Canvas;
    expect(await drawSmallCopy(SOURCE, 1000, 800, broken)).toBeNull();
  });
});

describe("shrinkImage's small copy (USE-115)", () => {
  function decoded(width: number, height: number) {
    const bitmap = { width, height, close: vi.fn() };
    const decode = vi.fn(async () => bitmap);
    vi.stubGlobal("createImageBitmap", decode);
    return { bitmap, decode };
  }
  const FILE = new Blob([new Uint8Array(10)], { type: "image/jpeg" });

  it("comes from the same decode as the copy that is saved, drawn from the full picture, and both canvases are freed", async () => {
    const { bitmap, decode } = decoded(4032, 3024);
    const { made, makeCanvas } = canvases(({ type, width }) => bytes(width === 2000 ? 400_000 : 30_000, type));
    const shrunk = await shrinkImage(FILE, makeCanvas);
    expect(decode).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledWith(FILE, { imageOrientation: "from-image" });
    expect(shrunk).toMatchObject({ contentType: "image/webp", width: 2000, height: 1500, small: { contentType: "image/webp" } });
    expect(shrunk?.blob.size).toBe(400_000);
    expect(shrunk?.small?.blob.size).toBe(30_000);
    expect(made.map(({ draws }) => draws)).toEqual([[{ source: bitmap, width: 2000, height: 1500 }], [{ source: bitmap, width: 400, height: 300 }]]);
    expect(made.map(({ width, height }) => [width, height])).toEqual([
      [0, 0],
      [0, 0],
    ]);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  it("is JPEG on white too where the browser can't write WebP", async () => {
    decoded(1170, 2532);
    const { makeCanvas } = canvases(noWebp(({ type }) => bytes(20_000, type)));
    const shrunk = await shrinkImage(FILE, makeCanvas);
    expect(shrunk?.contentType).toBe("image/jpeg");
    expect(shrunk?.small?.contentType).toBe("image/jpeg");
  });

  it("leaves the saved copy as it was when the small copy can't be made: it never fails the save", async () => {
    decoded(4032, 3024);
    const { makeCanvas } = canvases(({ type, width }) => (width === 2000 ? bytes(400_000, type) : bytes(61_441, type)));
    const shrunk = await shrinkImage(FILE, makeCanvas);
    expect(shrunk).toMatchObject({ contentType: "image/webp", width: 2000, height: 1500, small: null });

    decoded(4032, 3024);
    let made = 0;
    const failsSecond = () => {
      made += 1;
      if (made === 2) throw new Error("no memory for another canvas");
      return canvases().makeCanvas();
    };
    expect(await shrinkImage(FILE, failsSecond)).toMatchObject({ width: 2000, small: null });
  });

  it("makes no small copy for a picture it can't use", async () => {
    decoded(4032, 3024);
    // Over the upload route's 4 MiB (USE-101).
    const { made, makeCanvas } = canvases(({ type }) => bytes(4 * 1024 * 1024 + 1, type));
    expect(await shrinkImage(FILE, makeCanvas)).toBeNull();
    // Only the saved copy's canvas: nothing more is drawn once it is too large.
    expect(made).toHaveLength(1);
  });
});

describe("smallCopyOfShown (USE-115)", () => {
  function shownImage(decode: () => Promise<void> = async () => {}) {
    return { decode: vi.fn(decode), src: "/api/items/x/image" } as unknown as HTMLImageElement;
  }

  it("draws the picture on the page, turned as the page shows it, once it is decoded, and fetches nothing", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const bitmap = { width: 1080, height: 1920, close: vi.fn() };
    const order: string[] = [];
    const image = shownImage(async () => void order.push("decode"));
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async (source: unknown, options: unknown) => {
        order.push("bitmap");
        expect(source).toBe(image);
        expect(options).toEqual({ imageOrientation: "from-image" });
        return bitmap;
      }),
    );
    const { made, makeCanvas } = canvases();
    const copy = await smallCopyOfShown(image, makeCanvas);
    expect(copy?.contentType).toBe("image/webp");
    expect(order).toEqual(["decode", "bitmap"]);
    expect(made[0].draws).toEqual([{ source: bitmap, width: 225, height: 400 }]);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("is none, and never throws, when the picture can't be decoded or drawn", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 10, height: 10, close: vi.fn() })));
    const failing = shownImage(async () => {
      throw new DOMException("The source image cannot be decoded.", "EncodingError");
    });
    expect(await smallCopyOfShown(failing, canvases().makeCanvas)).toBeNull();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => {
        throw new DOMException("tainted", "SecurityError");
      }),
    );
    expect(await smallCopyOfShown(shownImage(), canvases().makeCanvas)).toBeNull();
  });
});

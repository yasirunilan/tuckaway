import { describe, expect, it } from "vitest";

import { EXPORT_PART_BYTES } from "./limits";
import { buildPlan, packParts } from "./plan";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("cutting images into parts", () => {
  it("keeps the order and starts a new part when the next image would pass the size", () => {
    const parts = packParts(
      [
        { id: id(1), bytes: 60 },
        { id: id(2), bytes: 40 },
        { id: id(3), bytes: 1 },
        { id: id(4), bytes: 100 },
      ],
      100,
    );
    expect(parts).toEqual([
      { number: 1, bytes: 100, images: [{ id: id(1), bytes: 60 }, { id: id(2), bytes: 40 }] },
      { number: 2, bytes: 1, images: [{ id: id(3), bytes: 1 }] },
      { number: 3, bytes: 100, images: [{ id: id(4), bytes: 100 }] },
    ]);
  });

  it("puts an image larger than a part in a part of its own", () => {
    const parts = packParts(
      [
        { id: id(1), bytes: 10 },
        { id: id(2), bytes: 500 },
        { id: id(3), bytes: 10 },
      ],
      100,
    );
    expect(parts.map((part) => part.images.map((image) => image.id))).toEqual([[id(1)], [id(2)], [id(3)]]);
  });

  it("always has part 1, which holds the items, even with no images", () => {
    expect(packParts([])).toEqual([{ number: 1, bytes: 0, images: [] }]);
  });

  it("uses 250 MB parts by default", () => {
    expect(EXPORT_PART_BYTES).toBe(250_000_000);
    const parts = packParts(Array.from({ length: 5 }, (_, n) => ({ id: id(n), bytes: 100_000_000 })));
    expect(parts.map((part) => part.images.length)).toEqual([2, 2, 1]);
  });
});

describe("the plan", () => {
  it("matches image items to the files in the owner's folder, ignores orphans and marks what is missing", () => {
    const plan = buildPlan(
      USER,
      [
        { id: id(1), kind: "link", filePath: null },
        { id: id(2), kind: "image", filePath: `${USER}/${id(2)}.webp` },
        { id: id(3), kind: "note", filePath: null },
        { id: id(4), kind: "image", filePath: `${USER}/${id(4)}.jpg` }, // its file is gone
      ],
      [
        { path: `${USER}/${id(2)}.webp`, bytes: 1234 },
        { path: `${USER}/orphan.png`, bytes: 99_999 }, // belongs to no item (threat 46)
      ],
    );
    expect(plan).toEqual({
      items: 4,
      images: 1,
      missingIds: [id(4)],
      bytes: 1234,
      parts: [{ number: 1, bytes: 1234, images: [{ id: id(2), bytes: 1234 }] }],
    });
  });

  it("takes only the originals: the small copies beside them are left out of the export and its size (USE-115)", () => {
    const plan = buildPlan(
      USER,
      [
        { id: id(1), kind: "image", filePath: `${USER}/${id(1)}.webp` },
        { id: id(2), kind: "image", filePath: `${USER}/${id(2)}.jpg` }, // its original is gone, its small copy is not
      ],
      [
        { path: `${USER}/${id(1)}.webp`, bytes: 300_000 },
        { path: `${USER}/${id(1)}.small.webp`, bytes: 30_029 },
        { path: `${USER}/${id(2)}.small.jpg`, bytes: 25_029 },
      ],
    );
    expect(plan).toEqual({
      items: 2,
      images: 1,
      missingIds: [id(2)],
      bytes: 300_000,
      parts: [{ number: 1, bytes: 300_000, images: [{ id: id(1), bytes: 300_000 }] }],
    });
  });

  it("never looks up a path outside the owner's folder", () => {
    const plan = buildPlan(USER, [{ id: id(1), kind: "image", filePath: `${OTHER}/${id(1)}.png` }], [{ path: `${OTHER}/${id(1)}.png`, bytes: 10 }]);
    expect(plan.images).toBe(0);
    expect(plan.missingIds).toEqual([id(1)]);
  });

  it("handles an account with images only, and an empty one", () => {
    expect(buildPlan(USER, [{ id: id(1), kind: "image", filePath: `${USER}/a.png` }], [{ path: `${USER}/a.png`, bytes: 5 }]).images).toBe(1);
    expect(buildPlan(USER, [], [])).toEqual({ items: 0, images: 0, missingIds: [], bytes: 0, parts: [{ number: 1, bytes: 0, images: [] }] });
  });
});

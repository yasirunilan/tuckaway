import { describe, expect, it } from "vitest";

import { A, B, FILE, REFUSED_PATHS } from "../../../tests/storage-path-cases";
import { imageRoute, imageUrlOf, safeImageRoute } from "./image-url";

const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const image = (path: string | null, kind = "image") => ({ id: ID, kind, file_path: path });

describe("imageUrlOf (USE-130)", () => {
  it("is the item's own image route for an app-made picture in the caller's folder", () => {
    expect(imageUrlOf(A, image(`${A}/${FILE}`))).toBe(`/api/items/${ID}/image`);
    expect(imageRoute(ID)).toBe(`/api/items/${ID}/image`);
  });

  it.each(["link", "note"])("is none for a %s, even one with a path", (kind) => {
    expect(imageUrlOf(A, image(`${A}/${FILE}`, kind))).toBeNull();
  });

  it("is none for an image with no path, another account's folder, or an id that is not a UUID", () => {
    expect(imageUrlOf(A, image(null))).toBeNull();
    expect(imageUrlOf(B, image(`${A}/${FILE}`))).toBeNull();
    expect(imageUrlOf(A, { id: "../x", kind: "image", file_path: `${A}/${FILE}` })).toBeNull();
  });

  it.each(REFUSED_PATHS)("is none when the recorded path is %s", (_name, path) => {
    expect(imageUrlOf(A, image(path))).toBeNull();
  });
});

describe("safeImageRoute (USE-130)", () => {
  it("keeps exactly the item's own route", () => {
    expect(safeImageRoute(`/api/items/${ID}/image`, ID)).toBe(`/api/items/${ID}/image`);
  });

  it.each([
    ["another item's route", `/api/items/${B}/image`],
    ["a route with a parameter", `/api/items/${ID}/image?size=big`],
    ["a route with a fragment", `/api/items/${ID}/image#x`],
    ["a full address", `https://tuckaway.example/api/items/${ID}/image`],
    ["a storage link", "http://127.0.0.1:54321/storage/v1/object/sign/items/u/i.png?token=t"],
    ["another site", "https://evil.example/x.png"],
    ["a script address", "javascript:alert(1)"],
    ["a data address", "data:image/svg+xml,<svg onload=alert(1)>"],
    ["a climb", `/api/items/${ID}/../../sign-out`],
    ["nothing", null],
    ["a number", 7],
  ])("refuses %s", (_what, value) => {
    expect(safeImageRoute(value, ID)).toBeNull();
  });

  it("refuses everything for an id that is not a lower-case UUID", () => {
    expect(safeImageRoute(`/api/items/${ID}/image`, ID.toUpperCase())).toBeNull();
    expect(safeImageRoute("/api/items/../image", "..")).toBeNull();
  });
});

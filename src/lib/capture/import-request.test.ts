import { describe, expect, it } from "vitest";

import { IMPORT_REQUEST_HEADER, isImportRequest } from "./import-request";

// The import's mark (USE-194): only exactly "1" marks a request. Anything
// else counts as an ordinary save, with the whole minute, as before.
const request = (value?: string) => new Request("https://tuckaway.example/api/capture", { method: "POST", headers: value === undefined ? {} : { [IMPORT_REQUEST_HEADER]: value } });

describe("the import's mark on a request", () => {
  it("is the header x-tuckaway-import", () => {
    expect(IMPORT_REQUEST_HEADER).toBe("x-tuckaway-import");
  });

  it("marks a request that carries exactly 1", () => {
    expect(isImportRequest(request("1"))).toBe(true);
  });

  // Spaces around a header's value are not part of it: the browser and the
  // server both take them off, so " 1 " arrives as "1".
  it("reads the value as headers are read, without the spaces around it", () => {
    expect(isImportRequest(request(" 1 "))).toBe(true);
  });

  it.each([
    ["no header", undefined],
    ["an empty one", ""],
    ["0", "0"],
    ["true", "true"],
    ["yes", "yes"],
    ["01", "01"],
    ["1.0", "1.0"],
    ["two values", "1, 1"],
  ])("leaves a request with %s unmarked", (_name, value) => {
    expect(isImportRequest(request(value))).toBe(false);
  });
});

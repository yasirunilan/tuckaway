import { describe, expect, it } from "vitest";

import { isObjectNotFound } from "./storage-errors";

describe("isObjectNotFound", () => {
  it.each([
    [{ code: "NoSuchKey" }],
    [{ status: 404, message: "Object not found" }],
    [{ statusCode: "404", message: "object not found" }],
  ])("is true for a missing object: %j", (error) => {
    expect(isObjectNotFound(error)).toBe(true);
  });

  it.each([
    [{ code: "AccessDenied", status: 404, message: "Object not found" }],
    [{ status: 404, message: "Bucket not found" }],
    [{ status: 404, message: "Not found" }],
    [{ status: 500, message: "Object not found" }],
    [null],
    [undefined],
    ["Object not found"],
  ])("is false for anything else, which callers treat as a failure: %j", (error) => {
    expect(isObjectNotFound(error)).toBe(false);
  });
});

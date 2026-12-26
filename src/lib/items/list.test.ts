import { describe, expect, it } from "vitest";

import { BACKEND_TIMEOUT_MS } from "./list";

// The home list's and the export's limit on one database call. A test that
// can meet it on a busy machine allows for it there (USE-244); the limit
// itself stays as it is, a fixed value that no setting reads.
describe("the home list's and the export's limit on a database call", () => {
  it("is five seconds", () => {
    expect(BACKEND_TIMEOUT_MS).toBe(5000);
  });
});

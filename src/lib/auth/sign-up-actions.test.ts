import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import * as actions from "./sign-up-actions";

// Every function exported from a "use server" file can be called by a direct
// POST. This one exports the create-account step's function and nothing
// else: nothing here asks for a code (threat 145) or reaches the service
// key but through the sign-up checks.
describe("the sign-up server functions", () => {
  it("are exactly startSignUp", () => {
    expect(Object.keys(actions)).toEqual(["startSignUp"]);
  });

  it("refuses a request from no page of the app's before doing anything", async () => {
    const data = new FormData();
    data.set("email", "someone@example.com");
    data.set("agree", "yes");
    expect(await actions.startSignUp(null, data)).toEqual({ step: "failed" });
  });
});

import { redirect } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "Sign in again", "Use a different account" and "Start again" (USE-49):
// the server function's redirect reaches the router; when the sign-in gate
// turns the post away first, because nothing is left of the session, the
// email step is loaded directly.

const mocks = vi.hoisted(() => ({ signInAgain: vi.fn(), forgetSignedIn: vi.fn(async () => {}), emptyKept: vi.fn() }));
vi.mock("./actions", () => ({ signInAgain: mocks.signInAgain }));
vi.mock("@/lib/share/sign-out", () => ({ forgetSignedIn: mocks.forgetSignedIn, emptyKept: mocks.emptyKept }));

const { failedOnTheNetwork, signInAgainFromForm } = await import("./sign-in-again");

const assign = vi.fn();
const form = (next?: string) => {
  const data = new FormData();
  if (next !== undefined) data.set("next", next);
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("window", { location: { assign } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("signInAgainFromForm", () => {
  // USE-389: the reply that ends the session, or finds it ended, may set the
  // marker the share worker empties a phone on.
  it("has this phone forget who is signed in before the session ends, and empties nothing", async () => {
    let forgotten = () => {};
    mocks.forgetSignedIn.mockReturnValueOnce(new Promise((resolve) => (forgotten = resolve)));
    mocks.signInAgain.mockResolvedValue(undefined);
    const done = signInAgainFromForm(form("/settings"));
    await Promise.resolve();
    expect(mocks.signInAgain).not.toHaveBeenCalled();
    forgotten();
    await done;
    expect(mocks.signInAgain).toHaveBeenCalledOnce();
    expect(mocks.emptyKept).not.toHaveBeenCalled();
  });

  it("lets the server function's redirect reach the router, and loads nothing itself", async () => {
    mocks.signInAgain.mockImplementation(async () => redirect("/sign-in?next=%2Fsettings%23sign-in"));
    await expect(signInAgainFromForm(form("/settings#sign-in"))).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;/) });
    expect(assign).not.toHaveBeenCalled();
  });

  it("loads the email step, leading back to next, when the gate answered instead", async () => {
    mocks.signInAgain.mockRejectedValue(new Error('Server Action "x" was not found on the server.'));
    await signInAgainFromForm(form("/settings#sign-in"));
    expect(assign).toHaveBeenCalledExactlyOnceWith("/sign-in?next=%2Fsettings%23sign-in&again=1");
  });

  it("checks next as every such address is checked", async () => {
    mocks.signInAgain.mockRejectedValue(new TypeError("Failed to fetch"));
    for (const next of ["https://evil.example", "//evil.example", "/sign-in/app-code", undefined]) {
      assign.mockClear();
      await signInAgainFromForm(form(next));
      expect(assign, String(next)).toHaveBeenCalledExactlyOnceWith("/sign-in?again=1");
    }
  });
});

describe("failedOnTheNetwork", () => {
  it("is true for a network failure only", () => {
    expect(failedOnTheNetwork(new TypeError("Failed to fetch"))).toBe(true);
    for (const other of [new Error("An unexpected response was received from the server."), new Error("not found"), null, "TypeError"]) {
      expect(failedOnTheNetwork(other), String(other)).toBe(false);
    }
  });
});

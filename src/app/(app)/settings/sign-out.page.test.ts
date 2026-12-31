import { fireEvent, render, screen } from "@testing-library/react";
import { createElement, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SaveProvider } from "../save-provider";
import { SettingsLoading, SettingsScreen } from "./settings-screen";

// "Sign out" in Settings: a plain form post that clears this device's import
// records as it leaves (threat 106). What this phone keeps for the account to
// be saved later goes once the sign-out has happened, by the marker its reply
// sets, and at the press only in a browser that can't wake the share worker
// for a cookie (USE-389; in a browser: tests/built/sign-out-empties.test.ts).

const steps = vi.hoisted((): string[] => []);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch() {} }) }));
vi.mock("@/lib/import/writer", () => ({ markSignedOut: (now: number) => steps.push(`mark ${typeof now}`) }));
vi.mock("@/lib/import/manifest", async (original) => ({ ...(await original<typeof import("@/lib/import/manifest")>()), clearAllImportRecords: async () => void steps.push("clear") }));
vi.mock("@/lib/share/sign-out", async (original) => ({ ...(await original<typeof import("@/lib/share/sign-out")>()), emptyKept: async (account: string | null, why: string) => void steps.push(`empty ${account}, ${why}`) }));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: vi.fn(), setSkipAiByDefault: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ signOutEverywhere: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/tokens/manage", () => ({ createToken: vi.fn(), listTokens: vi.fn(), revokeToken: vi.fn() }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: vi.fn(), startSecondStep: vi.fn(), confirmSecondStep: vi.fn(), cancelSecondStepSetup: vi.fn(), turnOffSecondStep: vi.fn() }));

const OWNER = "11111111-1111-4111-8111-111111111111";

function pressSignOut() {
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Sign out" });
  expect(button.form?.getAttribute("action")).toBe("/api/sign-out");
  expect(button.form?.method).toBe("post");
  // The post itself isn't sent here. Nothing on the page holds it back.
  expect(fireEvent.submit(button.form!)).toBe(true);
}

function settings() {
  const limits = { items: 3, itemsMax: 500, itemsToday: 1, itemsPerDay: 50, importCap: 40, filesBytes: null, filesBytesMax: null, resetsAt: "2026-12-06T00:00:00.000Z" };
  const secondStep = { on: false, since: null };
  const serverNow = Date.parse("2026-12-05T12:00:00Z");
  return createElement(SettingsScreen, { owner: OWNER, email: "owner@example.com", initial: [], skipAiByDefault: false, searchSendsQueries: false, secondStep, signedInAt: null, serverNow, limits, importOnDevice: false });
}
const draw = (screen: ReactElement) => render(createElement(SaveProvider, null, screen));

beforeEach(() => {
  steps.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Sign out", () => {
  it.each([
    ["Settings", settings],
    ["the page while it is read", () => createElement(SettingsLoading)],
  ])("leaves %s at once, with the marker set first and this device's import records cleared, and empties nothing kept: the sign-out hasn't happened yet", (_what, screen) => {
    vi.stubGlobal("ServiceWorkerRegistration", class { get cookies() { return {}; } });
    draw(screen());
    pressSignOut();
    expect(steps).toEqual(["mark number", "clear"]);
  });

  it("in a browser that wakes no worker for a cookie, empties this account's things at the press", () => {
    vi.stubGlobal("ServiceWorkerRegistration", class {});
    draw(settings());
    pressSignOut();
    expect(steps).toEqual(["mark number", "clear", `empty ${OWNER}, signed_out`]);
  });

  it("does so while the page is read too, for the account this phone remembers", () => {
    draw(createElement(SettingsLoading));
    pressSignOut();
    expect(steps).toEqual(["mark number", "clear", "empty null, signed_out"]);
  });
});

import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";
import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// A row's Delete on home, as Chrome draws it from the built app's own CSS
// (USE-214). The page tests read its classes; this reads what they come to.
// With a mouse or trackpad, as headless Chrome is, a Delete that Tab reaches
// shows the 2px accent ring 2px outside it (docs/DESIGN.md, "The Delete with
// a mouse or trackpad"). An `outline-none` on the button once took the ring's
// style away while its classes still read right.
//
// The server is this file's own, with the run's made-up main key, so the
// account's items open. Needs `pnpm build`, the local stack, and Google
// Chrome or Chromium (README, "Checks").

const local = inject("supabase");

const SHOWS_TITLE = `document.body.innerText.includes(${JSON.stringify("row-delete title")})`;
const ON_DELETE = `document.activeElement?.matches("[data-row-delete]") === true`;

let app: BuiltApp;
let user: SessionUser;
let chrome: Chrome;
let tab: ChromeTab;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  user = await signIn(await createUserWithData("row-delete"), { secure: true });
  await parkQueuedJobs(user);
  chrome = await launchChrome();
  tab = await chrome.newTab();
  await tab.setCookies(app.base, user.jar);
}, 90_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  await deleteUser(user);
});

describe("a row's Delete in Chrome, with a mouse or trackpad", () => {
  it("shows the accent ring, 2px wide and 2px outside it, once Tab reaches it", async () => {
    await tab.open(`${app.base}/`, { until: SHOWS_TITLE });
    expect(await tab.run(`matchMedia("(hover: hover) and (pointer: fine)").matches`), "headless Chrome is a mouse device").toBe(true);
    for (let presses = 0; presses < 40 && (await tab.run(ON_DELETE)) !== true; presses++) await tab.pressTab();
    expect(await tab.run(ON_DELETE), "Tab reached a row's Delete").toBe(true);

    const drawn = await tab.run(`(() => {
      const button = document.activeElement;
      const style = getComputedStyle(button);
      // The theme's accent, as Chrome computes a colour.
      const probe = document.createElement("span");
      probe.style.color = "var(--accent)";
      document.body.append(probe);
      const accent = getComputedStyle(probe).color;
      probe.remove();
      return {
        keyboardFocus: button.matches(":focus-visible"),
        shown: style.opacity,
        ring: { style: style.outlineStyle, width: style.outlineWidth, offset: style.outlineOffset, accent: style.outlineColor === accent },
      };
    })()`);
    expect(drawn).toEqual({ keyboardFocus: true, shown: "1", ring: { style: "solid", width: "2px", offset: "2px", accent: true } });
  });
});

import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// One tab of a browser sends an import at a time (USE-155; docs/DESIGN.md,
// "Importing in another tab"), in two real tabs of Chrome with the built app:
// while the first imports, "Import" in the second starts nothing, and the
// second, opened again, says why, with the saved count and nothing to press.
// Once the first is closed, the second offers the import to be carried on.
// What only a browser can show is that its lock keeps the other tab out, is
// seen there, and goes with its tab. The page's own tests have every other
// case, with made-up locks (src/app/(app)/import/import-screen.page.test.ts).
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium (README,
// "Checks").

const local = inject("supabase");

let app: BuiltApp;
let user: SessionUser;
let chrome: Chrome;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  user = await signIn(await createUserWithData("import-elsewhere"), { secure: true });
  await parkQueuedJobs(user);
  chrome = await launchChrome();
}, 120_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  if (user) await deleteUser(user);
});

const heading = (text: string) => `document.querySelector("main h1")?.textContent === ${JSON.stringify(text)}`;
const pressed = (label: string) => `[...document.querySelectorAll("main button")].find((button) => button.textContent.trim() === ${JSON.stringify(label)})`;
const says = (text: string) => `document.querySelector("main").innerText.includes(${JSON.stringify(text)})`;
const paragraph = (tab: ChromeTab) => tab.run(`document.querySelector("main h1").nextElementSibling.textContent`);

/** Three made-up pictures chosen on the import page, the same ones in every tab. */
async function choose(tab: ChromeTab) {
  await tab.run(`(async () => {
    const files = new DataTransfer();
    for (const [n, color] of ["#a33", "#3a3", "#33a"].entries()) {
      const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 40 });
      const pen = canvas.getContext("2d");
      pen.fillStyle = color;
      pen.fillRect(0, 0, 40, 40);
      const picture = await new Promise((done) => canvas.toBlob(done, "image/png"));
      files.items.add(new File([picture], "made-up-" + n + ".png", { type: "image/png", lastModified: n + 1 }));
    }
    const input = document.querySelector('main input[type="file"]');
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  await tab.waitFor(`${pressed("Import 3 images")} !== undefined`, "the images chosen");
}

describe("an import in one of two tabs", () => {
  it("keeps the other from starting one, shows there as 'Importing in another tab', and can be carried on there once its tab is closed", async () => {
    const sender = await chrome.newTab();
    await sender.setCookies(app.base, user.jar);
    // The second tab has its images chosen before anything is imported.
    const beside = await sender.besideIt();
    await beside.bringToFront();
    await beside.open(`${app.base}/import`, { until: `${pressed("Choose images")} !== undefined` });
    await choose(beside);

    await sender.bringToFront();
    await sender.open(`${app.base}/import`, { until: `${pressed("Choose images")} !== undefined` });
    // The first image goes up; the uploads after it stay under way for as long as the tab is open.
    await sender.run(`(() => {
      const real = window.fetch.bind(window);
      let uploads = 0;
      window.fetch = (input, init) => (String(input).startsWith("/api/capture/upload?") && ++uploads > 1 ? new Promise(() => {}) : real(input, init));
      return true;
    })()`);
    await choose(sender);
    // "Don't analyze", so that nothing waits for a worker.
    await sender.run(`(() => { const skip = document.getElementById("import-skip-ai"); if (!skip.checked) skip.click(); return true; })()`);
    await sender.run(`(${pressed("Import 3 images")}.click(), true)`);
    await sender.waitFor(`${heading("Importing 3 screenshots")} && [...document.querySelectorAll("main dt")].find((name) => name.textContent === "Saved")?.nextElementSibling.textContent.trim() === "1"`, "the first image saved");

    await beside.bringToFront();
    await beside.run(`(${pressed("Import 3 images")}.click(), true)`);
    await beside.waitFor(says("Another tab is importing now, so nothing was imported here. Try again once it's done."), "the notice that another tab is importing");
    expect(await beside.run(says("3 images chosen")), "the images stay chosen").toBe(true);

    await beside.open(`${app.base}/import`, { until: heading("Importing in another tab") });
    expect(await paragraph(beside)).toBe("1 of 3 saved. To pause or cancel the import, go to that tab. You can't start another import until it's done.");
    expect(await beside.run(`[...document.querySelectorAll("main button")].filter((button) => button.checkVisibility()).length`)).toBe(0);
    expect(await beside.run(`document.activeElement === document.querySelector("main h1")`)).toBe(true);

    // Noted, not checked: the page's own tests hold the 2 seconds of docs/DESIGN.md, without a busy machine in it.
    await beside.run(`(() => {
      const turned = new MutationObserver(() => {
        if (!(${heading("Your last import didn't finish")})) return;
        window.turnedAt = Date.now();
        turned.disconnect();
      });
      turned.observe(document.body, { childList: true, characterData: true, subtree: true });
      return true;
    })()`);
    const closed = Date.now();
    await sender.send("Page.close");
    await beside.waitFor(heading("Your last import didn't finish"), "the closed tab's import offered here");
    console.info(`[import elsewhere] the page turned ${Number(await beside.run("window.turnedAt")) - closed} ms after the other tab was closed`);
    expect(await paragraph(beside)).toMatch(/^1 of 3 images was saved on /);
    expect(await beside.run(`document.activeElement === document.querySelector("main h1")`)).toBe(true);
  }, 90_000);
});

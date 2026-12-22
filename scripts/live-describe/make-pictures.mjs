// Draws the six pictures of the live check of descriptions (USE-65) from the
// fixed pages in tests/live-describe/set.ts, in headless Chrome, and writes
// them to tests/live-describe/pictures/. Run by hand when a picture changes:
//
//   node scripts/live-describe/make-pictures.mjs
//
// No check runs it. The pictures are committed because the Sinhala ones
// depend on the fonts this computer's Chrome finds. Each page is opened from
// a data: address and holds no script: nothing is loaded from anywhere.
// Before a picture is written, the text Chrome shows must be the text the set
// declares for it, which is what the checks read the picture by.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { launchChrome } from "../../tests/built/chrome.ts";
import { SET } from "../../tests/live-describe/set.ts";

const OUT = path.join(import.meta.dirname, "../../tests/live-describe/pictures");
const collapsed = (text) => text.replace(/\s+/g, " ").trim();

const chrome = await launchChrome();
try {
  mkdirSync(OUT, { recursive: true });
  for (const item of SET) {
    if (item.kind !== "picture") continue;
    const tab = await chrome.newTab();
    await tab.send("Emulation.setDeviceMetricsOverride", { width: item.width, height: item.height, deviceScaleFactor: 1, mobile: false });
    await tab.load(`data:text/html;base64,${Buffer.from(item.html).toString("base64")}`, "document.readyState === 'complete'");
    // A font can finish loading after the page has.
    await tab.run("document.fonts.ready.then(() => true)");
    const shown = String(await tab.run("document.body.innerText"));
    if (collapsed(shown) !== collapsed(item.text)) throw new Error(`${item.id} shows other text than the set declares for it.`);
    const { data } = await tab.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: item.width, height: item.height, scale: 1 } });
    writeFileSync(path.join(OUT, item.file), Buffer.from(data, "base64"));
    console.log(`${item.file}: ${item.width} x ${item.height}`);
  }
} finally {
  await chrome.close();
}

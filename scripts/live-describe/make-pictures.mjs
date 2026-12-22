// Draws the pictures of the live check of descriptions (USE-65) from the
// fixed pages in tests/live-describe/set.ts, in headless Chrome, and writes
// them to tests/live-describe/pictures/. Run by hand when a picture changes,
// naming the pictures to draw, or none to draw them all:
//
//   node scripts/live-describe/make-pictures.mjs [id ...]
//
// Naming them keeps the others byte for byte as they were sent in earlier
// paid runs: USE-65's commit 3 drew P1 alone. No check runs it. The pictures are committed because the Sinhala ones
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

const pictures = SET.filter((item) => item.kind === "picture");
const named = process.argv.slice(2);
for (const id of named) if (!pictures.some((item) => item.id === id)) throw new Error(`${id} is not a picture in the set.`);
const chosen = named.length > 0 ? pictures.filter((item) => named.includes(item.id)) : pictures;

const chrome = await launchChrome();
try {
  mkdirSync(OUT, { recursive: true });
  for (const item of chosen) {
    const tab = await chrome.newTab();
    await tab.send("Emulation.setDeviceMetricsOverride", { width: item.width, height: item.height, deviceScaleFactor: 1, mobile: false });
    await tab.load(`data:text/html;base64,${Buffer.from(item.html).toString("base64")}`, "document.readyState === 'complete'");
    // A font can finish loading after the page has.
    await tab.run("document.fonts.ready.then(() => true)");
    const shown = String(await tab.run("document.body.innerText"));
    if (collapsed(shown) !== collapsed(item.text)) throw new Error(`${item.id} shows other text than the set declares for it.`);
    // innerText also holds text past the picture's edges, which the picture would cut off.
    const size = await tab.run("[document.documentElement.scrollWidth, document.documentElement.scrollHeight].join(' ')");
    if (size !== `${item.width} ${item.height}`) throw new Error(`${item.id}'s page is ${size} pixels, not its picture's ${item.width} x ${item.height}.`);
    const { data } = await tab.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: item.width, height: item.height, scale: 1 } });
    writeFileSync(path.join(OUT, item.file), Buffer.from(data, "base64"));
    console.log(`${item.file}: ${item.width} x ${item.height}`);
  }
} finally {
  await chrome.close();
}

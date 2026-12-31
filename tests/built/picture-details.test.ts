import { createHash } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { CAMERA_LATITUDE, CAMERA_TIMES, cameraJpeg, cameraPng, cameraWebp, fakeProfile } from "@/lib/worker/enrichers/image-samples";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";
import { openStoredImage, openStoredSmallImage } from "../db/sealed-files";
import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// A photo saved through the app holds no place, time or phone's name (USE-424,
// threat 52): made-up ones that hold all three are saved from home, from the
// share page and from the import page, on the built app in Chrome, which
// redraws them. Looked at are:
// - what the page sends, the picture and its small copy. The server cleans
//   both as well (threats 48 and 252), so what is stored could be clean with
//   the redraw left out;
// - what is stored for the item, both files opened with the account's key;
// - every other request of the page, for the photo's details and its name.
// Each file has to be made of the same parts as a picture that this Chrome has
// drawn itself, from no file at all: a search alone finds only what it knows.
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium (README,
// "Checks").

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const MARKER = "MADE-UP-USE-424";
const CAMERA = { marker: MARKER, profile: fakeProfile(MARKER) };
/**
 * Each 16 by 8 pixels, red then blue, with the tag that says it is to be shown
 * turned, red on top. Chrome follows that tag in a JPEG and a PNG, not in a WebP.
 */
const PHOTOS = {
  JPEG: { bytes: cameraJpeg(CAMERA), type: "image/jpeg", size: { width: 8, height: 16 } },
  PNG: { bytes: cameraPng(CAMERA), type: "image/png", size: { width: 8, height: 16 } },
  WebP: { bytes: cameraWebp(CAMERA), type: "image/webp", size: { width: 16, height: 8 } },
};
type Photo = (typeof PHOTOS)[keyof typeof PHOTOS];
const DETAILS: Record<string, (string | Uint8Array)[]> = {
  "a place": [CAMERA_LATITUDE, "51,30.43N"],
  "a time": [...CAMERA_TIMES, "2019-07-04"],
  "the phone's name": [`Make ${MARKER}`, `Model ${MARKER}`],
  // Its serial number, the thumbnails, the comments and the rest.
  "another detail": [MARKER],
};

/** Which of the photo's details are in `bytes`. */
const held = (bytes: Uint8Array) => Object.keys(DETAILS).filter((name) => DETAILS[name].some((detail) => Buffer.from(bytes).includes(Buffer.from(detail))));

/**
 * The parts a WebP file is made of. Of the picture itself, which differs from
 * file to file, only the name; of any other part also what it holds, as a hash.
 */
function partsOf(bytes: Uint8Array): string[] {
  const file = Buffer.from(bytes);
  if (file.toString("latin1", 0, 4) !== "RIFF" || file.toString("latin1", 8, 12) !== "WEBP") return ["not a WebP file"];
  const parts: string[] = [];
  let at = 12;
  while (at + 8 <= Math.min(8 + file.readUInt32LE(4), file.length)) {
    const name = file.toString("latin1", at, at + 4);
    const length = file.readUInt32LE(at + 4);
    const content = file.subarray(at + 8, at + 8 + length);
    parts.push(name === "VP8 " ? name : `${name}, ${length} bytes, ${createHash("sha256").update(content).digest("hex").slice(0, 12)}`);
    at += 8 + length + (length % 2);
  }
  // Bytes after the end, or an end that is missing.
  if (at !== file.length) parts.push(`${file.length - at} bytes more than its parts`);
  return parts;
}

/** Added before the page's own scripts: `window.sent` holds each request the page sends with a body. */
const KEEP_SENT = `(() => {
  const own = window.fetch.bind(window);
  window.sent = [];
  window.fetch = async (input, init) => {
    if (init?.body) {
      const body = new Uint8Array(await new Response(init.body).arrayBuffer());
      const { pathname, search } = new URL(typeof input === "string" ? input : (input.url ?? input), location.href);
      window.sent.push({ to: pathname + search, headers: JSON.stringify([...new Headers(init.headers)]), body: btoa(Array.from(body, (byte) => String.fromCharCode(byte)).join("")) });
    }
    return own(input, init);
  };
})()`;

let app: BuiltApp;
let user: SessionUser;
let chrome: Chrome;
/** An empty tab, never on the app: it draws, and says how a picture looks. */
let easel: ChromeTab;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  user = await signIn(await createUserWithData("picture-details"), { secure: true });
  await parkQueuedJobs(user);
  // "Don't analyze" by default, so a save queues no job.
  await sql`insert into public.user_settings (user_id, skip_ai_by_default) values (${user.id}, true) on conflict (user_id) do update set skip_ai_by_default = true`;
  chrome = await launchChrome();
  easel = await chrome.newTab();
}, 120_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  if (user) await deleteUser(user);
  await sql.end();
});

const button = (label: string) => `[...document.querySelectorAll("button")].find((one) => one.textContent.trim() === ${JSON.stringify(label)} && one.checkVisibility())`;
const press = (tab: ChromeTab, found: string) => tab.run(`(${found}.click(), true)`);

/** Puts the photo in the file field that `field` evaluates to. Its name holds the marker too. */
const give = (tab: ChromeTab, field: string, { bytes, type }: Photo) =>
  tab.run(`(() => {
    const photo = new DataTransfer();
    photo.items.add(new File([Uint8Array.from(atob(${JSON.stringify(Buffer.from(bytes).toString("base64"))}), (char) => char.charCodeAt(0))], "${MARKER}.${type.slice(6)}", { type: "${type}" }));
    const field = ${field};
    field.files = photo.files;
    field.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);

async function fromHome(tab: ChromeTab, photo: Photo) {
  await tab.open(`${app.base}/`, { until: `${button("Save")} !== undefined` });
  await press(tab, button("Save"));
  const field = `document.querySelector('dialog[open] input[type="file"]')`;
  await tab.waitFor(`${field} !== null`, "The add sheet did not open");
  await give(tab, field, photo);
  const save = `document.querySelector('dialog[open] button[type="submit"]')`;
  await tab.waitFor(`${save}?.disabled === false`, "The add sheet did not take the photo");
  await press(tab, save);
}

async function fromSharePage(tab: ChromeTab, photo: Photo) {
  await tab.actAsAndroidApp();
  await tab.open(`${app.base}/`);
  await tab.waitFor(`navigator.serviceWorker.getRegistration("/share").then((found) => Boolean(found?.active))`, "The share worker was not registered and active");
  // Chrome's share sheet posts to the share target from the app's own window; a form on the app's page does the same.
  await tab.run(`(() => {
    const form = Object.assign(document.createElement("form"), { id: "shared", method: "post", action: "/share-target", enctype: "multipart/form-data" });
    form.append(Object.assign(document.createElement("input"), { type: "file", name: "file" }));
    document.body.append(form);
  })()`);
  await give(tab, `document.querySelector("#shared input")`, photo);
  await tab.run(`document.getElementById("shared").submit()`);
  await tab.waitFor(`location.pathname === "/share"`, "The share page did not open");
}

async function fromImportPage(tab: ChromeTab, photo: Photo) {
  await tab.open(`${app.base}/import`, { until: `${button("Choose images")} !== undefined` });
  await give(tab, `document.querySelector('main input[type="file"]')`, photo);
  await tab.waitFor(`${button("Import 1 image")} !== undefined`, "The import page did not take the photo");
  await press(tab, button("Import 1 image"));
}

type Sent = { to: string; headers: string; body: string };

/** Waits for the page's request to an address that begins with `address`, and returns what it sent. */
async function sentTo(tab: ChromeTab, address: string): Promise<{ to: string; body: Buffer }> {
  const request = `window.sent?.find(({ to }) => to.startsWith(${JSON.stringify(address)}))`;
  await tab.waitFor(`${request} !== undefined`, `The page sent nothing to ${address}`);
  const { to, body } = (await tab.run(request)) as Sent;
  return { to, body: Buffer.from(body, "base64") };
}

async function storedAt(name: string): Promise<Buffer> {
  const { data, error } = await admin.storage.from("items").download(name);
  if (error) throw new Error(`a stored picture: ${error.message}`);
  return Buffer.from(await data.arrayBuffer());
}

/** A picture that Chrome draws and encodes with no photo in it: red, then blue along its longer side. */
async function drawn({ width, height }: Photo["size"]): Promise<Buffer> {
  const picture = await easel.run(`(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: ${width}, height: ${height} });
    const context = canvas.getContext("2d");
    context.fillStyle = "red";
    context.fillRect(0, 0, ${width}, ${height});
    context.fillStyle = "blue";
    context.fillRect(${width > height ? width / 2 : 0}, ${width > height ? 0 : height / 2}, ${width}, ${height});
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp"));
    return btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
  })()`);
  return Buffer.from(picture as string, "base64");
}

/** How Chrome shows a picture: its size, and the colour near each end of its longer side. */
const looks = (bytes: Uint8Array) =>
  easel.run(`(async () => {
    const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(${JSON.stringify(Buffer.from(bytes).toString("base64"))}), (char) => char.charCodeAt(0))]));
    const { width, height } = picture;
    const context = new OffscreenCanvas(width, height).getContext("2d");
    context.drawImage(picture, 0, 0);
    const colour = (x, y) => { const [red, , blue] = context.getImageData(x, y, 1, 1).data; return red > blue ? "red" : "blue"; };
    const ends = width > height ? [colour(1, height / 2), colour(width - 2, height / 2)] : [colour(width / 2, 1), colour(width / 2, height - 2)];
    return width + " by " + height + ", " + ends.join(" then ");
  })()`);

const about = async (bytes: Uint8Array) => ({ holds: held(bytes), parts: partsOf(bytes), looks: await looks(bytes) });

describe("a photo saved through the app (USE-424)", () => {
  it.each(Object.entries(PHOTOS))("is made up, and holds a place, a time, a phone's name and more: %s", (_kind, { bytes }) => {
    expect(held(bytes)).toEqual(Object.keys(DETAILS));
  });

  it.each<[string, keyof typeof PHOTOS, (tab: ChromeTab, photo: Photo) => Promise<void>]>([
    ["home", "JPEG", fromHome],
    ["the share page", "JPEG", fromSharePage],
    ["the import page", "JPEG", fromImportPage],
    ["the import page", "PNG", fromImportPage],
    ["the import page", "WebP", fromImportPage],
  ])("from %s, a %s: nothing the page sends and nothing stored holds any of them, and it is still the photo", async (_where, kind, save) => {
    const photo = PHOTOS[kind];
    const tab = await chrome.newTab();
    await tab.bringToFront();
    await tab.send("Page.addScriptToEvaluateOnNewDocument", { source: KEEP_SENT });
    await tab.setCookies(app.base, user.jar);
    await save(tab, photo);

    const upload = await sentTo(tab, "/api/capture/upload?id=");
    const id = new URLSearchParams(upload.to.split("?")[1]).get("id")!;
    const small = await sentTo(tab, `/api/items/${id}/small-image`);
    const files = async () => (await sql`select file_path, small_file_path from public.items where id = ${id} and user_id = ${user.id}`)[0];
    await expect.poll(async () => (await files())?.small_file_path, { timeout: 10_000 }).toEqual(expect.any(String));
    const { file_path, small_file_path } = await files();

    // Compared in one go, so that a failure shows every place where something is left.
    const sent = (await tab.run("window.sent")) as Sent[];
    const { width, height } = photo.size;
    const clean = { holds: [], parts: partsOf(await drawn(photo.size)), looks: `${width} by ${height}, red then blue` };
    expect({
      "the picture as the page sends it": await about(upload.body),
      "its small copy as the page sends it": await about(small.body),
      "the picture as it is stored": await about(await openStoredImage(user.id, id, await storedAt(file_path))),
      "its small copy as it is stored": await about(await openStoredSmallImage(user.id, id, await storedAt(small_file_path))),
      "in any request of the page": held(Buffer.concat([...tab.requests().map(({ url }) => Buffer.from(url)), ...sent.flatMap(({ headers, body }) => [Buffer.from(headers), Buffer.from(body, "base64")])])),
    }).toEqual({
      "the picture as the page sends it": clean,
      "its small copy as the page sends it": clean,
      "the picture as it is stored": clean,
      "its small copy as it is stored": clean,
      "in any request of the page": [],
    });
  });
});

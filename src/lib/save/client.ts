import { safeStorageUrl } from "@/lib/items/url";

// How the add box saves, from the browser. It goes through the same two
// endpoints as every other way of saving, so the checks live in one place and
// an image goes straight from the device to storage. Every request carries an
// item id chosen here, which makes a retry harmless: the endpoint answers a
// repeat with the first save.

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

export type TextSave = { id: string; skipAi: boolean } & ({ kind: "link"; url: string } | { kind: "note"; note: string });

export type ImageSave = {
  id: string;
  blob: Blob;
  contentType: "image/webp" | "image/jpeg";
  /** Blank means no note. */
  note: string;
  skipAi: boolean;
};

const CAPTURE_PATH = "/api/capture";
const UPLOAD_PATH = "/api/capture/upload";
const REQUEST_TIMEOUT_MS = 15_000;
// A phone on a slow connection sending a few hundred kilobytes.
const UPLOAD_TIMEOUT_MS = 90_000;

function post(fetcher: Fetcher, path: string, body: unknown): Promise<Response> {
  return fetcher(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

/** 201 is a new item and 200 a repeat of one already saved. Both mean it is saved. */
function saved(response: Response): boolean {
  return response.status === 201 || response.status === 200;
}

/** Save a link or a note. Resolves to whether it is saved; never throws. */
export async function saveText(fetcher: Fetcher, input: TextSave): Promise<boolean> {
  try {
    const body =
      input.kind === "link"
        ? { kind: "link", id: input.id, url: input.url, skipAi: input.skipAi }
        : { kind: "note", id: input.id, note: input.note, skipAi: input.skipAi };
    return saved(await post(fetcher, CAPTURE_PATH, body));
  } catch {
    return false;
  }
}

/**
 * Save an image: reserve, upload straight to storage, confirm. `storageBase`
 * is the storage service this app is configured with; the upload link the
 * server hands back is used only if it points there, so the image bytes can
 * go nowhere else. Resolves to whether the item is saved; never throws.
 */
export async function saveImage(fetcher: Fetcher, input: ImageSave, storageBase: string): Promise<boolean> {
  try {
    const reserved = await post(fetcher, UPLOAD_PATH, { id: input.id, contentType: input.contentType, size: input.blob.size });
    if (reserved.status === 200) {
      const reply = (await reserved.json()) as { upload?: { url?: unknown; method?: unknown } } | null;
      const target = safeStorageUrl(reply?.upload?.url, storageBase);
      if (!target || reply?.upload?.method !== "PUT") return false;
      const uploaded = await fetcher(target, {
        method: "PUT",
        headers: { "content-type": input.contentType },
        body: input.blob,
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
      if (!uploaded.ok) return false;
    } else {
      // 409 with this code: an earlier try already uploaded the file and only
      // the last step was lost. Anything else is a refusal.
      const reply = reserved.status === 409 ? ((await reserved.json()) as { error?: unknown } | null) : null;
      if (reply?.error !== "upload_exists") return false;
    }

    const confirm: Record<string, unknown> = { kind: "image", id: input.id, contentType: input.contentType, skipAi: input.skipAi };
    if (input.note.trim() !== "") confirm.note = input.note;
    return saved(await post(fetcher, CAPTURE_PATH, confirm));
  } catch {
    return false;
  }
}

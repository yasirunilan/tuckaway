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

/**
 * How a save ended. `signed_out`: the session is gone and trying again cannot
 * help. `refused`: the server or storage said no, so the connection is not the
 * problem. `failed`: no usable answer arrived.
 */
export type SaveOutcome = "saved" | "signed_out" | "refused" | "failed";

/** What a reply that is not a success means. 201 is a new item and 200 a repeat of one already saved. */
function outcomeOf(status: number): SaveOutcome {
  if (status === 201 || status === 200) return "saved";
  if (status === 401) return "signed_out";
  return status >= 400 && status < 500 ? "refused" : "failed";
}

/** Save a link or a note. Never throws. */
export async function saveText(fetcher: Fetcher, input: TextSave): Promise<SaveOutcome> {
  try {
    const body =
      input.kind === "link"
        ? { kind: "link", id: input.id, url: input.url, skipAi: input.skipAi }
        : { kind: "note", id: input.id, note: input.note, skipAi: input.skipAi };
    return outcomeOf((await post(fetcher, CAPTURE_PATH, body)).status);
  } catch {
    return "failed";
  }
}

/**
 * Save an image: reserve, upload straight to storage, confirm. `storageBase`
 * is the storage service this app is configured with; the upload link the
 * server hands back is used only if it points there, so the image bytes can
 * go nowhere else. Never throws.
 */
export async function saveImage(fetcher: Fetcher, input: ImageSave, storageBase: string): Promise<SaveOutcome> {
  try {
    const reserved = await post(fetcher, UPLOAD_PATH, { id: input.id, contentType: input.contentType, size: input.blob.size });
    if (reserved.status === 200) {
      const reply = (await reserved.json()) as { upload?: { url?: unknown; method?: unknown } } | null;
      const target = safeStorageUrl(reply?.upload?.url, storageBase);
      if (!target || reply?.upload?.method !== "PUT") return "failed";
      const uploaded = await fetcher(target, {
        method: "PUT",
        headers: { "content-type": input.contentType },
        body: input.blob,
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
      // Storage's own 401 says nothing about the app's session.
      if (!uploaded.ok) return uploaded.status >= 400 && uploaded.status < 500 ? "refused" : "failed";
    } else {
      // 409 with this code: an earlier try already uploaded the file and only
      // the last step was lost. Anything else is the end of this attempt.
      const reply = reserved.status === 409 ? ((await reserved.json()) as { error?: unknown } | null) : null;
      if (reply?.error !== "upload_exists") return outcomeOf(reserved.status);
    }

    const confirm: Record<string, unknown> = { kind: "image", id: input.id, contentType: input.contentType, skipAi: input.skipAi };
    if (input.note.trim() !== "") confirm.note = input.note;
    return outcomeOf((await post(fetcher, CAPTURE_PATH, confirm)).status);
  } catch {
    return "failed";
  }
}

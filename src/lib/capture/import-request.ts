// The import's mark on its requests (USE-194, decision 203). The app's
// screenshot import sends it on both requests of each image, the upload and
// the save, and the capture endpoints count a session's marked request
// against the import's part of the minute (`importCaptureLimit`), so other
// saves keep room. It only ever lowers its own request's number: a request
// without it is counted with the whole minute, as every request was before.
// It carries no id and nothing from the item, and goes no further than the
// endpoint, which turns it into one of two numbers.
//
// The browser's save client imports this too, so nothing server-only here.

/** The header that marks a request as the import's. */
export const IMPORT_REQUEST_HEADER = "x-tuckaway-import";

/** Exactly "1" marks a request; anything else, or nothing, is an ordinary save. */
export function isImportRequest(request: Request): boolean {
  return request.headers.get(IMPORT_REQUEST_HEADER) === "1";
}

// Storage answers "not found" with the status inside the error body, and
// depending on its version with or without the matching HTTP status. It says
// the same 404 when the bucket itself is missing, which is a broken
// deployment and not a missing file. So the answer is read by its error
// code where storage sends one (`NoSuchKey`), and otherwise by a 404 whose
// message names the object. An answer that is not recognised is not "not
// found": each caller treats it as a storage failure.
export function isObjectNotFound(error: unknown): boolean {
  const { status, statusCode, message, code } = (error ?? {}) as { status?: unknown; statusCode?: unknown; message?: unknown; code?: unknown };
  if (typeof code === "string" && code) return code === "NoSuchKey";
  const text = typeof message === "string" ? message.toLowerCase() : "";
  return (status === 404 || String(statusCode) === "404") && text.includes("object") && !text.includes("bucket");
}

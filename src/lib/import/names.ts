// A file name is chosen by whoever made the file, so it is untrusted text
// (docs/DESIGN.md, "File names are untrusted"). It is drawn only as a text
// node inside <bdi>, and for display only, every control character (C0 and
// C1) and every direction formatting character becomes U+FFFD, so a name
// cannot reorder or hide the text around it. The device's record keeps the
// name unchanged, for matching; it is never sent anywhere.

// C0, DEL and C1; LRM, RLM, ALM; the embeddings and overrides; the isolates.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f‎‏؜‪-‮⁦-⁩]/g;

export function displayName(name: string): string {
  return name.replace(HIDDEN, "�");
}

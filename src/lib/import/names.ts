// A file name is chosen by whoever made the file, so it is untrusted text
// (docs/DESIGN.md, "File names are untrusted"). It is drawn only as a text
// node inside <bdi>, and for display only, every control character (C0 and
// C1) and every direction formatting character becomes U+FFFD, so a name
// cannot reorder or hide the text around it. The device's record keeps the
// name unchanged, for matching; it is never sent anywhere.

// C0, DEL and C1; the zero-width characters and the marks (U+200B to U+200F);
// ALM; the line and paragraph separators; the embeddings and overrides; the
// isolates; and the zero-width no-break space. An emoji joined with U+200D
// shows as its parts with U+FFFD between them: a name is for telling files
// apart, not for its pictures.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u061c\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;

export function displayName(name: string): string {
  return name.replace(HIDDEN, "�");
}

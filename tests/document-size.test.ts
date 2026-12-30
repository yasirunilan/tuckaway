import { statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// The project's front page on GitHub shows only the first 500 KiB (512,000
// bytes) of the README. Ours had grown past that, so its last sections were
// missing there, and the upgrade notes got a document of their own (USE-415).
// GitHub shows our longer documents whole on their own pages, so for the notes
// the number is only a length to keep to. Both grow with every version: this
// fails while there is still room to move something.
const MOST_BYTES = 480_000;

const DOCUMENTS = [
  { file: "README.md", move: "move a long section to a document of its own under docs/, and leave its heading and a link in its place" },
  { file: "docs/UPGRADE_NOTES.md", move: "move the oldest notes to a second document under docs/, and link to it at the end of this one" },
];

describe("how long the README and the upgrade notes may be", () => {
  it.each(DOCUMENTS)("$file is at most 480,000 bytes", ({ file, move }) => {
    const { size } = statSync(path.join(process.cwd(), file));
    expect(size).toBeGreaterThan(0);
    expect(size, `${file} is ${size.toLocaleString("en")} bytes. The project's front page on GitHub shows only the first 512,000 bytes of the README, and the upgrade notes keep to the same length: ${move}.`).toBeLessThanOrEqual(MOST_BYTES);
  });
});

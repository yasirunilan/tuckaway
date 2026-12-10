import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { CHAR_TABLE_DIGEST } from "../src/lib/search/words/char-table";
import { CHAR_TABLE_CHECK_SQL } from "./char-table-sql.mjs";

describe("the hosted check of the character tables (USE-135)", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

  it("is in the README exactly as the tests run it", () => {
    // Health check 22 indents the query by four spaces inside a list item.
    const indented = CHAR_TABLE_CHECK_SQL.split("\n")
      .map((line) => (line ? `    ${line}` : line))
      .join("\n");
    expect(readme).toContain(indented);
  });

  it("gives the owner the fingerprint the local stack has", () => {
    expect(readme).toContain(`the fingerprint \`${CHAR_TABLE_DIGEST}\``);
  });

  it("only reads", () => {
    expect(CHAR_TABLE_CHECK_SQL).not.toMatch(/\b(insert|update|delete|create|drop|alter|grant|truncate)\b/i);
    expect(CHAR_TABLE_CHECK_SQL).not.toMatch(/\b(public|private|auth|storage)\./);
  });
});

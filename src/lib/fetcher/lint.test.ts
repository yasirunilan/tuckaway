import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// The fetcher is the only code allowed to open a connection to an address
// someone else chose. The lint rule is what holds that line, so it is tested.
describe("the network import rule", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const eslint = new ESLint({ cwd: root });

  async function restricted(source: string, file: string): Promise<string[]> {
    const [result] = await eslint.lintText(source, { filePath: `${root}${file}` });
    return result.messages.filter((message) => message.ruleId === "no-restricted-imports").map((message) => message.message);
  }

  it.each([
    "node:http", "http", "node:https", "https", "node:http2", "http2", "node:net", "net",
    "node:tls", "tls", "node:dns", "dns", "node:dns/promises", "dns/promises", "node:dgram", "dgram", "undici",
  ])("refuses an import of %s outside the fetcher", async (module) => {
    const source = `import * as lib from "${module}";\nexport default lib;\n`;
    expect(await restricted(source, "src/lib/example.ts")).toHaveLength(1);
    expect(await restricted(source, "src/app/api/example/route.ts")).toHaveLength(1);
  }, 60_000);

  it("allows the same import inside the fetcher", async () => {
    const source = 'import http from "node:http";\nexport default http;\n';
    expect(await restricted(source, "src/lib/fetcher/example.ts")).toEqual([]);
  }, 60_000);

  it("leaves other imports alone", async () => {
    const source = 'import { gzipSync } from "node:zlib";\nexport default gzipSync;\n';
    expect(await restricted(source, "src/lib/example.ts")).toEqual([]);
  }, 60_000);
});

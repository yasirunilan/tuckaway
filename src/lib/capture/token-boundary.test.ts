import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

// A capture token can add items and do nothing else (threat 14). One half of
// that is here: only the capture endpoints can accept a token at all, because
// only the capture code may load the two modules that read one. Lint refuses
// a static import of them by name; the scan below also catches `import()`,
// `require()` and any other mention of those names. Neither sees a path with
// a `./` in the middle or a file that reaches them through `deps.ts`:
// `token-reach.test.ts` follows the imports and covers both.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ALLOWED = ["src/lib/capture/", "src/app/api/capture/"];
const TOKEN_MODULES = /capture\/(token-context|authenticate)\b|["'`]\.\/(token-context|authenticate)["'`.]/;

function sources(): string[] {
  return readdirSync(path.join(root, "src"), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx|mts|js|mjs)$/.test(entry.name))
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
}

describe("the modules that accept a capture token", () => {
  it("are loaded by the capture code", () => {
    const users = sources().filter((file) => TOKEN_MODULES.test(readFileSync(path.join(root, file), "utf8")));
    // Without this, a scan that matched nothing would pass the test below.
    expect(users).toEqual(expect.arrayContaining(["src/lib/capture/deps.ts"]));
  });

  it("are not mentioned by any file outside src/lib/capture/ and src/app/api/capture/", () => {
    // Test files are left out: they are not part of the app, and the test of
    // the service-key lint rule has to name one of the two modules.
    const outside = sources()
      .filter((file) => !ALLOWED.some((directory) => file.startsWith(directory)) && !/\.test\.tsx?$/.test(file))
      .filter((file) => TOKEN_MODULES.test(readFileSync(path.join(root, file), "utf8")));
    expect(outside).toEqual([]);
  });

  it("are reached by the two capture routes only", () => {
    // `deps.ts` is what wires the token path in. Every route that loads it can
    // be called with a token, so there must be exactly two.
    const routes = sources()
      .filter((file) => file.startsWith("src/app/"))
      .filter((file) => /lib\/capture\/(deps|authenticate|token-context)\b/.test(readFileSync(path.join(root, file), "utf8")));
    expect(routes.sort()).toEqual(["src/app/api/capture/route.ts", "src/app/api/capture/upload/route.ts"]);
  });
});

describe("the lint rule for those modules", () => {
  const RULE = "no-restricted-imports";
  let eslint: ESLint;

  beforeAll(() => {
    eslint = new ESLint({ cwd: root });
  });

  async function violations(file: string, source: string): Promise<string[]> {
    const [result] = await eslint.lintText(source, { filePath: path.join(root, file) });
    expect(result.messages.filter((message) => message.fatal)).toEqual([]);
    return result.messages.filter((message) => message.ruleId === RULE).map((message) => message.message);
  }

  // The first case starts ESLint, which a busy machine stretched past the
  // five seconds a test then had (USE-158).
  it.each([
    ["a page", "src/app/(app)/page.tsx", `import { openTokenContext } from "@/lib/capture/token-context";\nexport default openTokenContext;`],
    ["another endpoint", "src/app/api/items/route.ts", `import { authenticate } from "@/lib/capture/authenticate";\nexport const GET = authenticate;`],
    ["the worker", "src/lib/worker/run.ts", `import { openTokenContext } from "../capture/token-context";\nexport const x = openTokenContext;`],
    ["the worker route, with an extension", "src/app/api/worker/run/route.ts", `import { authenticate } from "@/lib/capture/authenticate.ts";\nexport const x = authenticate;`],
    ["the token management code", "src/lib/tokens/manage.ts", `import { openTokenContext } from "@/lib/capture/token-context";\nexport const x = openTokenContext;`],
    ["the page fetcher", "src/lib/fetcher/index.ts", `import { authenticate } from "../capture/authenticate";\nexport const x = authenticate;`],
  ])("refuses an import from %s", async (_name, file, source) => {
    const found = await violations(file, source);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("Only the capture endpoints accept a capture token");
  }, 60_000);

  it.each([
    ["the capture wiring", "src/lib/capture/deps.ts", `import { authenticate } from "./authenticate";\nimport { openTokenContext } from "./token-context";\nexport const x = [authenticate, openTokenContext];`],
    ["a capture route", "src/app/api/capture/route.ts", `import { authenticate } from "@/lib/capture/authenticate";\nexport const x = authenticate;`],
    ["a module that is not one of the two", "src/app/(app)/page.tsx", `import { parseCapture } from "@/lib/capture/schema";\nexport default parseCapture;`],
  ])("allows %s", async (_name, file, source) => {
    expect(await violations(file, source)).toEqual([]);
  });

  // Adding the token rule must not have switched the network rule off anywhere.
  it.each(["src/app/(app)/page.tsx", "src/lib/capture/deps.ts", "src/lib/tokens/manage.ts", "src/lib/worker/run.ts"])(
    "still refuses Node's network modules in %s",
    async (file) => {
      const found = await violations(file, `import http from "node:http";\nexport const x = http;`);
      expect(found).toHaveLength(1);
      expect(found[0]).toContain("Only src/lib/fetcher may use Node's network modules");
    },
  );
});

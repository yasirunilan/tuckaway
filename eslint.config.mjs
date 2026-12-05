import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

import tuckaway from "./eslint-rules/service-client-import.mjs";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
  {
    // The service key bypasses the per-user access rules (CLAUDE.md, rule 2).
    // Only worker code may load the module that reads it. The rule resolves
    // each specifier to a file, so it holds for every way of writing the
    // import; see eslint-rules/service-client-import.mjs for what it covers.
    files: ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
    plugins: { tuckaway },
    rules: { "tuckaway/service-client-import": "error" },
  },
]);

export default eslintConfig;

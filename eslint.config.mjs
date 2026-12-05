import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

import tuckaway from "./eslint-rules/service-client-import.mjs";

// Modules that can open a connection to an arbitrary address.
const NETWORK_MODULES = ["http", "https", "http2", "net", "tls", "dns", "dgram"];

const NETWORK_MESSAGE =
  "Only src/lib/fetcher may use Node's network modules. Call fetchPage from @/lib/fetcher.";
// The same modules as a module name written in the source: "node:http",
// "dns/promises", "undici" and so on.
const NETWORK_SOURCE = `/^((node:)?(${NETWORK_MODULES.join("|")})|undici)(\\u002F.*)?$/`;

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // The safe page fetcher is the only code allowed to call an address that
    // a user or a page chose (threat 16 in docs/THREAT_MODEL.md). These rules
    // catch a module named in the source. They cannot catch a name built at
    // run time, or a call to the global fetch: those are review rules.
    files: ["src/**"],
    ignores: ["src/lib/fetcher/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: `ImportExpression[source.value=${NETWORK_SOURCE}]`, message: NETWORK_MESSAGE },
        {
          selector: `ImportExpression[source.type='TemplateLiteral'][source.quasis.0.value.cooked=${NETWORK_SOURCE}]`,
          message: NETWORK_MESSAGE,
        },
        {
          selector: `CallExpression[callee.name='require'][arguments.0.value=${NETWORK_SOURCE}]`,
          message: NETWORK_MESSAGE,
        },
        {
          // process.getBuiltinModule("node:http") loads a module with no import at all.
          selector: "CallExpression[callee.property.name='getBuiltinModule']",
          message: NETWORK_MESSAGE,
        },
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: ["module", "node:module"].map((name) => ({
            name,
            // createRequire builds a require() that the rule above cannot see.
            importNames: ["createRequire", "default"],
            message: "createRequire can load Node's network modules unseen. Use a static import.",
          })),
          patterns: [
            {
              group: [
                ...NETWORK_MODULES.flatMap((name) => [name, `${name}/*`, `node:${name}`, `node:${name}/*`]),
                "undici",
                "undici/*",
              ],
              message: NETWORK_MESSAGE,
            },
          ],
        },
      ],
    },
  },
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

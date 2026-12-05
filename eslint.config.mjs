import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Modules that can open a connection to an arbitrary address.
const NETWORK_MODULES = ["http", "https", "http2", "net", "tls", "dns", "dgram"];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // The safe page fetcher is the only code allowed to call an address that
    // a user or a page chose (threat 16 in docs/THREAT_MODEL.md).
    files: ["src/**"],
    ignores: ["src/lib/fetcher/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                ...NETWORK_MODULES.flatMap((name) => [name, `${name}/*`, `node:${name}`, `node:${name}/*`]),
                "undici",
                "undici/*",
              ],
              message: "Only src/lib/fetcher may open network connections. Call fetchPage from @/lib/fetcher.",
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
]);

export default eslintConfig;

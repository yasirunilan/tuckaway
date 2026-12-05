import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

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
    // Only worker code may reach the module that reads it.
    files: ["**/*.{ts,tsx,mts,js,mjs}"],
    ignores: ["src/lib/worker/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/lib/supabase/service", "**/supabase/service", "**/supabase/service.*"],
              message: "The service-key client may be imported only from src/lib/worker/.",
            },
          ],
        },
      ],
    },
  },
]);

export default eslintConfig;

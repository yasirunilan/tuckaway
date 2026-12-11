import path from "node:path";

import { resolveSpecifier, staticString, toPosix } from "./service-client-import.mjs";

// The content main key is read in one place, src/lib/crypto/main-key.ts
// (USE-134, threat 209). This rule refuses, in every file outside tests/:
//
//   * the names of its settings, CONTENT_KEY and anything that starts with it
//     such as CONTENT_KEY_CHECK, written as a name, a string or a template
//     part: `process.env.CONTENT_KEY`, `process.env["CONTENT_KEY"]`,
//     `env[`CONTENT_KEY`]`, `const { CONTENT_KEY } = process.env`. A string
//     is refused only when it is the name and nothing else, so a message
//     that mentions the setting is not. Files outside src/ count too:
//     next.config.ts can hand a value to every browser script through `env`;
//
// and, everywhere in the repository:
//
//   * loading src/lib/crypto/main-key from outside src/lib/crypto/, however
//     the path is written (it is resolved to a file, as the service-key rule
//     does), and re-exporting it from anywhere;
//   * under src/ outside src/lib/crypto/, `import()` or `require()` of a name
//     the rule cannot resolve, which could be the module.
//
// The names may be written in the reader and its own test, in the owner's
// script that makes the key and its test, and in scripts/check-live.mjs,
// which searches public files for the key's value. tests/ is not covered: the
// test set-up gives every test a made-up key (tests/content-key-env.ts).
//
// It is a first notice, like the network rules in eslint.config.mjs, and
// cannot see a name built at run time ("CONTENT" + "_KEY", a template with
// the name split around a hole), code run from a string, `process.env` read
// whole and searched, or a loader under another name. Review covers those.

const NAME = /^CONTENT_KEY[A-Z0-9_]*$/;
const MAIN_KEY = "src/lib/crypto/main-key";
const CRYPTO_DIRECTORY = "src/lib/crypto/";
const TESTS_DIRECTORY = "tests/";
// Adding a file here gives it the main key. It needs an architect's plan.
const NAME_FILES = new Set([
  "src/lib/crypto/main-key.ts",
  "src/lib/crypto/main-key.test.ts",
  "scripts/content-key.mjs",
  "scripts/content-key.test.ts",
  "scripts/check-live.mjs",
]);

const isRequireCall = (node) =>
  (node.callee.type === "Identifier" && node.callee.name === "require") ||
  (node.callee.type === "MemberExpression" && !node.callee.computed && node.callee.property.type === "Identifier" && node.callee.property.name === "require");

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Keep the content main key's settings and its reader, src/lib/crypto/main-key, inside src/lib/crypto/.",
    },
    schema: [],
    messages: {
      name: "Only src/lib/crypto/main-key.ts reads the content main key's settings (CONTENT_KEY, CONTENT_KEY_CHECK). Use an account's key from @/lib/crypto.",
      import: "src/lib/crypto/main-key may be loaded only inside src/lib/crypto/. Use @/lib/crypto.",
      reexport: "src/lib/crypto/main-key must not be re-exported.",
      computed: "A module name this rule cannot read is not allowed here: it could load src/lib/crypto/main-key unseen.",
    },
  },
  create(context) {
    const root = context.cwd;
    const file = toPosix(path.relative(root, context.filename));
    const fileDirectory = path.dirname(context.filename);
    const insideCrypto = file.startsWith(CRYPTO_DIRECTORY);
    const namesChecked = !file.startsWith(TESTS_DIRECTORY) && !NAME_FILES.has(file);
    const computedChecked = file.startsWith("src/") && !insideCrypto;
    const reported = new Set();

    function name(node, value) {
      if (!namesChecked || typeof value !== "string" || !NAME.test(value)) return;
      // A shorthand `{ CONTENT_KEY }` is two nodes at one place: one report.
      const at = node.range.join(":");
      if (reported.has(at)) return;
      reported.add(at);
      context.report({ node, messageId: "name" });
    }

    function load(node, sourceNode, { reexport = false, dynamic = false } = {}) {
      const specifier = staticString(sourceNode);
      if (specifier === null) {
        if (dynamic && computedChecked) context.report({ node, messageId: "computed" });
        return;
      }
      if (resolveSpecifier(specifier, fileDirectory, root) !== MAIN_KEY) return;
      if (reexport) context.report({ node, messageId: "reexport" });
      else if (!insideCrypto) context.report({ node, messageId: "import" });
    }

    return {
      Identifier: (node) => name(node, node.name),
      Literal: (node) => name(node, node.value),
      TemplateElement: (node) => name(node, node.value.cooked),
      ImportDeclaration: (node) => load(node, node.source),
      ExportNamedDeclaration: (node) => node.source && load(node, node.source, { reexport: true }),
      ExportAllDeclaration: (node) => load(node, node.source, { reexport: true }),
      ImportExpression: (node) => load(node, node.source, { dynamic: true }),
      CallExpression(node) {
        if (isRequireCall(node) && node.arguments.length > 0) load(node, node.arguments[0], { dynamic: true });
      },
      TSImportEqualsDeclaration(node) {
        if (node.moduleReference.type === "TSExternalModuleReference") load(node, node.moduleReference.expression);
      },
      TSImportType: (node) => load(node, node.source ?? node.argument?.literal ?? node.argument),
    };
  },
};

export default rule;

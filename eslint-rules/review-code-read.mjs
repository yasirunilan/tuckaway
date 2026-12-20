import path from "node:path";

import { resolveSpecifier, staticString, toPosix } from "./service-client-import.mjs";

// The review code (USE-110, threat 260) signs in to the review account, so it
// is read in one place, src/lib/auth/review-settings.ts. This rule refuses:
//
//   * in every file outside tests/, the name of its setting,
//     REVIEW_ACCOUNT_CODE, written as a name, a string or a template part:
//     `process.env.REVIEW_ACCOUNT_CODE`, `process.env["REVIEW_ACCOUNT_CODE"]`,
//     `const { REVIEW_ACCOUNT_CODE } = process.env`. A string is refused only
//     when it is the name and nothing else, so a message that mentions the
//     setting is not. Files outside src/ count too: next.config.ts could hand
//     a value to every browser script through `env`;
//   * everywhere, loading src/lib/auth/review-settings, however the path is
//     written (it is resolved to a file, as the service-key rule does), from
//     any file but the code check (src/lib/auth/review-code.ts), which only
//     compares the code with what was typed, next.config.ts, which stops a
//     build and a start whose settings aren't usable, and the settings
//     module's own test; and re-exporting it from anywhere (`export … from`).
//
// The name may be written in the settings module, in its own test and in the
// code check's test, which make up their values at run time. tests/ is not
// covered: the built app's tests give the server made-up values.
//
// It is a first notice, like ./content-key-read.mjs, and cannot see a name
// built at run time ("REVIEW_ACCOUNT" + "_CODE"), code run from a string,
// `process.env` read whole and searched, or what an allowed file hands on
// through its own exports. Review covers those, and checks that nothing the
// code check exports returns the code. Module names computed at run time are
// refused under src/ by the service-key rule (./service-client-import.mjs).

// Built from parts, so this file does not name it.
const NAME = ["REVIEW", "ACCOUNT", "CODE"].join("_");
const SETTINGS_MODULE = "src/lib/auth/review-settings";
const TESTS_DIRECTORY = "tests/";
// Adding a file to either list gives it the review code. It needs an architect's plan.
const NAME_FILES = new Set(["src/lib/auth/review-settings.ts", "src/lib/auth/review-settings.test.ts", "src/lib/auth/review-code.test.ts"]);
const LOADERS = new Set(["src/lib/auth/review-code.ts", "next.config.ts", "src/lib/auth/review-settings.test.ts"]);

const isRequireCall = (node) =>
  (node.callee.type === "Identifier" && node.callee.name === "require") ||
  (node.callee.type === "MemberExpression" && !node.callee.computed && node.callee.property.type === "Identifier" && node.callee.property.name === "require");

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Keep the review code's setting inside src/lib/auth/review-settings.ts, and that module's loaders to the code check and next.config.ts.",
    },
    schema: [],
    messages: {
      name: "Only src/lib/auth/review-settings.ts reads the review code's setting (REVIEW_ACCOUNT_CODE). Ask src/lib/auth/review-code.ts whether a sign-in is the review pair, or whether the review sign-in is on.",
      import: "src/lib/auth/review-settings may be loaded only by src/lib/auth/review-code.ts and next.config.ts. Use src/lib/auth/review-code.ts.",
      reexport: "src/lib/auth/review-settings must not be re-exported.",
    },
  },
  create(context) {
    const root = context.cwd;
    const file = toPosix(path.relative(root, context.filename));
    const fileDirectory = path.dirname(context.filename);
    const namesChecked = !file.startsWith(TESTS_DIRECTORY) && !NAME_FILES.has(file);
    const reported = new Set();

    function name(node, value) {
      if (!namesChecked || value !== NAME) return;
      // A shorthand `{ REVIEW_ACCOUNT_CODE }` is two nodes at one place: one report.
      const at = node.range.join(":");
      if (reported.has(at)) return;
      reported.add(at);
      context.report({ node, messageId: "name" });
    }

    function load(node, sourceNode, { reexport = false } = {}) {
      const specifier = staticString(sourceNode);
      if (specifier === null || resolveSpecifier(specifier, fileDirectory, root) !== SETTINGS_MODULE) return;
      if (reexport) context.report({ node, messageId: "reexport" });
      else if (!LOADERS.has(file)) context.report({ node, messageId: "import" });
    }

    return {
      Identifier: (node) => name(node, node.name),
      Literal: (node) => name(node, node.value),
      TemplateElement: (node) => name(node, node.value.cooked),
      ImportDeclaration: (node) => load(node, node.source),
      ExportNamedDeclaration: (node) => node.source && load(node, node.source, { reexport: true }),
      ExportAllDeclaration: (node) => load(node, node.source, { reexport: true }),
      ImportExpression: (node) => load(node, node.source),
      CallExpression(node) {
        if (isRequireCall(node) && node.arguments.length > 0) load(node, node.arguments[0]);
      },
      TSImportEqualsDeclaration(node) {
        if (node.moduleReference.type !== "TSExternalModuleReference") return;
        const exported = node.parent?.type === "ExportNamedDeclaration" || node.isExport === true;
        load(node, node.moduleReference.expression, { reexport: exported });
      },
      TSImportType: (node) => load(node, node.source ?? node.argument?.literal ?? node.argument),
    };
  },
};

export default rule;

import path from "node:path";

import { resolveSpecifier, staticString, toPosix } from "./service-client-import.mjs";

// The content main key is read in one place, src/lib/crypto/main-key.ts
// (USE-134, threat 209). This rule refuses, in every file outside tests/:
//
//   * the names of its settings, CONTENT_KEY and anything that starts with it
//     such as CONTENT_KEY_CHECK, and CONTENT_KEY_NEXT and CONTENT_KEY_NEXT_CHECK
//     while the main key is replaced (USE-142), written as a name, a string or
//     a template part: `process.env.CONTENT_KEY`, `process.env["CONTENT_KEY"]`,
//     `env[`CONTENT_KEY`]`, `const { CONTENT_KEY } = process.env`. A string
//     is refused only when it is the name and nothing else, so a message
//     that mentions the setting is not. Files outside src/ count too:
//     next.config.ts can hand a value to every browser script through `env`,
//     and the other files at the top run with the build's settings;
//
// and, everywhere in the repository:
//
//   * loading src/lib/crypto/main-key from outside src/lib/crypto/, however
//     the path is written (it is resolved to a file, as the service-key rule
//     does), and re-exporting it from anywhere (`export … from`);
//   * loading it with `import()` or `require()` anywhere but its own test,
//     which needs a fresh module for each test (USE-153). Every other load is
//     then a static import, which the next point can follow;
//   * handing on what a static import of it gives (USE-153). Each name such an
//     import binds, named, default, a namespace or `import x = require(…)`,
//     may only be called on the spot, as `readMainKey()` or, for a namespace,
//     `ns.readMainKey()`, or used as a type, `typeof readMainKey` in a type
//     included. Exporting it in any form (`export { x }`, `export default x`,
//     `export = x`, `export import x = require(…)`) is refused as a
//     re-export, and any other use (assigned, a property's value, an
//     argument, returned, a namespace's member not called) as passing it on;
//   * anywhere under src/, src/lib/crypto/ included (USE-160), `import()` or
//     `require()` of a name the rule cannot resolve, which could be the
//     module: inside src/lib/crypto/ it would load the reader unseen, and hand
//     it out as a function that loads whatever it is given.
//
// The names may be written in the reader and its own test, in the owner's
// script that makes the key and its test, in scripts/check-live.mjs, which
// searches public files for the key's value, and in the restore tool and its
// test, which read the owner's key file (USE-47). tests/ is not covered: the
// test set-up gives every test a made-up key (tests/content-key-env.ts).
//
// It is a first notice, like the network rules in eslint.config.mjs, and
// cannot see a name built at run time ("CONTENT" + "_KEY", a template with
// the name split around a hole), code run from a string, `process.env` read
// whole and searched, or a loader under another name. Nor can it see what a
// call returns: a function in src/lib/crypto/ that returns what the reader
// returns hands out the main key. Review covers those, and checks that no
// export of src/lib/crypto/ returns a MainKey.

const NAME = /^CONTENT_KEY[A-Z0-9_]*$/;
const MAIN_KEY = "src/lib/crypto/main-key";
const CRYPTO_DIRECTORY = "src/lib/crypto/";
const TESTS_DIRECTORY = "tests/";
// The one file that may load the reader with import(): it starts each test
// with a fresh module, so the codes already logged start afresh.
const OWN_TEST = "src/lib/crypto/main-key.test.ts";
// Adding a file here gives it the main key. It needs an architect's plan.
const NAME_FILES = new Set([
  "src/lib/crypto/main-key.ts",
  "src/lib/crypto/main-key.test.ts",
  "scripts/content-key.mjs",
  "scripts/content-key.test.ts",
  "scripts/check-live.mjs",
  // The restore tool reads the owner's key file for the main-key check (USE-47).
  "scripts/backup-restore.mjs",
  "scripts/backup-restore.test.ts",
]);

const isRequireCall = (node) =>
  (node.callee.type === "Identifier" && node.callee.name === "require") ||
  (node.callee.type === "MemberExpression" && !node.callee.computed && node.callee.property.type === "Identifier" && node.callee.property.name === "require");

// Whether the node is the function of a call, as in `node(...)` or `node?.(...)`.
const isCalled = (node) => node.parent?.type === "CallExpression" && node.parent.callee === node;

// The name exported, in any form: `export { x }`, `export { x as y }`,
// `export type { x }`, `export default x`, `export = x`.
const isExported = (identifier) => {
  const parent = identifier.parent;
  return (
    (parent?.type === "ExportSpecifier" && parent.local === identifier) ||
    (parent?.type === "ExportDefaultDeclaration" && parent.declaration === identifier) ||
    (parent?.type === "TSExportAssignment" && parent.expression === identifier)
  );
};

// `typeof x` in a type, `typeof ns.x` included. typescript-eslint records the
// name there as a value reference, though nothing of it runs.
const inTypeQuery = (identifier) => {
  let node = identifier;
  while (node.parent?.type === "TSQualifiedName") node = node.parent;
  return node.parent?.type === "TSTypeQuery";
};

// `ns.x()` or `ns["x"]()`: a namespace's member, called on the spot.
const isCalledMember = (identifier) => {
  const member = identifier.parent;
  return member?.type === "MemberExpression" && member.object === identifier && (!member.computed || staticString(member.property) !== null) && isCalled(member);
};

// A name that stands for the whole module: `import * as ns` or `import ns = require(…)`.
const isNamespace = (variable) => variable.defs.some((def) => def.node.type === "ImportNamespaceSpecifier" || def.node.type === "TSImportEqualsDeclaration");

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Keep the content main key's settings and its reader, src/lib/crypto/main-key, inside src/lib/crypto/.",
    },
    schema: [],
    messages: {
      name: "Only src/lib/crypto/main-key.ts reads the content main key's settings (CONTENT_KEY, CONTENT_KEY_CHECK, CONTENT_KEY_NEXT, CONTENT_KEY_NEXT_CHECK). Use an account's key from @/lib/crypto.",
      import: "src/lib/crypto/main-key may be loaded only inside src/lib/crypto/. Use @/lib/crypto.",
      reexport: "src/lib/crypto/main-key, and what it gives, must not be exported or re-exported.",
      passed: "What src/lib/crypto/main-key gives may only be called where it is loaded: it cannot be exported, stored or passed on.",
      dynamic: "Load src/lib/crypto/main-key with a static import, which this rule can follow. import() and require() of it are for its own test only.",
      computed: "A module name this rule cannot read is not allowed here: it could load src/lib/crypto/main-key unseen.",
    },
  },
  create(context) {
    const root = context.cwd;
    const file = toPosix(path.relative(root, context.filename));
    const fileDirectory = path.dirname(context.filename);
    const insideCrypto = file.startsWith(CRYPTO_DIRECTORY);
    const namesChecked = !file.startsWith(TESTS_DIRECTORY) && !NAME_FILES.has(file);
    const computedChecked = file.startsWith("src/");
    const reported = new Set();

    function name(node, value) {
      if (!namesChecked || typeof value !== "string" || !NAME.test(value)) return;
      // A shorthand `{ CONTENT_KEY }` is two nodes at one place: one report.
      const at = node.range.join(":");
      if (reported.has(at)) return;
      reported.add(at);
      context.report({ node, messageId: "name" });
    }

    /** Reports a load of the reader where it is not allowed. Returns whether `sourceNode` names the reader. */
    function load(node, sourceNode, { reexport = false, dynamic = false } = {}) {
      const specifier = staticString(sourceNode);
      if (specifier === null) {
        if (dynamic && computedChecked) context.report({ node, messageId: "computed" });
        return false;
      }
      if (resolveSpecifier(specifier, fileDirectory, root) !== MAIN_KEY) return false;
      if (reexport) context.report({ node, messageId: "reexport" });
      else if (!insideCrypto) context.report({ node, messageId: "import" });
      else if (dynamic && file !== OWN_TEST) context.report({ node, messageId: "dynamic" });
      return true;
    }

    /** Each use of a name the reader's import binds: called on the spot, a type, or refused. */
    function follow(declaration) {
      for (const variable of context.sourceCode.getDeclaredVariables(declaration)) {
        const namespace = isNamespace(variable);
        for (const { identifier, isValueReference } of variable.references) {
          if (isExported(identifier)) context.report({ node: identifier, messageId: "reexport" });
          // A type carries nothing at run time: `MainKey` as a parameter's type, `typeof readMainKey`.
          else if (isValueReference === false || inTypeQuery(identifier)) continue;
          else if (!isCalled(identifier) && !(namespace && isCalledMember(identifier))) context.report({ node: identifier, messageId: "passed" });
        }
      }
    }

    return {
      Identifier: (node) => name(node, node.name),
      Literal: (node) => name(node, node.value),
      TemplateElement: (node) => name(node, node.value.cooked),
      ImportDeclaration(node) {
        if (load(node, node.source)) follow(node);
      },
      ExportNamedDeclaration: (node) => node.source && load(node, node.source, { reexport: true }),
      ExportAllDeclaration: (node) => load(node, node.source, { reexport: true }),
      ImportExpression: (node) => load(node, node.source, { dynamic: true }),
      CallExpression(node) {
        if (isRequireCall(node) && node.arguments.length > 0) load(node, node.arguments[0], { dynamic: true });
      },
      TSImportEqualsDeclaration(node) {
        if (node.moduleReference.type !== "TSExternalModuleReference") return;
        // `export import x = require(…)`: typescript-eslint 8 wraps the declaration in an export.
        const exported = node.parent?.type === "ExportNamedDeclaration" || node.isExport === true;
        if (load(node, node.moduleReference.expression, { reexport: exported })) follow(node);
      },
      TSImportType: (node) => load(node, node.source ?? node.argument?.literal ?? node.argument),
    };
  },
};

export default rule;

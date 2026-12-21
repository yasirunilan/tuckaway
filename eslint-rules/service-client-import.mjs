import path from "node:path";

// The service key bypasses the per-user access rules (CLAUDE.md, rule 2), and
// `src/lib/supabase/service.ts` is the one module that reads it. This rule
// lets only worker code, the two capture-token modules, the sign-up module,
// the image-read module, the review sign-in module and the module's own test
// file load that module.
//
// It resolves every module specifier to a file path before comparing, so the
// spelling does not matter: "@/lib/supabase/service", "./service",
// "../supabase/service.ts" and so on all name the same file.
//
// The module is matched ignoring case, because macOS and Windows open
// "./Service" as the same file. The allowed files are matched exactly, so a
// file under "src/lib/Worker/" is not allowed: the rule fails closed.
//
// It checks: import declarations, `export ... from`, `import()`, `require()`
// and any `X.require()` such as `module.require()`, `import x = require()` and
// `import("...")` types. A specifier that is computed at run time cannot be
// resolved here, so `import()` and `require()` with anything but a plain
// string are rejected everywhere under src/ outside the allowed files. So is
// `require` or `X.require` used other than by a plain call, because the call
// it leads to cannot be followed: taken as a value (`const r = require`,
// `const r = module.require`), destructured (`const { require: r } = module`),
// bound or called through `.call` or `.apply`, or handed to a function such
// as `Reflect.apply`. The key may be written as a name, a string or a
// template without holes. This fails closed: any `.require` property under
// src/ that is not called on the spot is refused, whatever object it is read
// from.
//
// It sees only the global `require` and a property named `require` written
// out in the source, so it cannot see, as whole classes: any other route to a
// module loader (a loader under another name, such as
// `__non_webpack_require__` or a CommonJS file's `arguments`; Node's `Module`
// through `module.constructor`, with `_load` and `createRequire`; a property
// read by reflection with a string, such as `Reflect.get(module, "require")`
// or `Object.getOwnPropertyDescriptor`); code or names built at run time
// (`eval`, `new Function`, computed keys, a specifier that is not one whole
// string); a specifier the rule cannot resolve to a file, such as a `file:`
// URL; an allowed module that hands the client on through its own
// exports; and code that builds a client from the key without this module.
// Those are for review.

const SERVICE_MODULE = "src/lib/supabase/service";
const SOURCE_DIRECTORY = "src/";
const ALLOWED_DIRECTORY = "src/lib/worker/";
// The module's own test file. The module does not import itself.
const OWN_TEST = "src/lib/supabase/service.test.ts";
// The capture-token code (USE-17), named file by file and not by directory:
// creating a token for the signed-in owner, and saving with a token. Each ties
// every call it makes to one user. Adding a file here is a security decision
// that needs an architect's plan; it is not a way to quiet a lint error.
// The sign-up module (USE-106) creates and confirms the account for the one
// address a visitor typed, after the sign-up checks pass; CLAUDE.md rule 2
// names it (the owner's wording, #136).
// The image-read module (USE-133) downloads one stored file, at a path in the
// signed-in person's own folder, named by an item their own session has just
// read; CLAUDE.md rule 2 names it (the owner's wording, #144).
// The review sign-in module (USE-110) asks the sign-in service for a one-time
// sign-in to the review account only, once the typed address and the review
// code match the deployment's settings; CLAUDE.md rule 2 names it (the
// owner's wording, #170).
const ALLOWED_FILES = new Set([
  "src/lib/tokens/manage.ts",
  "src/lib/capture/token-context.ts",
  "src/lib/auth/sign-up.ts",
  "src/lib/storage/read-own-image.ts",
  "src/lib/auth/review-sign-in.ts",
]);

export const toPosix = (value) => value.split(path.sep).join("/");

/**
 * The repository path a module specifier names, in lower case and without
 * its extension or a trailing `/index`, or null for a package. Shared with
 * ./content-key-read.mjs.
 */
export function resolveSpecifier(specifier, fileDirectory, root) {
  let target;
  if (specifier.startsWith("@/")) target = path.join(root, "src", specifier.slice(2));
  else if (specifier.startsWith(".")) target = path.resolve(fileDirectory, specifier);
  else if (path.isAbsolute(specifier)) target = specifier;
  else return null;
  // Lower case: the file systems the project is developed on ignore case.
  return toPosix(path.relative(root, target))
    .toLowerCase()
    .replace(/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, "")
    .replace(/\/index$/, "");
}

/** A string written out whole: a string literal, or a template without holes. */
export const staticString = (node) => {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
};

// The key of a member access or of a destructured property, when it is
// written out: `x.require`, `x["require"]`, x[`require`], `{ require: r }`.
const isRequireKey = (key, computed) =>
  computed || key.type === "Literal" ? staticString(key) === "require" : key.type === "Identifier" && key.name === "require";

const isRequireMember = (node) => node.type === "MemberExpression" && isRequireKey(node.property, node.computed);

// `require(...)`, and `module.require(...)` or any other `X.require(...)`,
// which loads a module the same way.
const isRequireCallee = (callee) => (callee.type === "Identifier" && callee.name === "require") || isRequireMember(callee);

// Whether the node is the function of a call, as in `node(...)` or `node?.(...)`.
const isCalled = (node) => node.parent?.type === "CallExpression" && node.parent.callee === node;

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Allow the service-key client to be loaded only from src/lib/worker/, the two capture-token modules, the sign-up module, the image-read module, the review sign-in module and the module's own test file.",
    },
    schema: [],
    messages: {
      restricted:
        "The service-key client (src/lib/supabase/service) may be loaded only from src/lib/worker/, src/lib/tokens/manage.ts, src/lib/capture/token-context.ts, src/lib/auth/sign-up.ts, src/lib/storage/read-own-image.ts, src/lib/auth/review-sign-in.ts and src/lib/supabase/service.test.ts.",
      reexport: "The service-key client must not be re-exported. Code that may use it imports it directly.",
      computed:
        "A computed module specifier, or require used other than by a plain call, is not allowed here: it could load the service-key client without this rule seeing it.",
    },
  },
  create(context) {
    const root = context.cwd;
    const file = toPosix(path.relative(root, context.filename));
    const fileDirectory = path.dirname(context.filename);
    const allowed = file.startsWith(ALLOWED_DIRECTORY) || file === OWN_TEST || ALLOWED_FILES.has(file);
    const guarded = !allowed && file.startsWith(SOURCE_DIRECTORY);

    const isService = (specifier) => resolveSpecifier(specifier, fileDirectory, root) === SERVICE_MODULE;

    function check(node, sourceNode, { reexport = false, dynamic = false } = {}) {
      const specifier = staticString(sourceNode);
      if (specifier === null) {
        if (dynamic && guarded) context.report({ node, messageId: "computed" });
        return;
      }
      if (!isService(specifier)) return;
      // Even an allowed file may not pass the module on under another name.
      if (reexport) context.report({ node, messageId: "reexport" });
      else if (!allowed) context.report({ node, messageId: "restricted" });
    }

    return {
      ImportDeclaration: (node) => check(node, node.source),
      ExportNamedDeclaration: (node) => node.source && check(node, node.source, { reexport: true }),
      ExportAllDeclaration: (node) => check(node, node.source, { reexport: true }),
      ImportExpression: (node) => check(node, node.source, { dynamic: true }),
      CallExpression(node) {
        if (isRequireCallee(node.callee) && node.arguments.length > 0) check(node, node.arguments[0], { dynamic: true });
      },
      // `X.require` that is not called on the spot: taken as a value, bound,
      // called through `.call` or `.apply`, or handed to `Reflect.apply`.
      MemberExpression(node) {
        if (guarded && isRequireMember(node) && !isCalled(node)) context.report({ node, messageId: "computed" });
      },
      // `require` taken out of an object by destructuring: `const { require: r } = module`.
      "ObjectPattern > Property"(node) {
        if (guarded && isRequireKey(node.key, node.computed)) context.report({ node, messageId: "computed" });
      },
      // `require` that is not called on the spot, wherever it comes from: the
      // global, or Node's own. A local variable of that name is someone
      // else's function and is left alone.
      "Program:exit"() {
        if (!guarded) return;
        const scope = context.sourceCode.scopeManager.globalScope;
        const references = [...scope.through, ...(scope.set.get("require")?.references ?? [])];
        for (const reference of references) {
          const identifier = reference.identifier;
          if (identifier.name !== "require" || isCalled(identifier)) continue;
          context.report({ node: identifier, messageId: "computed" });
        }
      },
      TSImportEqualsDeclaration(node) {
        if (node.moduleReference.type === "TSExternalModuleReference") check(node, node.moduleReference.expression);
      },
      TSImportType: (node) => check(node, node.source ?? node.argument?.literal ?? node.argument),
    };
  },
};

const plugin = { rules: { "service-client-import": rule } };

export default plugin;

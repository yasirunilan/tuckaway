import path from "node:path";

// The service key bypasses the per-user access rules (CLAUDE.md, rule 2), and
// `src/lib/supabase/service.ts` is the one module that reads it. This rule
// lets only worker code, the two capture-token modules and the module's own
// test file load that module.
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
// `require` used as a value instead of being called (`const r = require`,
// `require.call(...)`), because the call it leads to cannot be followed.
//
// It cannot see: an allowed module that imports the client and hands it on
// through its own exports, or code that builds a client from the key without
// this module. Those are for review.

const SERVICE_MODULE = "src/lib/supabase/service";
const SOURCE_DIRECTORY = "src/";
const ALLOWED_DIRECTORY = "src/lib/worker/";
// The module's own test file. The module does not import itself.
const OWN_TEST = "src/lib/supabase/service.test.ts";
// The capture-token code (USE-17), named file by file and not by directory:
// creating a token for the signed-in owner, and saving with a token. Each ties
// every call it makes to one user. Adding a file here is a security decision
// that needs an architect's plan; it is not a way to quiet a lint error.
const ALLOWED_FILES = new Set(["src/lib/tokens/manage.ts", "src/lib/capture/token-context.ts"]);

const toPosix = (value) => value.split(path.sep).join("/");

function resolveSpecifier(specifier, fileDirectory, root) {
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

const staticString = (node) => {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
};

// `require(...)`, and `module.require(...)` or any other `X.require(...)`,
// which loads a module the same way.
const isRequireCallee = (callee) =>
  (callee.type === "Identifier" && callee.name === "require") ||
  (callee.type === "MemberExpression" &&
    ((!callee.computed && callee.property.type === "Identifier" && callee.property.name === "require") ||
      (callee.computed && staticString(callee.property) === "require")));

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Allow the service-key client to be loaded only from src/lib/worker/, the two capture-token modules and the module's own test file.",
    },
    schema: [],
    messages: {
      restricted:
        "The service-key client (src/lib/supabase/service) may be loaded only from src/lib/worker/, src/lib/tokens/manage.ts, src/lib/capture/token-context.ts and src/lib/supabase/service.test.ts.",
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
      // `require` that is not called on the spot, wherever it comes from: the
      // global, or Node's own. A local variable of that name is someone
      // else's function and is left alone.
      "Program:exit"() {
        if (!guarded) return;
        const scope = context.sourceCode.scopeManager.globalScope;
        const references = [...scope.through, ...(scope.set.get("require")?.references ?? [])];
        for (const reference of references) {
          const identifier = reference.identifier;
          if (identifier.name !== "require") continue;
          const parent = identifier.parent;
          if (parent?.type === "CallExpression" && parent.callee === identifier) continue;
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

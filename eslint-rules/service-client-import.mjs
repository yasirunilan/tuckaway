import path from "node:path";

// The service key bypasses the per-user access rules (CLAUDE.md, rule 2), and
// `src/lib/supabase/service.ts` is the one module that reads it. This rule
// lets only worker code and the two capture-token modules load that module.
//
// It resolves every module specifier to a file path before comparing, so the
// spelling does not matter: "@/lib/supabase/service", "./service",
// "../supabase/service.ts" and so on all name the same file.
//
// It checks: import declarations, `export ... from`, `import()`, `require()`,
// `import x = require()` and `import("...")` types. A specifier that is
// computed at run time cannot be resolved here, so `import()` and `require()`
// with anything but a plain string are rejected everywhere under src/ outside
// the allowed files.
//
// It cannot see: an allowed module that imports the client and hands it on
// through its own exports, or code that builds a client from the key without
// this module. Those are for review.

const SERVICE_MODULE = "src/lib/supabase/service";
const SOURCE_DIRECTORY = "src/";
const ALLOWED_DIRECTORY = "src/lib/worker/";
// The module itself and its own tests.
const OWN_FILES = /^src\/lib\/supabase\/service(\.[\w-]+)?\.(ts|tsx|mts|js|mjs)$/;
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
  return toPosix(path.relative(root, target))
    .replace(/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, "")
    .replace(/\/index$/, "");
}

const staticString = (node) => {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
};

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: { description: "Allow the service-key client to be loaded only from src/lib/worker/ and the two capture-token modules." },
    schema: [],
    messages: {
      restricted:
        "The service-key client (src/lib/supabase/service) may be loaded only from src/lib/worker/, src/lib/tokens/manage.ts and src/lib/capture/token-context.ts.",
      reexport: "The service-key client must not be re-exported. Code that may use it imports it directly.",
      computed:
        "A computed module specifier is not allowed here: it could load the service-key client without this rule seeing it.",
    },
  },
  create(context) {
    const root = context.cwd;
    const file = toPosix(path.relative(root, context.filename));
    const fileDirectory = path.dirname(context.filename);
    const allowed = file.startsWith(ALLOWED_DIRECTORY) || OWN_FILES.test(file) || ALLOWED_FILES.has(file);

    const isService = (specifier) => resolveSpecifier(specifier, fileDirectory, root) === SERVICE_MODULE;

    function check(node, sourceNode, { reexport = false, dynamic = false } = {}) {
      const specifier = staticString(sourceNode);
      if (specifier === null) {
        if (dynamic && !allowed && file.startsWith(SOURCE_DIRECTORY)) context.report({ node, messageId: "computed" });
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
        if (node.callee.type === "Identifier" && node.callee.name === "require" && node.arguments.length > 0) {
          check(node, node.arguments[0], { dynamic: true });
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

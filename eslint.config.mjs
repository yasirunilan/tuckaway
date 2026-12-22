import { readFileSync } from "node:fs";

import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

import contentKeyRead from "./eslint-rules/content-key-read.mjs";
import reviewCodeRead from "./eslint-rules/review-code-read.mjs";
import serviceClientImport from "./eslint-rules/service-client-import.mjs";

// The project's own rules, as one plugin.
const tuckaway = { rules: { ...serviceClientImport.rules, "content-key-read": contentKeyRead, "review-code-read": reviewCodeRead } };

// Modules that can open a connection to an arbitrary address.
const NETWORK_MODULES = ["http", "https", "http2", "net", "tls", "dns", "dgram"];

const NETWORK_MESSAGE =
  "Only src/lib/fetcher may use Node's network modules. Call fetchPage from @/lib/fetcher.";
// The same modules as a module name written in the source: "node:http",
// "dns/promises", "undici" and so on.
const NETWORK_SOURCE = `/^((node:)?(${NETWORK_MODULES.join("|")})|undici)(\\u002F.*)?$/`;
// node:module carries createRequire, which builds a require() no rule can see.
const MODULE_SOURCE = "/^(node:)?module$/";
const MODULE_MESSAGE = "createRequire can load Node's network modules unseen. Use a static import.";

// A module name written anywhere inside import(...) or require(...): on its
// own, or wrapped in a cast, brackets or a condition, as in
// import("node:http2" as string).
// Known false positive: any whole string equal to a module name inside the
// argument is refused, even one that is not the module being loaded, as in
// import(pick("net", table)). Rename the string or move it out of the call.
const loadedByName = (source, message) => [
  { selector: `ImportExpression Literal[value=${source}]`, message },
  { selector: `ImportExpression TemplateElement[value.cooked=${source}]`, message },
  { selector: `CallExpression[callee.name='require'] Literal[value=${source}]`, message },
  { selector: `CallExpression[callee.name='require'] TemplateElement[value.cooked=${source}]`, message },
];

const MODULE_PATHS = ["module", "node:module"].map((name) => ({
  name,
  // createRequire builds a require() that the rule above cannot see.
  importNames: ["createRequire", "default"],
  message: MODULE_MESSAGE,
}));

const NETWORK_PATTERN = {
  group: [
    ...NETWORK_MODULES.flatMap((name) => [name, `${name}/*`, `node:${name}`, `node:${name}/*`]),
    "undici",
    "undici/*",
  ],
  message: NETWORK_MESSAGE,
};

// The code that may accept a capture token, and the two modules that do.
//
// This rule is a first notice to someone writing the import, not the
// enforcement. It matches a static import of either module by its usual name.
// It does not see `import()` or `require()`, a path with a `./` in the middle,
// or a file outside the capture code that imports `deps.ts` and reaches the
// modules through it. `src/lib/capture/token-reach.test.ts` follows the
// imports and covers those; a name computed at run time is seen by neither.
const CAPTURE_CODE = ["src/lib/capture/**", "src/app/api/capture/**"];
const TOKEN_PATTERN = {
  group: ["**/capture/token-context", "**/capture/token-context.*", "**/capture/authenticate", "**/capture/authenticate.*"],
  message: "Only the capture endpoints accept a capture token. Do not import this module outside src/lib/capture/ and src/app/api/capture/.",
};

// The test files that run alone on the local stack (USE-44), each with its
// reason. tests/stack-setup.ts reads the same list.
const STACK_ALONE = Object.keys(JSON.parse(readFileSync(new URL("./tests/db/stack-alone.json", import.meta.url), "utf8")));
const STACK_ALONE_MESSAGE =
  "Claiming from the job or clean-up queue, taking the claim lock, changing the AI-credit record or sweeping unconfirmed uploads reaches every account on the stack, so another test run on it would meet this. Only the files in tests/db/stack-alone.json run alone: add this one there, with its reason.";
// The functions, by their names in a call through the database API. The
// sweep's list of accounts (USE-28) is one: it names every account with an
// old unconfirmed upload.
const QUEUE_FUNCTIONS = "/^(claim_jobs|claim_embed_jobs|claim_image_cleanups|record_ai_credit|orphan_file_owners)$/";
// The same functions called from SQL text, and the claim lock's name.
const QUEUE_SQL = String.raw`/claim_jobs\(|claim_embed_jobs\(|claim_image_cleanups\(|record_ai_credit\(|orphan_file_owners\(|tuckaway\.claim_jobs/`;
// The worker's entry points that claim or sweep: a run as the tests start it,
// a run as the app starts it, the clean-up lane and the sweep on their own.
const WORKER_CALLS = "/^(runWorker|startWorkerRun|runCleanupLane|runOrphanLane)$/";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // The safe page fetcher is the only code allowed to call an address that
    // a user or a page chose (threat 16 in docs/THREAT_MODEL.md). These rules
    // catch a module named in the source as one whole string, and the name
    // getBuiltinModule written anywhere as a name, a string or a template
    // without holes (String.raw included). They see only names written out in
    // the source, so they cannot catch, as whole classes: any other route to a
    // module loader (require under another name, as in const r = require or
    // module.require("node:http"), __non_webpack_require__, Node's Module
    // through module.constructor with _load and createRequire, a function read
    // by reflection with a string); code or names built at run time (eval,
    // new Function, computed keys, "getBuiltin" + "Module", a template with
    // holes); Node's internals such as process.binding; and the network
    // globals fetch and WebSocket. Those are review rules.
    files: ["src/**"],
    ignores: ["src/lib/fetcher/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...loadedByName(NETWORK_SOURCE, NETWORK_MESSAGE),
        // A static import of node:module is judged by the names it takes (see
        // no-restricted-imports below). import() and require() hand over the
        // whole module, createRequire included, so they are refused outright.
        ...loadedByName(MODULE_SOURCE, MODULE_MESSAGE),
        {
          // process.getBuiltinModule("node:http") loads a module with no
          // import at all. The name is refused wherever it is written, so the
          // function cannot be taken first and called later: destructured,
          // bound, assigned or read in brackets.
          selector: "Identifier[name='getBuiltinModule']",
          message: NETWORK_MESSAGE,
        },
        {
          // The same name as a string: process["getBuiltinModule"].
          selector: "Literal[value='getBuiltinModule']",
          message: NETWORK_MESSAGE,
        },
        {
          // And as a template: process[`getBuiltinModule`], String.raw`getBuiltinModule`.
          // A template with holes is a name built at run time, which this cannot see.
          selector: "TemplateElement[value.cooked='getBuiltinModule']",
          message: NETWORK_MESSAGE,
        },
      ],
      "no-restricted-imports": ["error", { paths: MODULE_PATHS, patterns: [NETWORK_PATTERN] }],
    },
  },
  {
    // A capture token is read by the two capture endpoints and by nothing else
    // (threat 14). Outside the capture code, the modules that accept a token
    // cannot be imported. A later block replaces an earlier one for the same
    // rule, so this one repeats the network restriction for the files it
    // covers, and the fetcher gets the token restriction on its own.
    files: ["src/**"],
    ignores: [...CAPTURE_CODE, "src/lib/fetcher/**"],
    rules: {
      "no-restricted-imports": ["error", { paths: MODULE_PATHS, patterns: [NETWORK_PATTERN, TOKEN_PATTERN] }],
    },
  },
  {
    files: ["src/lib/fetcher/**"],
    rules: { "no-restricted-imports": ["error", { patterns: [TOKEN_PATTERN] }] },
  },
  {
    // Saved content is untrusted and is only ever drawn as text (threat 17).
    // This prop is the one way React turns a string into markup, so nothing
    // under src/ may use it. The plugin comes with eslint-config-next.
    files: ["src/**"],
    rules: { "react/no-danger": "error" },
  },
  {
    // The app's own code never makes code from a string (USE-167): the page
    // policy refuses `eval`, `new Function` and string timers in the browser,
    // and nothing on the server needs them. The built page check
    // (tests/built/page-policy.test.ts) sees page loads only; these rules see
    // every path of the app's own code, including what runs on a press. They
    // see neither a dependency's code nor a call through another name.
    files: ["src/**", "public/sw.js"],
    rules: { "no-eval": "error", "no-implied-eval": "error", "no-new-func": "error" },
  },
  {
    // The share target's service worker: a plain script in the worker's own
    // global scope, with no imports. Its own globals are listed so that an
    // undeclared name (a typo) is an error. The browser globals that
    // eslint-config-next adds, window and document among them, still pass;
    // src/lib/share/sw.test.ts runs the file without them.
    files: ["public/sw.js"],
    languageOptions: {
      sourceType: "script",
      globals: {
        self: "readonly",
        caches: "readonly",
        fetch: "readonly",
        Response: "readonly",
        URL: "readonly",
      },
    },
    rules: { "no-undef": "error" },
  },
  {
    // A test file that claims from a queue, takes the claim lock or changes
    // the AI-credit record must not run beside another test run's files on
    // the same stack (USE-44). tests/stack-setup.ts runs the listed files
    // alone, and this rule keeps the list complete. It is a first notice, not
    // the enforcement: it sees these calls written in a test file, not one
    // made inside a helper under another name or built at run time.
    files: ["tests/**/*.test.ts"],
    ignores: STACK_ALONE,
    rules: {
      "no-restricted-syntax": [
        "error",
        // admin.rpc("claim_jobs", …), with the name as a string or a template.
        { selector: `CallExpression[callee.property.name='rpc'] > Literal[value=${QUEUE_FUNCTIONS}]`, message: STACK_ALONE_MESSAGE },
        { selector: `CallExpression[callee.property.name='rpc'] > TemplateLiteral > TemplateElement[value.raw=${QUEUE_FUNCTIONS}]`, message: STACK_ALONE_MESSAGE },
        // A worker run, however it is started, its clean-up lane, and the queue's
        // claims: each claims through the real queue. And claim() from queue-helpers.ts.
        { selector: `CallExpression[callee.name=${WORKER_CALLS}]`, message: STACK_ALONE_MESSAGE },
        { selector: `CallExpression[callee.property.name=${WORKER_CALLS}]`, message: STACK_ALONE_MESSAGE },
        { selector: "CallExpression[callee.property.name=/^(claimJobs|claimEmbedJobs|claimCleanups|orphanOwners)$/]", message: STACK_ALONE_MESSAGE },
        { selector: "CallExpression[callee.name='claim']", message: STACK_ALONE_MESSAGE },
        // SQL text, as in sql`select * from public.claim_jobs(…)` or the claim lock's hashtext('tuckaway.claim_jobs').
        { selector: `TemplateElement[value.raw=${QUEUE_SQL}]`, message: STACK_ALONE_MESSAGE },
        { selector: `Literal[value=${QUEUE_SQL}]`, message: STACK_ALONE_MESSAGE },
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
    // Only worker code and the two capture-token modules named in the rule
    // may load the module that reads it. The rule resolves
    // each specifier to a file, so it holds for every way of writing the
    // import; see eslint-rules/service-client-import.mjs for what it covers.
    files: ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
    plugins: { tuckaway },
    rules: {
      "tuckaway/service-client-import": "error",
      // The content main key is read in src/lib/crypto/main-key.ts alone
      // (USE-134, threat 209). A rule of its own, not a second
      // no-restricted-syntax block for src/: a later block replaces an
      // earlier one for the same rule, which would drop the network rules
      // above. See eslint-rules/content-key-read.mjs for what it covers.
      "tuckaway/content-key-read": "error",
      // The review code is read in src/lib/auth/review-settings.ts alone, and
      // only the code check and next.config.ts load that module (USE-110,
      // threat 260). See eslint-rules/review-code-read.mjs.
      "tuckaway/review-code-read": "error",
    },
  },
]);

export default eslintConfig;

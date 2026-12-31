import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";

// The installed Google Chrome or Chromium, headless, driven over Chrome's own
// debugging pipe (USE-167, decision 170), for two checks of the built app:
// the page check (./page-policy.test.ts), and the share page's rule for a
// form on another site (./share-gate.test.ts, USE-212). It loads a page,
// waits until the app's scripts have run, and collects every content security
// policy violation: as the page reports it (`securitypolicyviolation`) and as
// Chrome lists it under Issues. For the share check it also opens a second
// tab beside the first, makes a tab look like the installed app's window on
// an Android phone, takes the service worker off the network, and records the
// requests a page sends. No package stands between the tests and the browser:
// this makes the few protocol calls that Playwright would make. It uses
// Node's own modules and nothing from src/, so tests/chrome.test.ts checks the
// lookup, the arguments and the app window's script without a browser.
//
// Chrome always gets a new, empty profile in a temporary folder, removed when
// it closes: the default profile is the person's own, which may be signed in
// to the live app. It is driven through the pipe alone, never a debugging
// port, which any process on the computer could use. It is given only the
// part of the environment it needs, and reaches no host but the app's and the
// share check's other site, both on this computer. `pnpm check:live`
// (scripts/live-policy.mjs, USE-186) also loads the deployed sign-in page in
// it: then the deployed app's host and the hosts its policy names resolve
// too, and nothing else does.

export const NO_CHROME =
  'No Chrome for the page check. Install Google Chrome, or set CHROME_PATH to a Chrome or Chromium program (README, "Checks").';

// Upper bounds, not measurements: a busy machine (USE-158) only waits longer.
const CALL_MS = 15_000;
const LOAD_MS = 20_000;
const READY_MS = 15_000;
const IDLE_MS = 10_000;
const SETTLE_MS = 500;
const CONTROL_MS = 15_000;
const CLOSE_MS = 5_000;
const POLL_MS = 100;
// How long a page that a wait has run out on is asked how far it has loaded.
// One that answers at all does so in milliseconds, and the test has little
// time left.
const STATE_MS = 2_000;
// The most requests a load's error names.
const NAMED = 20;
// How long the page check watches a page for a violation once it has loaded.
// It is waited for, not slept through: the first report ends the watch, and
// one that comes seconds after the page loaded is still seen (USE-200).
const WATCH_MS = 5_000;

/**
 * What `open` waits for once a page has loaded. By default it is the half
 * second every page open has always settled for. Only the page check, which
 * passes `watchLate`, watches until the first violation or WATCH_MS: every
 * other test's pages open as fast as before (USE-200, Done when 3).
 */
export function afterLoad(options: { watchLate?: boolean }): { watch: boolean; ms: number } {
  return options.watchLate === true ? { watch: true, ms: WATCH_MS } : { watch: false, ms: SETTLE_MS };
}
// Chrome writes harmless noise to stderr. Only the end is kept, and only until it has started.
const STDERR_KEPT = 2048;

const BINDING = "__policyReport";
// Added to every document before its own scripts run. A capturing listener on
// window hears a violation whatever element or document it was sent to.
const LISTENER = `addEventListener("securitypolicyviolation", (event) => {
  globalThis.${BINDING}(JSON.stringify({ effectiveDirective: event.effectiveDirective, blockedURI: event.blockedURI, sourceFile: event.sourceFile, lineNumber: event.lineNumber, columnNumber: event.columnNumber }));
}, true);`;
// Next.js's bootstrap has run (it sets window.next), and React has taken over
// the page (it marks each element it hydrates, the body among them).
const READY = `Boolean(window.next?.version) && Object.keys(document.body ?? {}).some((key) => key.startsWith("__reactFiber$"))`;
// The only events read; the rest (other responses, frames, the console) are dropped.
const KEPT = new Set(["Page.lifecycleEvent", "Runtime.bindingCalled", "Audits.issueAdded", "Runtime.exceptionThrown", "Network.requestWillBeSent"]);
/** Whether an event is kept: one of those, or the answer to a document's load, which says where the page came from. */
const kept = (message: Message) => KEPT.has(message.method ?? "") || (message.method === "Network.responseReceived" && message.params?.type === "Document");
// How long a new tab, or the service worker's own target, may take to appear.
const TARGET_MS = 10_000;

/**
 * A phone's Chrome, as the installed app's window on Android reports it. The
 * app reads only that it says Android (`platformOf` in src/lib/share/install.ts).
 */
export const ANDROID_USER_AGENT = "Mozilla/5.0 (Linux; Android 17; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";

/**
 * Added to every document of a tab that plays the installed app's window,
 * before the page's own scripts run: `(display-mode: standalone)` matches, and
 * every other query is the browser's own. Chrome 159 accepts `display-mode`
 * in `Emulation.setEmulatedMedia` and ignores it, so `matchMedia` is wrapped.
 */
export const APP_WINDOW = `(() => {
  const own = window.matchMedia.bind(window);
  window.matchMedia = (query) => own(query === "(display-mode: standalone)" ? "all" : query);
})();`;

/** A request a page sent: its method and its full address. */
export type SentRequest = { method: string; url: string };
/** The fields of a document's navigation timing entry that the share page reads. */
export type NavigationEntry = { type: string; redirectCount: number; name: string };
/**
 * What answered a page's load, as Chrome's network events tell it: the
 * address that answered, its HTTP status, and how many redirects led there.
 * Not read from the page, whose own script could say otherwise.
 */
export type DocumentAnswer = { url: string; status: number; redirects: number };

/** What a page's own script threw while Chrome evaluated something in it. Its message quotes the page. */
export class PageThrew extends Error {
  override name = "PageThrew";
}

// Removes the profile folder after a run that could not: vitest's watchdog
// kills a test process with SIGKILL as soon as Ctrl-C ends the main one, so
// nothing in the test process is sure to run then. Chrome exits by itself
// once its pipe closes. This waits, in its own process group, for the test
// process ($1) to go, then for Chrome and its helpers (each named with the
// folder), kills any still there after 5 seconds, and removes the folder. It
// stops as soon as the folder is gone, as after close(). It is given the
// folder in its environment, not its arguments, so `pgrep -f tuckaway-chrome-`
// finds Chrome alone. Before anything else it refuses, with status 2, any
// folder but a new one of mkdtemp's straight under the temporary folder: an
// empty or wider value would have `pkill -f` and `rm -rf` reach far more.
// "chrome" is quoted in that check only so that this text, which is on the
// reaper's command line, holds no `tuckaway-chrome-` for pgrep to find.
const REAPER = `
case "$TEMP_FOLDER" in /?*) ;; *) exit 2 ;; esac
case "$PROFILE_FOLDER" in "$TEMP_FOLDER"/tuckaway-"chrome"-[[:alnum:]][[:alnum:]][[:alnum:]][[:alnum:]][[:alnum:]][[:alnum:]]) ;; *) exit 2 ;; esac
while kill -0 "$1" 2>/dev/null; do [ -d "$PROFILE_FOLDER" ] || exit 0; sleep 1; done
for _ in 1 2 3 4 5; do pgrep -f "$PROFILE_FOLDER" >/dev/null || break; sleep 1; done
pkill -KILL -f "$PROFILE_FOLDER"
sleep 1
rm -rf "$PROFILE_FOLDER"`;

const MAC_CHROME = "Google Chrome.app/Contents/MacOS/Google Chrome";

/** Where Chrome is usually installed, in the order they are tried. */
export function usualPlaces(platform: NodeJS.Platform, home: string): string[] {
  if (platform === "darwin") return [path.join("/Applications", MAC_CHROME), path.join(home, "Applications", MAC_CHROME), "/Applications/Chromium.app/Contents/MacOS/Chromium"];
  if (platform === "linux") return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return [];
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * The Chrome to run: CHROME_PATH when it is set, otherwise the first of the
 * usual places that holds one. Throws, never skips, when there is none.
 */
export function findChrome(
  env: Record<string, string | undefined> = process.env,
  exists: (file: string) => boolean = isFile,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const chosen = env.CHROME_PATH;
  if (chosen !== undefined && chosen.trim() !== "") {
    if (!exists(chosen)) throw new Error(`CHROME_PATH is set to ${chosen}, which is not a file. Set it to a Chrome or Chromium program, or unset it to look in the usual places.`);
    return chosen;
  }
  const found = usualPlaces(platform, home).find((place) => exists(place));
  if (!found) throw new Error(NO_CHROME);
  return found;
}

// One host name, written out: no wildcard, port, scheme or space, and no
// comma, which would start another of Chrome's host rules.
const HOST_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
// Google's own names, so that no host let through could be one of Google's
// services: google.com, google.co.uk, dns.google and the like.
const GOOGLE_NAME = /(?:^|\.)(?:google(?:\.[a-z]{2,3}){1,2}|[a-z0-9-]+\.google|googleapis\.com|gstatic\.com|googleusercontent\.com|ggpht\.com|gvt1\.com|gvt2\.com|doubleclick\.net|google-analytics\.com|googletagmanager\.com|googlesyndication\.com|recaptcha\.net|youtube\.com|ytimg\.com|googlevideo\.com|withgoogle\.com|goo\.gl|firebaseio\.com|appspot\.com)$/;

/** Whether `host` may be let through Chrome's host rules: one plain host name that isn't Google's. */
export function hostAllowed(host: string): boolean {
  return HOST_NAME.test(host) && !GOOGLE_NAME.test(host);
}

/**
 * Blink's own settings for a computer with a mouse: a fine pointer (4) that
 * hovers (2). Chrome takes both from the computer's devices, and CI's has
 * none, so its Chrome has no hover and the app's `hover:` styles never apply
 * there. DevTools' media emulation leaves both alone (USE-309).
 */
export const MOUSE = "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4";

/**
 * Chrome's arguments: headless, the debugging pipe and no port, and the new
 * profile folder given, never another. --use-mock-keychain stops macOS from
 * holding an unattended run at a Keychain prompt. `hosts`: host names that
 * resolve besides this computer's own, for check:live's load of a deployed
 * page; each must pass `hostAllowed`. `mouse`: hover applies, whatever the
 * computer has (`MOUSE`).
 */
export function chromeArguments(profileDir: string, hosts: readonly string[] = [], mouse = false): string[] {
  if (!path.isAbsolute(profileDir)) throw new Error("Chrome needs a new profile folder of its own, as an absolute path.");
  const refused = hosts.find((host) => !hostAllowed(host));
  if (refused !== undefined) throw new Error("Chrome may be let reach only plain host names that aren't Google's.");
  // This computer's own two always resolve; each other host is named once.
  const reached = [...new Set(hosts)]
    .filter((host) => host !== "127.0.0.1" && host !== "localhost")
    .map((host) => `, EXCLUDE ${host}`)
    .join("");
  return [
    "--headless",
    "--remote-debugging-pipe",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-default-apps",
    "--disable-gpu",
    "--mute-audio",
    "--use-mock-keychain",
    "--password-store=basic",
    // Chrome calls Google for itself even with the flags above: the time, the
    // accounts signed in, Safe Browsing's key, and autofill's queries, which
    // carry hashes of the app's forms. Every host name but this computer's
    // own fails to resolve, so none of it leaves the computer; the app is on
    // 127.0.0.1, and the share check's other site on localhost. A tab sent to
    // any other host would still have Chrome look up google.com, outside this
    // rule, for its error page: the pages here never leave this computer.
    // check:live's one page is on a host it lets through, which has just
    // answered check:live's own request for it. Chrome's error page for a
    // name that didn't resolve would look up google.com and ask Google's
    // public DNS why, outside this rule: the profile's preferences turn that
    // off (PROFILE_PREFERENCES).
    `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost${reached}`,
    "--disable-features=AutofillServerCommunication",
    ...(mouse ? [MOUSE] : []),
    "about:blank",
  ];
}

// The new profile's preferences, which Chrome reads as it starts. Off: the
// error page's check of why a name didn't resolve, which looks up google.com
// and sends a query to Google's public DNS, past the host rules (USE-186).
export const PROFILE_PREFERENCES = { alternate_error_pages: { enabled: false } };

/** Writes PROFILE_PREFERENCES into the new profile folder `profile`, before Chrome starts with it. */
export function writeProfilePreferences(profile: string): void {
  mkdirSync(path.join(profile, "Default"));
  writeFileSync(path.join(profile, "Default", "Preferences"), JSON.stringify(PROFILE_PREFERENCES));
}

// All that Chrome needs of the test process's environment: PATH, for Linux's
// google-chrome, which is a shell script, and TMPDIR and the locale, so that
// it runs as it otherwise would. The run's made-up content keys, and anything
// else the person's shell exports, never reach the browser.
const PASSED_ON = /^(PATH|TMPDIR|LANG|LC_[A-Z]+)$/;

/**
 * Chrome's whole environment: what it needs from `env`, and `home` as its
 * HOME, a folder inside its profile, so that what Chrome keeps in a home
 * (Linux's certificate store, for one) goes with the profile and never lands
 * in the person's own.
 */
export function chromeEnvironment(home: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (!path.isAbsolute(home)) throw new Error("Chrome needs a home folder of its own, as an absolute path.");
  const passed = Object.entries(env).filter(([name, value]) => PASSED_ON.test(name) && value !== undefined);
  // NODE_ENV only because the project's types require it of every environment.
  return { ...Object.fromEntries(passed), HOME: home, NODE_ENV: env.NODE_ENV };
}

/** How the reaper is started for `profile`: the shell, its arguments, and its whole environment. */
export function reaperCommand(profile: string, watched: number, temp: string, env: NodeJS.ProcessEnv = process.env) {
  return {
    file: "/bin/sh",
    args: ["-c", REAPER, "tuckaway-reaper", String(watched)],
    // Only what the shell needs, so none of the run's keys reach it; NODE_ENV because the project's types require it.
    env: { PATH: env.PATH, NODE_ENV: env.NODE_ENV, PROFILE_FOLDER: profile, TEMP_FOLDER: temp },
  };
}

/** A violation as the page reported it, in its `securitypolicyviolation` event. Lines and columns count from 1. */
export type PolicyEvent = { effectiveDirective: string; blockedURI: string; sourceFile: string; lineNumber: number; columnNumber: number };
/** A violation as Chrome listed it under Issues, with its line and column counted from 1, as in the event. */
export type PolicyIssue = { type: string; directive: string; blockedURL: string; sourceFile: string; lineNumber: number; columnNumber: number };
/** What a page reported since a navigation or a control began. `exceptions` are its uncaught errors, given as context. */
export type PageReport = { events: PolicyEvent[]; issues: PolicyIssue[]; exceptions: string[] };

const where = (file: string, line: number, column: number) => (file ? `${file}:${line}:${column}` : "no file");

/** One line for a failure message, such as `script-src refused eval at http://127.0.0.1:…/chunks/x.js:1:4407`. */
export function describeEvent(event: PolicyEvent): string {
  return `${event.effectiveDirective} refused ${event.blockedURI || "something unnamed"} at ${where(event.sourceFile, event.lineNumber, event.columnNumber)}`;
}

/** One line for a failure message, such as `kEvalViolation (script-src) at http://127.0.0.1:…/chunks/x.js:1:4407`. */
export function describeIssue(issue: PolicyIssue): string {
  const blocked = issue.blockedURL ? ` for ${issue.blockedURL}` : "";
  return `${issue.type} (${issue.directive})${blocked} at ${where(issue.sourceFile, issue.lineNumber, issue.columnNumber)}`;
}

type Message = { id?: number; method?: string; sessionId?: string; params?: Record<string, unknown>; result?: unknown; error?: { message?: unknown } };
/** What `Target.getTargets` says of a tab or a worker. */
type TargetInfo = { targetId: string; type: string; browserContextId?: string };
type Pending = { method: string; resolve: (result: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
type Waiter = { match: (message: Message) => boolean; resolve: (message: Message) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

/** A call Chrome did not answer, or an event it did not give, in time, while its pipe was still open. */
class NoAnswer extends Error {}

const REDIRECTS = [301, 302, 303, 307, 308];

/** A request that hasn't ended: `answered` once Chrome has shown that its answer has begun. */
export type OpenRequest = { url: string; type: string; sentAt: number; answered: boolean };

/**
 * The requests that haven't ended, from Chrome's network events, so that a
 * load that never ends can name what it waited for. Kept beside the events,
 * since nothing else reads how a request ended.
 */
export function openRequests() {
  const open = new Map<string, OpenRequest & { sessionId?: string; frameId: string; loaderId: string }>();
  // Those whose answer's headers have been told. On a busy computer Chrome tells of some before the request itself, and only once (USE-425).
  const headed = new Set<string>();
  return {
    take({ method, sessionId, params }: Message, now: number) {
      // Chrome says nothing of the requests that a page leaves behind when another takes its place: they go with it,
      // and so do those of every frame in it. A frame that moves on by itself leaves only its own.
      if (method === "Page.frameNavigated") {
        const frame = record(params?.frame);
        for (const [key, request] of open) if (request.sessionId === sessionId && request.loaderId !== frame.loaderId && (!frame.parentId || request.frameId === frame.id)) open.delete(key);
      }
      if (!method?.startsWith("Network.")) return;
      const key = `${sessionId} ${text(params?.requestId)}`;
      // A redirect sends the same request again, to its next address.
      if (method === "Network.requestWillBeSent") open.set(key, { url: text(record(params?.request).url), type: text(params?.type), sentAt: now, answered: headed.has(key), sessionId, frameId: text(params?.frameId), loaderId: text(params?.loaderId) });
      else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
        open.delete(key);
        headed.delete(key);
      }
      // Chrome gives the first event only once a script's first part is in hand, so a script that stopped early shows by the second,
      // which comes with the headers. Of those only the status is read: a redirect's answer isn't one to the address it leads to.
      else if (method === "Network.responseReceived" || (method === "Network.responseReceivedExtraInfo" && !REDIRECTS.includes(Number(params?.statusCode)))) {
        if (method === "Network.responseReceivedExtraInfo") headed.add(key);
        const request = open.get(key);
        if (request) request.answered = true;
      }
    },
    /**
     * Those that the tab `sessionId` has sent from `since` on, oldest first: the page's own request, also before Chrome
     * has said which load it belongs to, and those of the page, of the frames in it and of a page it has moved on to.
     * Of a frame from another site only the frame's own page shows: the rest goes to a session of its own, which isn't read.
     */
    of: (sessionId: string, since: number): OpenRequest[] => [...open.values()].filter((request) => request.sessionId === sessionId && request.sentAt >= since),
  };
}

/**
 * For a test of the errors of a load that runs out of time, and for nothing
 * else: shorter limits, and `explainOnce`, which has to hold of the open
 * requests before the error of a navigation or a load is made, since how soon
 * Chrome reports what the error is to name depends on the computer (USE-425).
 * What is never reported is waited for until LOAD_MS after the start.
 */
export type LoadLimits = {
  /** How long Chrome may take to answer the navigation, otherwise CALL_MS. */
  navigateMs?: number;
  /** How long the page may take to load, otherwise LOAD_MS. */
  loadMs?: number;
  /** How long what is waited for after the load may take, otherwise LOAD_MS. */
  untilMs?: number;
  explainOnce?: (open: readonly OpenRequest[]) => boolean;
};

/** An address as an error may show it: its path, without the query, which can hold anything. Of one that isn't on the web, only its kind. */
function pathOf(address: string): string {
  if (!URL.canParse(address)) return "an unreadable address";
  const { protocol, pathname } = new URL(address);
  return protocol === "http:" || protocol === "https:" ? pathname : protocol;
}

const STATES = ["loading", "interactive", "complete"];

/** Whether a page still answered, for the error of a wait that ran out: `state` is its `document.readyState`, or null when it gave no answer. */
export function describeState(state: string | null): string {
  if (state === null) return `The page gave no answer within ${STATE_MS / 1000} seconds when asked how far it had loaded.`;
  // A page can answer with anything, and nothing of a page's content belongs in an error.
  return STATES.includes(state) ? `The page still answered: its document.readyState was "${state}".` : "The page still answered, but not with a document.readyState.";
}

/** The requests that a load which didn't end was still waiting for. */
export function describeOpen(open: readonly OpenRequest[], now: number): string {
  if (open.length === 0) return "No request was open.";
  const lines = open.slice(0, NAMED).map(({ url, type, sentAt, answered }) => `  ${pathOf(url)} (${type || "no type"}), open for ${((now - sentAt) / 1000).toFixed(1)} s, ${answered ? "its answer had begun" : "no answer seen"}`);
  const more = open.length > NAMED ? [`  and ${open.length - NAMED} more`] : [];
  return ["Requests that hadn't ended:", ...lines, ...more].join("\n");
}

/**
 * A start that failed: `reason` in this file's words or Chrome's, and the end
 * of what Chrome wrote to stderr. `hung`: Chrome was running but gave its
 * first call no answer, so it was killed.
 */
// No parameter properties: scripts run this file in Node, which only strips types.
class StartFailed extends Error {
  readonly reason: string;
  readonly stderr: string;
  readonly hung: boolean;
  constructor(program: string, reason: string, stderr: string, hung: boolean) {
    super(`Chrome did not start from ${program}: ${reason}${stderrPart(stderr)}`);
    this.reason = reason;
    this.stderr = stderr;
    this.hung = hung;
  }
}

const stderrPart = (stderr: string, which = "") => (stderr.trim() ? `\nThe end of what Chrome wrote to stderr${which}:\n${stderr}` : "");

const text = (value: unknown) => (typeof value === "string" ? value : "");
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The protocol over the pipe: one JSON text a message, each ended by a NUL byte. */
function connect(toChrome: Writable, fromChrome: Readable) {
  const events: Message[] = [];
  const calls = new Map<number, Pending>();
  const waiters = new Set<Waiter>();
  const requests = openRequests();
  let nextId = 1;
  let ended: Error | null = null;

  function receive(message: Message) {
    if (message.id !== undefined) {
      const pending = calls.get(message.id);
      if (!pending) return;
      calls.delete(message.id);
      clearTimeout(pending.timer);
      // Chrome's own words only: a call's parameters, a cookie among them, are never repeated.
      if (message.error) pending.reject(new Error(`Chrome refused ${pending.method}: ${text(message.error.message) || "no reason given"}`));
      else pending.resolve(message.result ?? {});
      return;
    }
    requests.take(message, Date.now());
    if (!message.method || !kept(message)) return;
    events.push(message);
    for (const waiter of [...waiters]) {
      if (!waiter.match(message)) continue;
      waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    }
  }

  let held = Buffer.alloc(0);
  fromChrome.on("data", (chunk: Buffer) => {
    held = Buffer.concat([held, chunk]);
    for (let end = held.indexOf(0); end !== -1; end = held.indexOf(0)) {
      const message = held.subarray(0, end).toString("utf8");
      held = held.subarray(end + 1);
      receive(JSON.parse(message) as Message);
    }
  });

  /** Every call waiting, and every wait, fails with `error`, and so does every later one. */
  function end(error: Error) {
    ended ??= error;
    for (const pending of calls.values()) {
      clearTimeout(pending.timer);
      pending.reject(ended);
    }
    calls.clear();
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(ended);
    }
    waiters.clear();
  }
  fromChrome.on("error", (error) => end(new Error(`Chrome's pipe failed: ${error.message}`)));
  fromChrome.on("end", () => end(new Error("Chrome closed its pipe.")));
  // Writing after Chrome has gone fails here; the calls waiting fail through `end`.
  toChrome.on("error", (error) => end(new Error(`Chrome's pipe failed: ${error.message}`)));

  function call<T>(method: string, params: Record<string, unknown> = {}, sessionId?: string, ms = CALL_MS): Promise<T> {
    if (ended) return Promise.reject(ended);
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        calls.delete(id);
        reject(new NoAnswer(`Chrome did not answer ${method} within ${ms / 1000} seconds.`));
      }, ms);
      calls.set(id, { method, resolve: resolve as (result: unknown) => void, reject, timer });
      toChrome.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  /** The first event from `since` on that matches, whether it has come already or comes within `ms`. */
  function waitFor(what: string, match: (message: Message) => boolean, since: number, ms: number): Promise<Message> {
    const seen = events.slice(since).find(match);
    if (seen) return Promise.resolve(seen);
    if (ended) return Promise.reject(ended);
    return new Promise<Message>((resolve, reject) => {
      const waiter: Waiter = {
        match,
        resolve,
        reject,
        timer: setTimeout(() => {
          waiters.delete(waiter);
          reject(new NoAnswer(`Chrome gave no ${what} within ${ms / 1000} seconds.`));
        }, ms),
      };
      waiters.add(waiter);
    });
  }

  return { events, requests, call, waitFor, end };
}

/**
 * One tab. `newTab` gives it a browsing context of its own, with its own
 * cookie jar; `besideIt` and `opened` give tabs that share that context.
 */
export type ChromeTab = {
  /** Sets each cookie as the app sets its session cookie, for `base`, without showing any of them. */
  setCookies: (base: string, cookies: Iterable<readonly [string, string]>) => Promise<void>;
  /**
   * Loads `url` and returns what the page reported, once Next.js's bootstrap
   * has run, React has taken over the page, `until` (an expression) holds
   * when given, and the page's requests have settled, then for half a
   * second more. With `watchLate`, which only the page check passes, it
   * watches the page for a violation instead, until the first one or a
   * deadline (`afterLoad`). `then` (an expression) is run in the page once
   * it is ready, before its requests have settled; `onceSettled` (another)
   * once they have, just before that last wait: the check's own test causes
   * a late violation with it (USE-259). Also where the tab is then
   * (`pathname`, `origin`), and what answered the load itself (`answer`).
   */
  open: (url: string, options?: { until?: string; then?: string; onceSettled?: string; watchLate?: boolean }) => Promise<PageReport & { pathname: string; origin: string; answer: DocumentAnswer | null }>;
  /** Hands the page's timer a string, which the page's policy must refuse, and returns whether it ran and what was reported. */
  refuseStringTimer: () => Promise<PageReport & { ran: boolean }>;
  /** Loads `url`, which need not be the app's, and waits until `until` (an expression) holds. */
  load: (url: string, until: string, limits?: LoadLimits) => Promise<void>;
  /** Evaluates `expression` in the page as if just after a tap, so that it may open a tab; returns its value, awaited. */
  run: (expression: string) => Promise<unknown>;
  /** Waits until `expression` holds in the page, whatever loads meanwhile. */
  waitFor: (expression: string, what: string) => Promise<void>;
  /** Presses Tab as a keyboard does, so that what it reaches has keyboard focus (`:focus-visible`). */
  pressTab: () => Promise<void>;
  /** The name Chrome's accessibility tree gives the element that `expression` evaluates to: what a screen reader is told. */
  accessibleName: (expression: string) => Promise<string>;
  /**
   * From now on in this tab: a touch screen as its only pointer, as on a
   * phone (`(pointer: coarse)` and `(hover: none)`), or not; and "reduce
   * motion" asked for, or not.
   */
  emulate: (options: { touch: boolean; reducedMotion: boolean }) => Promise<void>;
  /** One finger, which comes down on the first point, moves through the others, and lifts at the last. */
  touch: (points: readonly { x: number; y: number }[]) => Promise<void>;
  /** The document's navigation timing entry, as the share page reads it, or null when it has none. */
  navigation: () => Promise<NavigationEntry | null>;
  /** Every request the tab's pages have sent since the tab was made, oldest first. */
  requests: () => SentRequest[];
  /** From the next page load on: an Android phone's user agent, and the installed app's window (`APP_WINDOW`). */
  actAsAndroidApp: () => Promise<void>;
  /**
   * A new tab in this tab's browsing context: the same cookies, storage and
   * service worker, as a second tab is in one browser. `behind`: opened
   * behind the tab in front and never shown, as by a command-click.
   */
  besideIt: (options?: { behind?: boolean }) => Promise<ChromeTab>;
  /** Puts this tab in front, as the one a person is using. A page in a tab behind it is hidden, and the share page draws nothing while hidden. */
  bringToFront: () => Promise<void>;
  /** The tab that a page in this tab's browsing context opened, such as for a form with `target="_blank"`, once it appears. */
  opened: () => Promise<ChromeTab>;
  /**
   * Takes the service worker of this tab's browsing context off the network,
   * or puts it back: its own requests then fail as on a phone with no
   * signal, while the pages' loads, which it answers, still reach it. Starts
   * the worker first, from the page, which must be the app's.
   */
  setWorkerOffline: (offline: boolean) => Promise<void>;
  /**
   * Stops every service worker of this tab's browsing context, as Chrome does
   * when one has been idle for a while, and returns once none runs. The next
   * event for a worker starts it again.
   */
  stopWorkers: () => Promise<void>;
  /** Whether a service worker of this tab's browsing context runs now. Asking starts none. */
  workerRuns: () => Promise<boolean>;
  /**
   * Sends one DevTools protocol command to this tab, for what the methods
   * above don't cover. The Play listing's screenshots use it for the phone's
   * screen size and the pictures themselves (scripts/play-listing/, USE-215).
   */
  send: <T>(method: string, params?: Record<string, unknown>) => Promise<T>;
};

export type Chrome = {
  /** Chrome's product and version, such as `Chrome/159.0.8154.112`. */
  version: string;
  newTab: () => Promise<ChromeTab>;
  /** Closes Chrome, kills it if it has not gone within 5 seconds, and removes its profile folder. */
  close: () => Promise<void>;
};

export type LaunchOptions = {
  /** As in `chromeArguments`; checked before anything is made. */
  hosts?: readonly string[];
  mouse?: boolean;
  /** How long a start waits for Chrome's first answer: CALL_MS, unless a test of the start itself sets it shorter. */
  startMs?: number;
};

/**
 * The file that asked for Chrome, relative to the working folder: the test
 * file vitest is running (`running`), or outside vitest, as when a script
 * starts Chrome, the first file on `stack` that is neither this one nor a
 * package's. The retry's line names it, so a run's output says which test
 * file's Chrome was started again. The stack alone isn't enough in a test: a
 * helper in another file may ask, from a hook it set up, with no frame of the
 * test file on the stack (tests/built/added-above-clear-page.ts).
 */
export function askedFrom(stack: string, running?: string, here = fileURLToPath(import.meta.url), from = process.cwd()): string {
  if (running) return path.relative(from, running);
  for (const line of stack.split("\n").slice(1)) {
    const found = /(?:^at |\()((?:file:\/\/)?\/[^()\s]+):\d+:\d+\)?$/.exec(line.trim());
    if (!found) continue;
    const file = found[1].startsWith("file://") ? fileURLToPath(found[1]) : found[1];
    if (file === here || file.includes("/node_modules/")) continue;
    return path.relative(from, file);
  }
  return "(a file not on the stack)";
}

/**
 * The test file vitest is running, from vitest's own `expect.getState()`, or
 * nothing outside a vitest worker. Imported only there, since a script that
 * starts Chrome runs without vitest.
 */
async function runningTestFile(): Promise<string | undefined> {
  if (!process.env.VITEST) return undefined;
  try {
    const { expect } = await import("vitest");
    return expect.getState().testPath;
  } catch {
    // A program a test started, which has the test's environment but no vitest of its own.
    return undefined;
  }
}

/**
 * Starts Chrome headless with a new empty profile, and waits until it answers.
 *
 * A Chrome that is still running but has not answered within `startMs` is
 * killed with every process of its profile, the profile removed, and Chrome
 * started once more with a new one (USE-340), after one line on stderr that
 * says so. CI's Chrome hung like this at its start in two runs on 26 December
 * 2026, before any test had run, when every other start in those runs
 * answered. A second start that fails fails the launch, with what each start
 * wrote to stderr. Nothing else is tried again: a Chrome that exits or can't
 * be started is not hung, and anything after Chrome has answered is the
 * test's own.
 */
export async function launchChrome(options: LaunchOptions = {}): Promise<Chrome> {
  // Read now, while the caller is still on the stack.
  const stack = new Error().stack ?? "";
  const caller = askedFrom(stack, await runningTestFile());
  const program = findChrome();
  // Checked before the profile folder is made, so a refusal leaves nothing behind.
  chromeArguments(path.resolve(tmpdir()), options.hosts);
  const startMs = options.startMs ?? CALL_MS;
  let first: StartFailed;
  try {
    return await startChrome(program, options, startMs);
  } catch (error) {
    if (!(error instanceof StartFailed && error.hung)) throw error;
    first = error;
    console.warn(`${caller}: Chrome gave no answer within ${startMs / 1000} seconds of its start, so it was stopped; starting it once more, with a new profile.`);
  }
  try {
    return await startChrome(program, options, startMs);
  } catch (error) {
    if (!(error instanceof StartFailed)) throw error;
    const why = error.hung ? `neither of two starts gave an answer within ${startMs / 1000} seconds` : `the first start gave no answer within ${startMs / 1000} seconds, and the second failed: ${error.reason}`;
    throw new Error(`Chrome did not start from ${program}: ${why}.${stderrPart(first.stderr, " at the first start")}${stderrPart(error.stderr, " at the second start")}`);
  }
}

/** One start of Chrome, in a profile folder of its own. */
async function startChrome(program: string, options: LaunchOptions, startMs: number): Promise<Chrome> {
  // Resolved, so the profile's path begins with exactly what the reaper is told is the temporary folder.
  const temp = path.resolve(tmpdir());
  const profile = mkdtempSync(path.join(temp, "tuckaway-chrome-"));
  const home = path.join(profile, "home");
  mkdirSync(home);
  writeProfilePreferences(profile);
  const child = spawn(program, chromeArguments(profile, options.hosts, options.mouse), { env: chromeEnvironment(home), stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  let stderrTail = "";
  const keepStderr = (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-STDERR_KEPT);
  };
  child.stderr?.on("data", keepStderr);

  const pipe = connect(child.stdio[3] as Writable, child.stdio[4] as Readable);
  const exited = new Promise<void>((resolve) => {
    child.once("exit", (code, signal) => {
      pipe.end(new Error(`Chrome exited (${signal ?? `code ${code}`}).`));
      resolve();
    });
    // A program that cannot be started may never send "exit".
    child.once("error", (error) => {
      pipe.end(new Error(`Chrome could not be started from ${program}: ${error.message}`));
      resolve();
    });
  });
  const running = () => child.exitCode === null && child.signalCode === null && child.pid !== undefined;
  const exitedWithin = async (ms: number) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
    const done = await Promise.race([exited.then(() => true), late]);
    clearTimeout(timer);
    return done;
  };
  const removeProfile = () => rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  const watch = reaperCommand(profile, process.pid, temp);
  const reaper = spawn(watch.file, watch.args, { detached: true, stdio: "ignore", env: watch.env });
  // Without it, close() still removes the folder after a run that ends normally.
  reaper.once("error", () => {});
  reaper.unref();

  // A run that ends without close() leaves no Chrome holding memory. What
  // this cannot remove, the reaper above does.
  const killNow = () => {
    if (running()) child.kill("SIGKILL");
    try {
      removeProfile();
    } catch {
      // The process is ending; nothing can be reported now.
    }
  };
  process.on("exit", killNow);

  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= (async () => {
      if (running()) {
        // Chrome may exit before it answers.
        pipe.call("Browser.close").catch(() => {});
        if (!(await exitedWithin(CLOSE_MS))) {
          child.kill("SIGKILL");
          await exitedWithin(CLOSE_MS);
        }
      }
      process.off("exit", killNow);
      removeProfile();
    })();
    return closing;
  };

  let version: string;
  try {
    version = text((await pipe.call<{ product?: unknown }>("Browser.getVersion", {}, undefined, startMs)).product);
  } catch (error) {
    // A Chrome that has not answered is not asked to close, which would only
    // wait CLOSE_MS for nothing: it is killed, and so is every other process
    // with its profile folder on its command line (as the reaper finds them),
    // so that nothing of this start runs on beside the next.
    const hung = error instanceof NoAnswer && running();
    if (running()) {
      child.kill("SIGKILL");
      await exitedWithin(CLOSE_MS);
    }
    const ofProfile = profile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    spawnSync("pkill", ["-KILL", "-f", ofProfile], { stdio: "ignore", timeout: CLOSE_MS });
    // A killed process takes a moment to go.
    const left = () => spawnSync("pgrep", ["-f", ofProfile], { stdio: "ignore", timeout: CLOSE_MS }).status === 0;
    for (const until = Date.now() + CLOSE_MS; left() && Date.now() < until; ) await sleep(POLL_MS);
    process.off("exit", killNow);
    removeProfile();
    throw new StartFailed(program, (error as Error).message, stderrTail, hung);
  }
  // Started: stderr is read from here on only so that Chrome never waits on a full pipe.
  child.stderr?.off("data", keepStderr);
  child.stderr?.resume();
  stderrTail = "";

  // Every tab this run has attached to, so that a tab a page opens is told apart from them.
  const attached = new Set<string>();

  /** The targets Chrome has now: tabs, and service workers while they run. */
  async function targets(): Promise<TargetInfo[]> {
    const { targetInfos } = await pipe.call<{ targetInfos?: TargetInfo[] }>("Target.getTargets");
    return targetInfos ?? [];
  }

  /** The first target that `match` finds, once Chrome has it. */
  async function targetWhen(what: string, match: (target: TargetInfo) => boolean): Promise<TargetInfo> {
    const deadline = Date.now() + TARGET_MS;
    for (;;) {
      const found = (await targets()).find(match);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`Chrome had no ${what} within ${TARGET_MS / 1000} seconds.`);
      await sleep(POLL_MS);
    }
  }

  async function newTab(): Promise<ChromeTab> {
    const { browserContextId } = await pipe.call<{ browserContextId: string }>("Target.createBrowserContext");
    return tabIn(browserContextId);
  }

  async function tabIn(browserContextId: string, background = false): Promise<ChromeTab> {
    const { targetId } = await pipe.call<{ targetId: string }>("Target.createTarget", { url: "about:blank", browserContextId, background });
    return attach(targetId, browserContextId);
  }

  async function attach(targetId: string, browserContextId: string): Promise<ChromeTab> {
    attached.add(targetId);
    const { sessionId } = await pipe.call<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const attachedAt = pipe.events.length;
    const send = <T>(method: string, params: Record<string, unknown> = {}) => pipe.call<T>(method, params, sessionId);
    for (const domain of ["Page", "Runtime", "Audits", "Network"]) await send(`${domain}.enable`);
    await send("Page.setLifecycleEventsEnabled", { enabled: true });
    await send("Runtime.addBinding", { name: BINDING });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: LISTENER });
    // The service worker's own session, while it is kept off the network: closing it would put the worker back on.
    let worker: { targetId: string; sessionId: string } | null = null;

    /** The expression's value, awaited when it is a promise. `userGesture`: as if just after a tap, which opening a tab needs. */
    async function evaluate(expression: string, userGesture = false): Promise<unknown> {
      const reply = await send<{ result?: { value?: unknown }; exceptionDetails?: { text?: unknown; exception?: { description?: unknown } } }>("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture,
      });
      if (reply.exceptionDetails) {
        const said = text(reply.exceptionDetails.exception?.description) || text(reply.exceptionDetails.text);
        throw new PageThrew(`The page threw while Chrome evaluated ${expression}: ${said.split("\n")[0]}`);
      }
      return reply.result?.value;
    }

    const workerRuns = async () => (await targets()).some((target) => target.type === "service_worker" && target.browserContextId === browserContextId);

    /** A violation as this tab's page reports it, through its listener. */
    const reportedByPage = (message: Message) => message.sessionId === sessionId && message.method === "Runtime.bindingCalled" && message.params?.name === BINDING;
    /** A violation as Chrome lists it for this tab, as an issue. */
    const listedByChrome = (message: Message) =>
      message.sessionId === sessionId && message.method === "Audits.issueAdded" && record(message.params?.issue).code === "ContentSecurityPolicyIssue";

    function reportsSince(since: number): PageReport {
      const mine = pipe.events.slice(since).filter((message) => message.sessionId === sessionId);
      const events = mine
        .filter((message) => message.method === "Runtime.bindingCalled" && message.params?.name === BINDING)
        .map((message): PolicyEvent => {
          // What the page sent is data: anything but the expected object is still a report, never dropped.
          let sent: Record<string, unknown>;
          try {
            sent = record(JSON.parse(text(message.params?.payload)));
          } catch {
            sent = { effectiveDirective: "an unreadable report" };
          }
          return { effectiveDirective: text(sent.effectiveDirective), blockedURI: text(sent.blockedURI), sourceFile: text(sent.sourceFile), lineNumber: count(sent.lineNumber), columnNumber: count(sent.columnNumber) };
        });
      const issues = mine
        .map((message) => record(message.method === "Audits.issueAdded" ? message.params?.issue : undefined))
        .filter((issue) => issue.code === "ContentSecurityPolicyIssue")
        .map((issue): PolicyIssue => {
          const details = record(record(issue.details).contentSecurityPolicyIssueDetails);
          const source = record(details.sourceCodeLocation);
          const file = text(source.url);
          // Chrome counts these from 0; the event counts from 1.
          return {
            type: text(details.contentSecurityPolicyViolationType),
            directive: text(details.violatedDirective),
            blockedURL: text(details.blockedURL),
            sourceFile: file,
            lineNumber: file ? count(source.lineNumber) + 1 : 0,
            columnNumber: file ? count(source.columnNumber) + 1 : 0,
          };
        });
      const exceptions = mine
        .filter((message) => message.method === "Runtime.exceptionThrown")
        .map((message) => {
          const details = record(message.params?.exceptionDetails);
          const said = text(record(details.exception).description) || text(details.text);
          return said.split("\n")[0].slice(0, 200);
        });
      return { events, issues, exceptions };
    }

    /** The page's `document.readyState`, or null when it gives no answer. */
    const readyState = () =>
      pipe
        .call<{ result?: { value?: unknown } }>("Runtime.evaluate", { expression: "document.readyState", returnByValue: true }, sessionId, STATE_MS)
        .then((reply) => text(reply.result?.value), () => null);

    /** Polls `expression` until it is true, for up to `ms`. */
    async function until(expression: string, ms: number, what: string, since: number) {
      const deadline = Date.now() + ms;
      for (;;) {
        // Evaluating can fail while a document is replaced; the deadline decides.
        if ((await evaluate(expression).catch(() => false)) === true) return;
        if (Date.now() > deadline) {
          const reports = reportsSince(since);
          const said = [...reports.events.map(describeEvent), ...reports.issues.map(describeIssue), ...reports.exceptions].join("\n  ");
          throw new Error(`${what} within ${ms / 1000} seconds.\n${describeState(await readyState())}${said ? `\nWhat the page reported:\n  ${said}` : ""}`);
        }
        await sleep(POLL_MS);
      }
    }

    /** Starts loading `url` and waits for its load event; returns where its events start and a matcher for them. */
    async function navigate(url: string, limits: LoadLimits = {}) {
      const since = pipe.events.length;
      const startedAt = Date.now();
      /** The error of a wait that ran out, with what the load was still waiting for. `begun`: the tab shows the page. */
      const explained = async (error: unknown, begun: boolean) => {
        if (!(error instanceof NoAnswer)) return error;
        const requests = () => pipe.requests.of(sessionId, startedAt);
        while (limits.explainOnce && !limits.explainOnce(requests()) && Date.now() < startedAt + LOAD_MS) await sleep(POLL_MS);
        // Before the page is asked, which takes time when it gives no answer.
        const open = describeOpen(requests(), Date.now());
        // Until the page has begun, Chrome passes no question on to the tab, so asking would only cost the time.
        const state = begun ? describeState(await readyState()) : "The page wasn't asked how far it had loaded: it hadn't begun.";
        return new Error(`${error.message}\n${state}\n${open}`);
      };
      // Chrome answers only once the server's answer to the page has begun.
      const navigation = await pipe
        .call<{ frameId: string; loaderId?: string; errorText?: string }>("Page.navigate", { url }, sessionId, limits.navigateMs)
        .catch(async (error: unknown) => Promise.reject(await explained(error, false)));
      if (navigation.errorText) throw new Error(`Chrome could not load ${url}: ${navigation.errorText}`);
      if (!navigation.loaderId) throw new Error(`Chrome loaded ${url} without a new document.`);
      // This navigation's own events: an earlier document's would end the wait too early.
      const ofThisLoad = (name: string) => (message: Message) =>
        message.sessionId === sessionId &&
        message.method === "Page.lifecycleEvent" &&
        message.params?.frameId === navigation.frameId &&
        message.params?.loaderId === navigation.loaderId &&
        message.params?.name === name;
      try {
        await pipe.waitFor(`load event for ${url}`, ofThisLoad("load"), since, limits.loadMs ?? LOAD_MS);
      } catch (error) {
        throw await explained(error, true);
      }
      return { since, ofThisLoad, frameId: navigation.frameId, loaderId: navigation.loaderId };
    }

    /** What answered the load `loaderId` started in `frameId`; null unless Chrome reported exactly one answer. */
    function answerTo(since: number, frameId: string, loaderId: string): DocumentAnswer | null {
      const mine = pipe.events
        .slice(since)
        .filter((message) => message.sessionId === sessionId && message.params?.frameId === frameId && message.params?.loaderId === loaderId && message.params?.type === "Document");
      const answers = mine.filter((message) => message.method === "Network.responseReceived");
      if (answers.length !== 1) return null;
      const response = record(answers[0].params?.response);
      const redirects = mine.filter((message) => message.method === "Network.requestWillBeSent" && message.params?.redirectResponse !== undefined).length;
      return { url: text(response.url), status: count(response.status), redirects };
    }

    return {
      send,

      async setCookies(base, cookies) {
        for (const [name, value] of cookies) {
          const reply = await send<{ success?: boolean }>("Network.setCookie", { name, value, url: `${base}/`, path: "/", secure: true, httpOnly: true, sameSite: "Lax" });
          if (reply.success === false) throw new Error(`Chrome refused the cookie named ${name}.`);
        }
      },

      async open(url, options = {}) {
        const { since, ofThisLoad, frameId, loaderId } = await navigate(url);
        await until(READY, READY_MS, `${url} did not run Next.js's bootstrap and get hydrated by React`, since);
        if (options.until) await until(options.until, READY_MS, `${url} did not reach ${options.until}`, since);
        if (options.then) await evaluate(options.then);
        // Network idle is a bound on the wait, not a condition of the page.
        await pipe.waitFor(`network idle for ${url}`, ofThisLoad("networkIdle"), since, IDLE_MS).catch(() => {});
        if (options.onceSettled) await evaluate(options.onceSettled);
        // The page check watches until the first violation or the deadline:
        // a fixed half second could miss a later one, a false pass (USE-200).
        const wait = afterLoad(options);
        if (wait.watch) await pipe.waitFor(`violation on ${url}`, (message) => reportedByPage(message) || listedByChrome(message), since, wait.ms).catch(() => {});
        else await sleep(wait.ms);
        // Evaluating after the wait also takes in whatever the page sent before it.
        return {
          pathname: text(await evaluate("location.pathname")),
          origin: text(await evaluate("location.origin")),
          answer: answerTo(since, frameId, loaderId),
          ...reportsSince(since),
        };
      },

      async refuseStringTimer() {
        const since = pipe.events.length;
        // Code that Chrome runs for the test is not held to the page's policy;
        // the string it hands to the page's timer is.
        await evaluate(`setTimeout("window.__policyControlRan = true", 0)`);
        // Both reports are waited for, up to a deadline, not for a fixed time:
        // on a busy machine they came after the 300 ms once slept (USE-200).
        await Promise.all([
          pipe.waitFor("report of the refused timer from the page", reportedByPage, since, CONTROL_MS).catch(() => {}),
          pipe.waitFor("issue for the refused timer", listedByChrome, since, CONTROL_MS).catch(() => {}),
        ]);
        return { ran: (await evaluate("window.__policyControlRan === true")) === true, ...reportsSince(since) };
      },

      async load(url, condition, limits = {}) {
        const { since } = await navigate(url, limits);
        await until(condition, limits.untilMs ?? LOAD_MS, `${url} did not reach ${condition}`, since);
      },

      run: (expression) => evaluate(expression, true),

      async waitFor(expression, what) {
        await until(expression, LOAD_MS, what, pipe.events.length);
      },

      async pressTab() {
        for (const type of ["rawKeyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
      },

      async accessibleName(expression) {
        const reply = await send<{ result?: { objectId?: string } }>("Runtime.evaluate", { expression });
        const objectId = reply.result?.objectId;
        if (!objectId) throw new Error(`${expression} is not an element of the page.`);
        try {
          const tree = await send<{ nodes?: { name?: { value?: unknown } }[] }>("Accessibility.getPartialAXTree", { objectId, fetchRelatives: false });
          return text(tree.nodes?.[0]?.name?.value);
        } finally {
          await send("Runtime.releaseObject", { objectId });
        }
      },

      async emulate({ touch, reducedMotion }) {
        await send("Emulation.setTouchEmulationEnabled", touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: reducedMotion ? "reduce" : "no-preference" }] });
      },

      async touch(points) {
        const [first, ...rest] = points;
        if (!first) return;
        await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first] });
        for (const point of rest) await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point] });
        await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      },

      async navigation() {
        const value = await evaluate(`(() => {
          const entry = performance.getEntriesByType("navigation")[0];
          return entry ? { type: entry.type, redirectCount: entry.redirectCount, name: entry.name } : null;
        })()`);
        if (typeof value !== "object" || value === null) return null;
        const entry = record(value);
        return { type: text(entry.type), redirectCount: count(entry.redirectCount), name: text(entry.name) };
      },

      requests() {
        return pipe.events
          .slice(attachedAt)
          .filter((message) => message.sessionId === sessionId && message.method === "Network.requestWillBeSent")
          .map((message) => {
            const request = record(message.params?.request);
            return { method: text(request.method), url: text(request.url) };
          });
      },

      async actAsAndroidApp() {
        await send("Emulation.setUserAgentOverride", { userAgent: ANDROID_USER_AGENT });
        await send("Page.addScriptToEvaluateOnNewDocument", { source: APP_WINDOW });
      },

      besideIt: ({ behind = false } = {}) => tabIn(browserContextId, behind),

      async bringToFront() {
        await send("Page.bringToFront");
      },

      async opened() {
        // The one tab in this context that the test did not make. Not told by its opener: a form or link with
        // target="_blank" opens it without one.
        const tab = await targetWhen("tab opened from this one", (target) => target.type === "page" && target.browserContextId === browserContextId && !attached.has(target.targetId));
        return attach(tab.targetId, browserContextId);
      },

      workerRuns,

      async stopWorkers() {
        await send("ServiceWorker.enable");
        await send("ServiceWorker.stopAllWorkers");
        const deadline = Date.now() + TARGET_MS;
        while (await workerRuns()) {
          if (Date.now() > deadline) throw new Error(`A service worker still ran ${TARGET_MS / 1000} seconds after Chrome was asked to stop them all.`);
          await sleep(POLL_MS);
        }
      },

      async setWorkerOffline(offline) {
        // A worker that has stopped has no target. A message from the page starts it; the app's worker ignores it.
        await evaluate(`navigator.serviceWorker.getRegistrations().then((all) => { for (const one of all) one.active?.postMessage(null); return all.length; })`);
        const running = await targetWhen("running service worker", (target) => target.type === "service_worker" && target.browserContextId === browserContextId);
        if (worker?.targetId !== running.targetId) {
          const { sessionId: workerSession } = await pipe.call<{ sessionId: string }>("Target.attachToTarget", { targetId: running.targetId, flatten: true });
          await pipe.call("Network.enable", {}, workerSession);
          worker = { targetId: running.targetId, sessionId: workerSession };
        }
        await pipe.call("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, worker.sessionId);
      },
    };
  }

  return { version, newTab, close };
}

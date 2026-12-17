import type { MissingToken } from "./check-answers";

// Cloudflare Turnstile in the browser (USE-103, decision 137): the one module
// that loads Cloudflare's script and drives its widget, for the sign-in,
// create-account and delete-account pages. One widget per page, holding one
// live token at a time. A press takes that token, and the widget is reset so
// that it makes the next one: a token works once.
//
// The browser never decides. When there is no token to take, the request
// goes without one, and the sign-in service or the app's server refuses it.
// `take()` says why there was none, so the page can choose its words after a
// refusal (docs/DESIGN.md, "Security check (USE-103)", section 4).
//
// The script comes from Cloudflare on every page load, as Cloudflare
// requires: it is never copied, cached or pinned (threat 238). It is added
// once per document, only on those pages and only while a site key is set,
// with the page's nonce.

export const TURNSTILE_SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/**
 * Narrower than this, `flexible` would overflow: Cloudflare keeps it at least
 * 300px wide, seen with the real widget at 320px (a 272px column) on
 * 17 December 2026. Such a slot gets `compact` instead, chosen once when the
 * widget is drawn (the designer's fallback, section 7).
 */
export const FLEXIBLE_MIN_WIDTH = 300;

/** How long a press waits for a token before it sends the request without one. */
export const TAKE_WAIT_MS = 30_000;

/** The widget's action on each page. Only the server's check on account creation reads it. */
export type BotAction = "sign_in" | "sign_up" | "delete_account";

/** A token to send, or none and why. With no widget on the page there is no reason either. */
export type Taken = { token: string; missing?: undefined } | { token: undefined; missing?: MissingToken };

type Callback = (...args: never[]) => unknown;

/** The options this app renders the widget with: the designer's table, docs/DESIGN.md, "Security check (USE-103)", section 1. */
export type WidgetOptions = {
  sitekey: string;
  action: BotAction;
  appearance: "interaction-only";
  execution: "render";
  size: "flexible" | "compact";
  theme: "auto";
  language: "en";
  "refresh-expired": "auto";
  "refresh-timeout": "auto";
  retry: "auto";
  "retry-interval": number;
  "feedback-enabled": false;
  "response-field": false;
  callback: (token: string) => void;
  "error-callback": Callback;
  "expired-callback": Callback;
  "timeout-callback": Callback;
  "unsupported-callback": Callback;
  "before-interactive-callback": Callback;
  "after-interactive-callback": Callback;
};

/** The part of `window.turnstile` this module uses. */
export type TurnstileApi = {
  render(container: HTMLElement, options: WidgetOptions): string | null | undefined;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

/**
 * Cloudflare's script, added to the document once. It carries the nonce of
 * the page's own scripts, as Cloudflare advises; under 'strict-dynamic' a
 * script the app adds would run without it too. A failed load is forgotten,
 * so the next page that mounts a widget tries again.
 */
export function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  const attempt = new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT_URL;
    script.async = true;
    // Browsers hide the attribute once the page has loaded and keep the value in the property.
    const own = document.querySelector<HTMLScriptElement>("script[nonce]");
    const nonce = own?.nonce || own?.getAttribute("nonce");
    if (nonce) script.setAttribute("nonce", nonce);
    script.addEventListener("load", () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile did not start"))));
    script.addEventListener("error", () => reject(new Error("Turnstile did not load")));
    document.head.append(script);
  });
  loading = attempt;
  attempt.catch(() => {
    if (loading === attempt) loading = null;
  });
  return attempt;
}

export type SecurityCheck = {
  /** Draws the widget in `container`. Returns the function that takes it away again. */
  mount(container: HTMLElement): () => void;
  /** The live token, handed over once, or none and why, after waiting up to TAKE_WAIT_MS. Never rejects. */
  take(): Promise<Taken>;
  /** Whether a press is waiting for a token now. */
  waiting(): boolean;
  /** Called when `waiting()` may have changed. */
  subscribe(listener: () => void): () => void;
  /** Whether Cloudflare's box takes up room on the page, as the slot measures it. */
  setShowing(showing: boolean): void;
};

type Pending = { promise: Promise<Taken>; settle: (taken: Taken) => void; timer: ReturnType<typeof setTimeout> };

/**
 * One widget's state. `loadApi` is for tests; the page loads Cloudflare's
 * script. Nothing here holds or logs a token longer than until it is taken.
 */
export function createSecurityCheck({
  siteKey,
  action,
  loadApi = loadTurnstile,
  waitMs = TAKE_WAIT_MS,
}: {
  siteKey: string;
  action: BotAction;
  loadApi?: () => Promise<TurnstileApi>;
  waitMs?: number;
}): SecurityCheck {
  let api: TurnstileApi | null = null;
  let widgetId: string | null = null;
  // `failed`: the script did not load, the widget is in error, or the browser
  // is one Cloudflare does not support. Cloudflare retries by itself, so a
  // token can still come after it.
  let status: "loading" | "ready" | "failed" = "loading";
  let token: string | null = null;
  let interactive = false;
  let showing = false;
  let pending: Pending | null = null;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  /** Hands a token over once, and has the widget make the next one. */
  function handOver(value: string): Taken {
    token = null;
    if (api && widgetId !== null) {
      try {
        api.reset(widgetId);
      } catch {
        // The next press then waits, and goes without a token if none comes.
      }
    }
    return { token: value };
  }

  function settle(taken: Taken) {
    if (!pending) return;
    const { settle: resolve, timer } = pending;
    pending = null;
    clearTimeout(timer);
    resolve(taken);
    notify();
  }

  function failed() {
    status = "failed";
    token = null;
    interactive = false;
    settle({ token: undefined, missing: "unavailable" });
  }

  const options: Omit<WidgetOptions, "sitekey" | "action" | "size"> = {
    appearance: "interaction-only",
    execution: "render",
    theme: "auto",
    language: "en",
    "refresh-expired": "auto",
    "refresh-timeout": "auto",
    retry: "auto",
    "retry-interval": 8000,
    // Nothing more goes to Cloudflare than the check needs (the designer's choice).
    "feedback-enabled": false,
    "response-field": false,
    callback: (value: string) => {
      status = "ready";
      interactive = false;
      if (typeof value !== "string" || value === "") return;
      if (pending) settle(handOver(value));
      else token = value;
    },
    // A falsy answer leaves Cloudflare's own retry and logging as they are.
    "error-callback": () => {
      failed();
      return false;
    },
    "unsupported-callback": () => failed(),
    "expired-callback": () => {
      // `refresh-expired: auto` makes a new one.
      token = null;
    },
    "timeout-callback": () => {
      // The box went unanswered; `refresh-timeout: auto` shows it again.
      token = null;
    },
    "before-interactive-callback": () => {
      interactive = true;
    },
    "after-interactive-callback": () => {
      interactive = false;
    },
  };

  return {
    mount(container) {
      let live = true;
      status = "loading";
      loadApi().then(
        (loaded) => {
          if (!live) return;
          api = loaded;
          try {
            const width = container.getBoundingClientRect().width;
            const size = width > 0 && width < FLEXIBLE_MIN_WIDTH ? "compact" : "flexible";
            widgetId = loaded.render(container, { sitekey: siteKey, action, size, ...options }) ?? null;
          } catch {
            widgetId = null;
          }
          if (widgetId === null) failed();
        },
        () => {
          if (live) failed();
        },
      );
      return () => {
        live = false;
        if (api && widgetId !== null) {
          try {
            api.remove(widgetId);
          } catch {
            // Already gone with its page.
          }
        }
        widgetId = null;
        token = null;
        interactive = false;
        status = "loading";
      };
    },

    take() {
      if (token !== null) return Promise.resolve(handOver(token));
      if (status === "failed") return Promise.resolve<Taken>({ token: undefined, missing: "unavailable" });
      if (pending) return pending.promise;
      let resolve!: (taken: Taken) => void;
      const promise = new Promise<Taken>((done) => {
        resolve = done;
      });
      const timer = setTimeout(() => settle({ token: undefined, missing: showing || interactive ? "unfinished" : "unavailable" }), waitMs);
      pending = { promise, settle: resolve, timer };
      notify();
      return promise;
    },

    waiting: () => pending !== null,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    setShowing(value) {
      showing = value;
    },
  };
}

/** For a page with no site key: never a token, and no reason, so a refusal gets the one "later" wording. */
export const NO_CHECK: Pick<SecurityCheck, "take"> = { take: async () => ({ token: undefined }) };

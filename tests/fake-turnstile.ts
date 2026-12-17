import type { TurnstileApi, WidgetOptions } from "@/lib/auth/security-check";

// A stand-in for Cloudflare's Turnstile script in page tests (USE-103). Put
// on `window.turnstile`, it is what the page's widget code finds, so no
// script is added and nothing reaches Cloudflare. With `tokens`, it hands out
// the next one as Cloudflare would: once drawn, and again after each reset.

export type FakeTurnstile = TurnstileApi & {
  renders: number;
  resets: number;
  removes: number;
  containers: HTMLElement[];
  options: WidgetOptions | null;
  /** Cloudflare makes a token. */
  issue(token: string): void;
  /** Cloudflare's widget fails, as when its frame can't load. */
  fail(): void;
};

export function installFakeTurnstile({ tokens = [] }: { tokens?: string[] } = {}): FakeTurnstile {
  const queue = [...tokens];
  const next = () => {
    const token = queue.shift();
    if (token !== undefined) queueMicrotask(() => fake.issue(token));
  };
  const fake: FakeTurnstile = {
    renders: 0,
    resets: 0,
    removes: 0,
    containers: [],
    options: null,
    render(container, options) {
      fake.renders += 1;
      fake.containers.push(container);
      fake.options = options;
      next();
      return `widget-${fake.renders}`;
    },
    reset() {
      fake.resets += 1;
      next();
    },
    remove() {
      fake.removes += 1;
    },
    issue(token) {
      fake.options?.callback(token);
    },
    fail() {
      fake.options?.["error-callback"]();
    },
  };
  window.turnstile = fake;
  return fake;
}

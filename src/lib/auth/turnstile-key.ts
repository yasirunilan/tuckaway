// The security check's site key (USE-103), `TURNSTILE_SITE_KEY`. Not secret:
// Cloudflare's widget shows it to every visitor. It is read when each request
// is handled, by the pages, which hand it to the widget, and by the proxy,
// which adds Cloudflare to the content security policy only while it is set,
// so the widget and the policy always come from one value. Not
// `NEXT_PUBLIC_`: a build-time value could differ from the one the proxy
// reads, and `pnpm test:built` sets it for each app it starts.

/** Cloudflare's site keys are short and of these characters. Anything else could reach the page and the policy. */
const SITE_KEY_SHAPE = /^[0-9A-Za-z_-]{1,100}$/;

let reported = false;

/**
 * The site key, or null when the check is off: unset, blank, or in any other
 * form. A value in another form is reported once per process with one fixed
 * line that never holds the value.
 */
export function turnstileSiteKey(value: string | undefined, log: (line: string) => void = (line) => console.error(line)): string | null {
  const key = value?.trim() ?? "";
  if (key === "") return null;
  if (SITE_KEY_SHAPE.test(key)) return key;
  if (!reported) {
    reported = true;
    log("TURNSTILE_SITE_KEY is not a site key; the security check is off. See .env.example.");
  }
  return null;
}

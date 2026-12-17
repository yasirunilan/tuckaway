import { describe, expect, it } from "vitest";

import { COMPANION_HEADERS, contentSecurityPolicy, CSP_HEADER, fixedSecurityHeaders, HSTS_HEADER, StorageOriginError, storageOrigin } from "./headers";

// The policy is written out here in full, character for character. A source
// added, removed or loosened in the module fails this file; change both on
// purpose, and say why in docs/THREAT_MODEL.md.

const NONCE = "AAECAwQFBgcICQoLDA0ODxAR";
const STORAGE = "https://abcdefgh.supabase.co";

const PRODUCTION =
  "default-src 'self'; " +
  `script-src 'self' 'nonce-${NONCE}' 'strict-dynamic'; ` +
  "style-src 'self'; " +
  "img-src 'self' blob:; " +
  `connect-src 'self' ${STORAGE}; ` +
  "font-src 'self'; object-src 'none'; frame-src 'none'; worker-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

const FIXED = PRODUCTION.replace(`'self' 'nonce-${NONCE}' 'strict-dynamic'`, "'none'");

/** Directive name to sources, for comparing two policies directive by directive. */
function directives(policy: string): Map<string, string[]> {
  return new Map(policy.split("; ").map((part) => { const [name, ...sources] = part.split(" "); return [name, sources]; }));
}

describe("the production policy", () => {
  it("is exactly the written-out policy", () => {
    expect(contentSecurityPolicy({ nonce: NONCE, storageOrigin: STORAGE, development: false, turnstile: false })).toBe(PRODUCTION);
  });

  // USE-119: "Continue with Google" is a link and two redirects, its G a file
  // of the app's own, and its font served by the app, so the policy names no
  // address of Google's and form-action stays 'self'.
  it("names no Google address for Continue with Google", () => {
    for (const nonce of [NONCE, null]) {
      const policy = contentSecurityPolicy({ nonce, storageOrigin: STORAGE, development: false, turnstile: false });
      expect(policy).not.toMatch(/google|gstatic|googleapis/i);
      expect(directives(policy).get("form-action")).toEqual(["'self'"]);
    }
  });

  it("allows no script at all in its fixed form, which has no nonce", () => {
    expect(contentSecurityPolicy({ nonce: null, storageOrigin: STORAGE, development: false, turnstile: false })).toBe(FIXED);
  });

  it.each([
    ["with a nonce", NONCE],
    ["fixed", null],
  ])("never holds a loosening source (%s)", (_what, nonce) => {
    for (const storage of [STORAGE, "http://127.0.0.1:54321", null]) {
      const policy = contentSecurityPolicy({ nonce, storageOrigin: storage, development: false, turnstile: false });
      for (const loose of ["'unsafe-inline'", "'unsafe-eval'", "'unsafe-hashes'", "'wasm-unsafe-eval'", "data:", "filesystem:", "*"]) {
        expect(policy.split(/[ ;]+/)).not.toContain(loose);
      }
      // A bare scheme would allow every site on it.
      expect(policy).not.toMatch(/(^|\s)(https?:|wss?:)(;|\s|$)/);
    }
  });

  it("has no storage origin when the setting is unset, and nothing else changes", () => {
    const without = contentSecurityPolicy({ nonce: NONCE, storageOrigin: null, development: false, turnstile: false });
    expect(without).toBe(PRODUCTION.replaceAll(` ${STORAGE}`, ""));
  });

  it("puts the Supabase origin in connect-src only: no picture loads from storage (USE-130)", () => {
    const parsed = directives(PRODUCTION);
    const holding = [...parsed].filter(([, sources]) => sources.includes(STORAGE)).map(([name]) => name);
    expect(holding).toEqual(["connect-src"]);
  });

  it("refuses a nonce that is not base64 of at least 16 bytes, so a nonce cannot add a source", () => {
    for (const nonce of ["", "short", `${NONCE}' 'unsafe-inline`, `${NONCE}; script-src *`, "x".repeat(21), `${NONCE} `]) {
      expect(() => contentSecurityPolicy({ nonce, storageOrigin: null, development: false, turnstile: false })).toThrow();
    }
  });
});

// USE-103: with a site key set, exactly two additions, written out in full;
// without one, the policy above, byte for byte.
const WITH_CHECK =
  "default-src 'self'; " +
  `script-src 'self' 'nonce-${NONCE}' 'strict-dynamic' https://challenges.cloudflare.com; ` +
  "style-src 'self'; " +
  "img-src 'self' blob:; " +
  `connect-src 'self' ${STORAGE}; ` +
  "font-src 'self'; object-src 'none'; frame-src https://challenges.cloudflare.com; worker-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

describe("the production policy with the security check on (USE-103)", () => {
  it("is exactly the written-out policy", () => {
    expect(contentSecurityPolicy({ nonce: NONCE, storageOrigin: STORAGE, development: false, turnstile: true })).toBe(WITH_CHECK);
  });

  it("differs from the policy without it in script-src and frame-src only, each by Cloudflare's one origin", () => {
    const on = directives(WITH_CHECK);
    const off = directives(PRODUCTION);
    const changed = [...on].filter(([name, sources]) => sources.join(" ") !== off.get(name)?.join(" "));
    expect(Object.fromEntries(changed)).toEqual({
      "script-src": ["'self'", `'nonce-${NONCE}'`, "'strict-dynamic'", "https://challenges.cloudflare.com"],
      "frame-src": ["https://challenges.cloudflare.com"],
    });
    expect([...on.keys()]).toEqual([...off.keys()]);
    // Pre-clearance stays off: nothing of the page's own goes to Cloudflare.
    expect(on.get("connect-src")).toEqual(off.get("connect-src"));
  });

  it("never holds a loosening source", () => {
    for (const loose of ["'unsafe-inline'", "'unsafe-eval'", "'unsafe-hashes'", "'wasm-unsafe-eval'", "data:", "*", "https:", "https://*.cloudflare.com"]) {
      expect(WITH_CHECK.split(/[ ;]+/)).not.toContain(loose);
    }
  });

  it("adds nothing to the fixed form, which runs no script", () => {
    expect(contentSecurityPolicy({ nonce: null, storageOrigin: STORAGE, development: false, turnstile: true })).toBe(FIXED);
    expect(fixedSecurityHeaders({ storageOrigin: STORAGE, development: false })[0].value).toBe(FIXED);
  });

  it("adds the same two sources under next dev", () => {
    const dev = directives(contentSecurityPolicy({ nonce: NONCE, storageOrigin: STORAGE, development: true, turnstile: true }));
    expect(dev.get("script-src")).toEqual(["'self'", `'nonce-${NONCE}'`, "'strict-dynamic'", "https://challenges.cloudflare.com", "'unsafe-eval'"]);
    expect(dev.get("frame-src")).toEqual(["https://challenges.cloudflare.com"]);
  });
});

describe("the development policy", () => {
  it("differs from production only by eval, inline styles and data: images", () => {
    const dev = directives(contentSecurityPolicy({ nonce: NONCE, storageOrigin: STORAGE, development: true, turnstile: false }));
    const prod = directives(PRODUCTION);
    const changed = [...dev].filter(([name, sources]) => sources.join(" ") !== prod.get(name)?.join(" "));
    expect(Object.fromEntries(changed)).toEqual({
      "script-src": ["'self'", `'nonce-${NONCE}'`, "'strict-dynamic'", "'unsafe-eval'"],
      "style-src": ["'self'", "'unsafe-inline'"],
      "img-src": ["'self'", "blob:", "data:"],
    });
    expect([...dev.keys()]).toEqual([...prod.keys()]);
  });
});

describe("storageOrigin", () => {
  it.each([
    ["https://abcdefgh.supabase.co", "https://abcdefgh.supabase.co"],
    ["https://abcdefgh.supabase.co/", "https://abcdefgh.supabase.co"],
    ["https://abcdefgh.supabase.co/rest/v1?x=1#y", "https://abcdefgh.supabase.co"],
    ["https://Storage.Example.org:8443", "https://storage.example.org:8443"],
    ["http://127.0.0.1:54321", "http://127.0.0.1:54321"],
    ["http://localhost:54321", "http://localhost:54321"],
    ["http://[::1]:54321", "http://[::1]:54321"],
  ])("keeps only the origin of %s", (value, origin) => {
    expect(storageOrigin(value)).toBe(origin);
  });

  it.each([undefined, "", "   "])("is null when the setting is unset or blank (%j)", (value) => {
    expect(storageOrigin(value)).toBeNull();
  });

  it.each([
    "/storage/v1",
    "abcdefgh.supabase.co",
    "http://abcdefgh.supabase.co",
    "http://10.0.0.5:54321",
    "ftp://abcdefgh.supabase.co",
    "javascript:alert(1)",
    "data:text/plain,x",
    "https://user:pass@abcdefgh.supabase.co",
    "https://user@abcdefgh.supabase.co",
    "https://a b.supabase.co",
    "https://abc.supabase.co;script-src *",
    "https://abc.supabase.co'",
    "https://*.supabase.co",
    "https://xn--ab_c.example",
  ])("refuses %s, naming the setting and not the value", (value) => {
    let error: unknown;
    try {
      storageOrigin(value);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(StorageOriginError);
    const message = (error as Error).message;
    expect(message).toContain("NEXT_PUBLIC_SUPABASE_URL");
    expect(message).not.toContain(value);
  });
});

describe("the headers sent on every path", () => {
  it("are the fixed policy, the four companions and HSTS, each once", () => {
    const headers = fixedSecurityHeaders({ storageOrigin: STORAGE, development: false });
    expect(headers).toEqual([
      { key: CSP_HEADER, value: FIXED },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "same-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
      { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
    ]);
    expect(new Set(headers.map(({ key }) => key.toLowerCase())).size).toBe(headers.length);
    expect(COMPANION_HEADERS).toEqual(headers.slice(1, -1));
    expect(HSTS_HEADER).toEqual(headers.at(-1));
  });

  // The owner's decision of 9 December 2026 (USE-94): subdomains yes, preload
  // no. Adding preload commits the domain for a long time and needs its own
  // decision; a max-age under a year would undercut what Vercel sent before.
  it("sends HSTS for two years with includeSubDomains and without preload", () => {
    const directives = HSTS_HEADER.value.split(";").map((part) => part.trim().toLowerCase());
    expect(directives).toContain("includesubdomains");
    expect(directives).not.toContain("preload");
    const maxAge = Number(directives.find((part) => part.startsWith("max-age="))?.slice("max-age=".length));
    expect(maxAge).toBeGreaterThanOrEqual(31_536_000);
  });

  it("leaves HSTS out under next dev, and nothing else changes but the policy", () => {
    const dev = fixedSecurityHeaders({ storageOrigin: STORAGE, development: true });
    expect(dev.map(({ key }) => key)).not.toContain(HSTS_HEADER.key);
    expect(dev.slice(1)).toEqual(COMPANION_HEADERS);
  });
});

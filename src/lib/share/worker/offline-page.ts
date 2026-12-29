import { offlinePagePolicy } from "@/lib/security/headers";

import { isShareId } from "../store";

// The page shown when /share cannot be loaded because the device is offline.
// It is built here, never by the server, and carries its own policy: no
// script, nothing loaded, and only this one style block, by its hash.
//
// So a screen reader is told by the markup and the style alone (USE-360):
// `autofocus` starts it at the heading, and the alert, which only a screen
// reader meets, is hidden for the page's first 2 seconds. An alert that is
// there from the start is lost: TalkBack is still landing on the page then,
// and each landing drops a line of more than 30 characters that waits to be
// spoken. The delays in QA's log and in TalkBack's public source make 1,559ms
// at the worst, worked out and not measured on this page.
const OFFLINE_STYLE =
  ":root{color-scheme:light dark;--background:#FAF7F2;--foreground:#1F1B16;--muted:#6B6257;--danger:#A3271F;--accent:#2F5D50;--accent-hover:#264D42;--on-accent:#FFFFFF;--border:#E4DDD1}" +
  "@media (prefers-color-scheme:dark){:root{--background:#1A1714;--foreground:#EFE9E0;--muted:#A99F92;--danger:#F2A69E;--accent:#8FC7B4;--accent-hover:#A6D6C5;--on-accent:#12241E;--border:#3A342D}}" +
  "body{margin:0;background:var(--background);color:var(--foreground);font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
  "header{border-bottom:1px solid var(--border)}" +
  ".bar,main{max-width:640px;margin:0 auto;padding:0 24px}.bar{padding:0 16px}@media (min-width:768px){.bar,main{padding:0}}" +
  ".bar{min-height:3.5rem;display:flex;align-items:center;gap:10px;font-family:Georgia,serif;font-size:1.125rem;font-weight:500}.bar svg{flex-shrink:0}" +
  "main{padding-top:48px;padding-bottom:24px}" +
  ".status{display:flex;align-items:center;min-height:40px;margin:0;color:var(--danger);font-size:0.875rem;font-weight:500;line-height:1.4}" +
  "h1{margin:8px 0 0;font-family:Georgia,serif;font-size:1.5rem;font-weight:500;line-height:1.25}" +
  ".body{margin:12px 0 0;color:var(--muted);font-size:0.9375rem;line-height:1.5}" +
  ".button{display:flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:3.25rem;margin-top:24px;padding:0 16px;border-radius:10px;background:var(--accent);color:var(--on-accent);font-size:1rem;font-weight:500;text-decoration:none}" +
  ".button{scroll-margin:8px}.button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}" +
  "h1:focus{outline:none}" +
  ".alert{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;animation:alert 0s 2s both}" +
  "@keyframes alert{from{visibility:hidden}}" +
  "html{-webkit-tap-highlight-color:transparent}" +
  ".button{transition:background-color 100ms cubic-bezier(0.2,0,0,1),scale 100ms cubic-bezier(0.2,0,0,1)}" +
  ".button:active{background:var(--accent-hover)}" +
  "@media (prefers-reduced-motion:no-preference){.button:active{scale:0.98}}";
// The app icon before the wordmark, from docs/design/logo/icon.svg, as decoration (src/components/app-icon.tsx).
const OFFLINE_ICON =
  '<svg width="32" height="32" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
  '<rect width="48" height="48" rx="10.5" fill="#2F5D50"/>' +
  '<path fill="#FAF7F2" fill-rule="evenodd" d="M12 12H18A6 6 0 0 0 30 12H36A3 3 0 0 1 39 15V33A3 3 0 0 1 36 36H12A3 3 0 0 1 9 33V15A3 3 0 0 1 12 12Z M15 21H33V33H15Z M18 24H30V27L27 30H18Z"/></svg>';
/** OFFLINE_STYLE's SHA-256, base64, which the page's policy allows; ../sw.test.ts checks it. */
const OFFLINE_STYLE_HASH = "FdhhVejW32pONO1YvBPP3jfSyy+bMDPc+gRd9pselvU=";

export function offlinePage(id: string | null): Response {
  // Only an id of the fixed shape goes into the page; anything else gets the bare address.
  const again = isShareId(id) ? `/share?id=${id}` : "/share";
  const heading = "This wasn&#39;t saved";
  const reason = "Your phone is offline. Connect to the internet, then tap Try again.";
  const html =
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>Save · Tuckaway</title><style>" +
    OFFLINE_STYLE +
    '</style></head><body><header><p class="bar">' +
    OFFLINE_ICON +
    "Tuckaway</p></header><main>" +
    '<p class="status">Not saved</p><h1 tabindex="-1" autofocus>' +
    heading +
    '</h1><p class="body">' +
    reason +
    "</p>" +
    '<a class="button" href="' +
    again +
    '">Try again</a><p class="alert" role="alert">' +
    heading +
    ". " +
    reason +
    "</p></main></body></html>";
  return new Response(html, {
    status: 503,
    headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": offlinePagePolicy(OFFLINE_STYLE_HASH), "cache-control": "no-store" },
  });
}

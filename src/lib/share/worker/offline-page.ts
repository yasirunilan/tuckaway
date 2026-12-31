import { offlinePagePolicy } from "@/lib/security/headers";

import { ENDED_WHY, FULL_TEXT, KEPT_STATUS, keptSaid, keptView, type KeptWhy } from "../kept-words";
import { failView, type FailCause } from "../screen";
import { isShareId, type ShareNow } from "../store";

// The page the worker shows when /share can't be loaded: the phone is
// offline, or the server can't be reached. It is built here, never by the
// server, from fixed words alone: nothing that was shared is on it. It carries
// its own policy: nothing loaded, this one style block and this one script,
// each by its hash.
//
// Each thing it can say of the share is a <section>. For a share that no page
// has shown before (USE-404) the worker needs to know how this page was
// loaded, which only the page can tell, so it is drawn with every answer
// hidden. The script reports, and shows the worker's answer. "Not saved" shows
// by itself after 2 seconds, so the page is never left blank.
//
// A screen reader starts at the heading. What it is told besides comes 2
// seconds after a section shows (USE-360): an alert or a line that is there
// from the start is lost, because TalkBack is still landing on the page then,
// and each landing drops a line of more than 30 characters that waits to be
// spoken. The delays in QA's log and in TalkBack's public source make 1,559ms
// at the worst, worked out and not measured on this page. "Not saved" is an
// alert that the style reveals, which needs no script. "Kept" is said
// politely: the script fills in a status line.
const OFFLINE_STYLE =
  ":root{color-scheme:light dark;--background:#FAF7F2;--foreground:#1F1B16;--muted:#6B6257;--danger:#A3271F;--pending:#7A4F00;--accent:#2F5D50;--accent-hover:#264D42;--accent-tint:#E4EEE9;--on-accent:#FFFFFF;--border:#E4DDD1}" +
  "@media (prefers-color-scheme:dark){:root{--background:#1A1714;--foreground:#EFE9E0;--muted:#A99F92;--danger:#F2A69E;--pending:#E0B565;--accent:#8FC7B4;--accent-hover:#A6D6C5;--accent-tint:#24352F;--on-accent:#12241E;--border:#3A342D}}" +
  "body{margin:0;background:var(--background);color:var(--foreground);font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
  "header{border-bottom:1px solid var(--border)}" +
  ".bar,main{max-width:640px;margin:0 auto;padding:0 24px}.bar{padding:0 16px}@media (min-width:768px){.bar,main{padding:0}}" +
  ".bar{min-height:3.5rem;display:flex;align-items:center;gap:10px;font-family:Georgia,serif;font-size:1.125rem;font-weight:500}.bar svg{flex-shrink:0}" +
  "main{padding-top:48px;padding-bottom:24px}" +
  ".status{display:flex;align-items:center;min-height:40px;margin:0;color:var(--danger);font-size:0.875rem;font-weight:500;line-height:1.4}" +
  ".kept{color:var(--pending)}.saved{color:var(--foreground)}.saved .mark{border-radius:50%;background:var(--accent-tint);color:var(--accent)}" +
  ".mark{display:flex;flex-shrink:0;align-items:center;justify-content:center;width:40px;height:40px;margin-right:12px}" +
  "h1{margin:8px 0 0;font-family:Georgia,serif;font-size:1.5rem;font-weight:500;line-height:1.25}" +
  ".body{margin:12px 0 0;color:var(--muted);font-size:0.9375rem;line-height:1.5}" +
  ".button{display:flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:3.25rem;margin-top:24px;padding:0 16px;border-radius:10px;background:var(--accent);color:var(--on-accent);font-size:1rem;font-weight:500;text-decoration:none}" +
  ".button{scroll-margin:8px}.button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}" +
  "h1:focus{outline:none}" +
  ".alert,.said{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}" +
  ".alert{animation:alert 0s 2s both}@keyframes alert{from{visibility:hidden}}" +
  ".later{animation:alert 0s 2s both}.later .alert{animation-delay:4s}" +
  "html{-webkit-tap-highlight-color:transparent}" +
  ".button{transition:background-color 100ms cubic-bezier(0.2,0,0,1),scale 100ms cubic-bezier(0.2,0,0,1)}" +
  ".button:active{background:var(--accent-hover)}" +
  "@media (prefers-reduced-motion:no-preference){.button:active{scale:0.98}}";
// The app icon before the wordmark, from docs/design/logo/icon.svg, as decoration (src/components/app-icon.tsx).
const OFFLINE_ICON =
  '<svg width="32" height="32" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
  '<rect width="48" height="48" rx="10.5" fill="#2F5D50"/>' +
  '<path fill="#FAF7F2" fill-rule="evenodd" d="M12 12H18A6 6 0 0 0 30 12H36A3 3 0 0 1 39 15V33A3 3 0 0 1 36 36H12A3 3 0 0 1 9 33V15A3 3 0 0 1 12 12Z M15 21H33V33H15Z M18 24H30V27L27 30H18Z"/></svg>';

/**
 * The page's one script. It stores nothing, asks no server for anything and
 * writes only the page's own words. It
 * - reports how the page was loaded, for a share that no page has shown
 *   before, and shows the section that the worker answers with. An answer that
 *   comes after the 2 seconds still counts;
 * - fills in the status line, 2 seconds after a section that has words for it;
 * - loads the address again once the connection is back, once the page is seen
 *   again with a connection, or once the worker tells that this share is saved
 *   or ended. Then the share page takes over. Never as the page loads.
 */
const OFFLINE_SCRIPT =
  '(function(){"use strict";' +
  "var worker=navigator.serviceWorker,id=new URLSearchParams(location.search).get(\"id\"),sections=document.querySelectorAll(\"section\"),later=document.querySelector(\".later\"),away=false,limit,channel,load;" +
  "function again(){location.reload()}" +
  'function say(section){var words=section.getAttribute("data-said");if(words)setTimeout(function(){if(!section.hidden)document.querySelector(".said").textContent=words},2000)}' +
  "function show(state){var i,shown=null;" +
  'for(i=0;i<sections.length;i++)if(sections[i].getAttribute("data-state")===state)shown=sections[i];' +
  // Saved or ended since: loaded again, the page says that.
  "if(!shown)return again();" +
  "if(!shown.hidden)return;" +
  "for(i=0;i<sections.length;i++)sections[i].hidden=sections[i]!==shown;" +
  'shown.querySelector("h1").focus();say(shown)}' +
  'if(later){later.hidden=true;later.className="";' +
  'limit=setTimeout(function(){show("not_kept")},2000);' +
  "if(worker&&worker.controller){channel=new MessageChannel();" +
  'load=performance.getEntriesByType("navigation")[0]||{};' +
  "channel.port1.onmessage=function(event){clearTimeout(limit);show(event.data)};" +
  'worker.controller.postMessage({type:"facts",id:id,navigation:{type:load.type,redirectCount:load.redirectCount,name:load.name},standalone:matchMedia("(display-mode: standalone)").matches,userAgent:navigator.userAgent,maxTouchPoints:navigator.maxTouchPoints},[channel.port2])}' +
  "}else say(sections[0]);" +
  'if(worker){worker.addEventListener("message",function(event){var news=event.data;if(news&&news.type==="tuckaway-share"&&news.id===id&&(news.state==="saved"||news.state==="ended"))again()});worker.startMessages()}' +
  'addEventListener("online",again);' +
  'document.addEventListener("visibilitychange",function(){if(document.visibilityState==="hidden")away=true;else if(away&&navigator.onLine)again()})' +
  "})();";

/** The SHA-256 of each, base64, which the page's policy allows; ../sw.test.ts checks them. */
const OFFLINE_STYLE_HASH = "+pX5ShT2+OF6D08tKz43uzn3hFC/gCohjISoCaRM/jw=";
const OFFLINE_SCRIPT_HASH = "+q8mVAIWAIf17XPQ6+9c5BlGN4uqGcOWnNHpgd2kpAg=";

const text = (words: string) => words.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

// The app's own icons (src/components/icons.tsx), beside words that say the same.
const icon = (size: number, shape: string) =>
  `<span class="mark"><svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${shape}</svg></span>`;
const CLOCK = icon(20, '<circle cx="10" cy="10" r="7.25"/><path d="M10 6v4l2.5 1.5"/>');
const CHECK = icon(24, '<path d="m5 10.5 3.5 3.5L15 6.5"/>');

/** One thing the page can say of a share: its name, by which the script shows it, and what is in it. `said`: told politely instead of as an alert. */
type Section = { name: string; status: string; heading: string; paragraph?: string; again?: string; said?: string };

const NOT_SAVED = '<p class="status">Not saved</p>';

/** A share that isn't kept, or no longer: the share page's own words for `cause`, with `reason` in place of its paragraph. */
function notSaved(name: string, cause: FailCause, { again, reason }: { again?: string; reason?: string } = {}): Section {
  const { heading, paragraph } = failView(cause, true);
  return { name, status: NOT_SAVED, heading, paragraph: reason ?? paragraph, again };
}

function kept(why: KeptWhy): Section {
  return { name: "kept", status: `<p class="status kept">${CLOCK}${text(KEPT_STATUS)}</p>`, ...keptView(why), said: keptSaid(why) };
}

const SAVED: Section = { name: "saved", status: `<p class="status saved">${CHECK}Saved</p>`, heading: "Saved to Tuckaway" };

/** What the page can say: one section, or for a share that no page has shown before one for each answer the worker may give. The last shows by itself. */
function sectionsFor(now: ShareNow, why: KeptWhy, again: string): Section[] {
  switch (now.state) {
    case "new":
      return [kept(why), notSaved("full", "offline", { again, reason: FULL_TEXT }), notSaved("not_kept", "offline", { again })];
    case "asks":
      return [notSaved("not_kept", "offline", { again })];
    case "kept":
      return [kept(why)];
    case "saved":
      return [SAVED];
    case "ended":
      return now.cause === "deleted" ? [notSaved("nothing", "expired")] : [notSaved("ended", "offline", { reason: ENDED_WHY[now.cause] })];
    case "nothing":
      return [notSaved("nothing", "expired")];
  }
}

function draw({ name, status, heading, paragraph, again, said }: Section, shown: "now" | "later" | "hidden"): string {
  return (
    `<section data-state="${name}"${said ? ` data-said="${text(said)}"` : ""}${shown === "hidden" ? " hidden" : shown === "later" ? ' class="later"' : ""}>` +
    `${status}<h1 tabindex="-1"${shown === "now" ? " autofocus" : ""}>${text(heading)}</h1>` +
    (paragraph ? `<p class="body">${text(paragraph)}</p>` : "") +
    (again ? `<a class="button" href="${again}">Try again</a>` : "") +
    // Last, so nothing new stands between the heading and "Try again".
    (said || !paragraph ? "" : `<p class="alert" role="alert">${text(`${heading}. ${paragraph}`)}</p>`) +
    "</section>"
  );
}

/** `now`: what the phone knows of the share. `why`: why the share page couldn't be loaded, which a kept share's words name. */
export function offlinePage(id: string | null, now: ShareNow, why: KeptWhy): Response {
  // Only an id of the fixed shape goes into the page; anything else gets the bare address.
  const sections = sectionsFor(now, why, isShareId(id) ? `/share?id=${id}` : "/share");
  const html =
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>Save · Tuckaway</title><style>" +
    OFFLINE_STYLE +
    '</style></head><body><header><p class="bar">' +
    OFFLINE_ICON +
    "Tuckaway</p></header><main>" +
    sections.map((section, at) => draw(section, sections.length === 1 ? "now" : at === sections.length - 1 ? "later" : "hidden")).join("") +
    '<p class="said" role="status"></p></main><script>' +
    OFFLINE_SCRIPT +
    "</script></body></html>";
  return new Response(html, {
    status: 503,
    headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": offlinePagePolicy(OFFLINE_STYLE_HASH, OFFLINE_SCRIPT_HASH), "cache-control": "no-store" },
  });
}

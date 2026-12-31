"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button, BUTTON_LINK, FOCUS } from "@/components/button";
import { CheckIcon, ClockIcon, ErrorIcon, EyeOffIcon, InfoIcon, PadlockIcon, PauseCircleIcon, ShareIcon, SpinnerIcon } from "@/components/icons";
import { BUSY_SHARE_WAITING_STATUS, BUSY_SHARE_WAITING_TEXT } from "@/lib/auth/busy-words";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { ListItem } from "@/lib/items/summary";
import { allowanceTime, shareLine } from "@/lib/limits/data-budget-words";
import { isLimitRefusal, type LimitRefusal } from "@/lib/limits/limits";
import { SHARE_WAITING_STATUS, SHARE_WAITING_TEXT, shareSlowDownView, type SlowDown } from "@/lib/limits/slow-down";
import { shareLimitView } from "@/lib/limits/words";
import { safeHttpUrl } from "@/lib/items/url";
import { shrinkImage } from "@/lib/save/shrink";
import { arrivedByRedirect, navigationEntries } from "@/lib/share/arrival";
import { mayAutoSave } from "@/lib/share/auto-save";
import { browserCaches, deleteEntry, isHeld, isShareId, markOpened, pruneInbox, readEntry } from "@/lib/share/inbox";
import { platformOf } from "@/lib/share/install";
import { interpretShare, sharedText, type Interpretation } from "@/lib/share/interpret";
import { prepareImage, type PreparedImage } from "@/lib/save/prepare";
import { saveShare, type Saveable } from "@/lib/share/save";
import { savedRow } from "@/lib/share/saved";
import { causeOfOutcome, causeOfRefusal, failView, type FailCause } from "@/lib/share/screen";

import { ImagesPaused } from "../allowance-notice";
import { useBlobAddress } from "../blob-address";
import { ItemRow } from "../item-row";

// The share page: saves what another app shared, then says plainly whether
// it was saved. "Saved" is shown only after the server confirmed the save;
// every other ending is one of the "Not saved" states in
// src/lib/share/screen.ts. What was shared is drawn as text only, never in
// an attribute, the title or a live region (threat 17).

/**
 * What the page holds of the share, in memory, for as long as it is shown.
 * The file, never an address for it: the preview's `blob:` address is made
 * while the page is shown and let go when it is hidden (`useBlobAddress`).
 */
type Shared = {
  what: Interpretation;
  text: string;
  fileCount: number;
  /** The phone's own copy, for the preview and the save. Never fetched. */
  file: Blob | null;
};

type Phase =
  | { name: "loading" }
  | { name: "check" }
  /**
   * `waiting`: turned away for a minute by the account's request limits, and saving again by itself after it (USE-116).
   * `busy`: Tuckaway is busy (USE-162), and it saves again by itself every minute while the screen is open. It stays
   * set across those tries, so the wait is said once.
   */
  | { name: "saving"; waiting?: boolean; busy?: boolean }
  /** `imageWaitsUntil`: an image to be read while the image allowance is reached (USE-166), and when it will be. */
  | { name: "saved"; item: ListItem; skipAi: boolean | null; at: number; imageWaitsUntil: string | null }
  | { name: "discarded" }
  | { name: "failed"; cause: FailCause; held: boolean }
  /** One of the account's limits (USE-102). Never tried again by itself, and the share is let go. `at`: when it was refused. */
  | { name: "limited"; refusal: LimitRefusal; at: number }
  /** Too many requests from the account today (USE-116). Never tried again by itself, and the share is let go. */
  | { name: "slowed"; slowDown: SlowDown };

type ShareScreenProps = {
  owner: string;
  shareId: string | null;
  missed: boolean;
  /** The owner's "Don't analyze new items" when the page was drawn, for the line in "Check before saving". Null when it could not be read. */
  skipAiByDefault: boolean | null;
};

export function ShareScreen({ owner, shareId, missed, skipAiByDefault }: ShareScreenProps) {
  const [phase, setPhase] = useState<Phase>({ name: "loading" });
  const [shared, setShared] = useState<Shared | null>(null);
  // The router keeps this page, hidden, after it is left, and can show it
  // again: the address is let go on leaving and made again on coming back.
  const preview = useBlobAddress(shared?.file ?? null);
  const heading = useRef<HTMLHeadingElement>(null);
  const prepared = useRef<PreparedImage | null>(null);
  const started = useRef(false);
  // Whether this share was saved without asking. Only such a save sends a
  // link's shared title (USE-209), and every later try of it, Try again or
  // the minute's wait, sends the same.
  const savedWithoutAsking = useRef(false);

  async function save(entry: Shared, busy = false) {
    const storage = browserCaches();
    if (!isShareId(shareId) || !storage || entry.what.kind === "refused") return;
    const what: Saveable = entry.what;
    setPhase({ name: "saving", busy });

    // Told apart before anything is sent: the browser itself says it is offline.
    if (!navigator.onLine) {
      setPhase({ name: "failed", cause: "offline", held: await isHeld(storage, shareId) });
      return;
    }

    const result = await saveShare({
      what,
      id: shareId,
      owner,
      withTitle: savedWithoutAsking.current,
      fetcher: (input, init) => fetch(input, init),
      // Made ready once, and the same bytes sent on every try.
      image: async () => (prepared.current ??= entry.file ? await prepareImage(entry.file, shrinkImage) : { ok: false, cause: "unsupported_type" }),
    });

    if (result.outcome === "saved") {
      await deleteEntry(storage, shareId);
      const at = Date.now();
      // The row's picture is the preview's address as it is when drawn, not one kept here.
      setPhase({
        name: "saved",
        item: savedRow(what, shareId, new Date(at).toISOString(), result.skipAi, null, savedWithoutAsking.current),
        skipAi: result.skipAi,
        at,
        imageWaitsUntil: what.kind === "image" && result.skipAi === false ? (result.imageWaitsUntil ?? null) : null,
      });
      return;
    }
    if (isLimitRefusal(result)) {
      // Another try cannot pass it today, or before items or images are deleted: the words say to share it again.
      await deleteEntry(storage, shareId);
      setPhase({ name: "limited", refusal: result, at: Date.now() });
      return;
    }
    if (result.outcome === "slow_down") {
      if (!result.slowDown.forTheDay) {
        // A minute's wait: it stays "Saving", says so, and saves by itself once it is over.
        setPhase({ name: "saving", waiting: true });
        await new Promise((resolve) => setTimeout(resolve, result.slowDown.retryAfter * 1000));
        return save(entry);
      }
      // Nothing waits for the day: the words say when to share it again.
      await deleteEntry(storage, shareId);
      setPhase({ name: "slowed", slowDown: result.slowDown });
      return;
    }
    if (result.outcome === "session_busy") {
      // Tuckaway is busy (USE-162): it stays "Saving", keeps the share, and
      // sends the same save again after each wait, with no limit on tries, as
      // for a minute's slow-down. Busy never deletes the share.
      setPhase({ name: "saving", busy: true });
      await new Promise((resolve) => setTimeout(resolve, result.retryAfter * 1000));
      return save(entry, true);
    }
    if (result.outcome === "unusable_image") {
      await deleteEntry(storage, shareId);
      setPhase({ name: "failed", cause: result.cause, held: false });
      return;
    }
    const cause = causeOfOutcome(result.outcome);
    // A refusal that another try cannot change ends the share. Signed out and
    // another account keep it, to be checked after signing in or reloading.
    if (cause === "rejected") await deleteEntry(storage, shareId);
    setPhase({ name: "failed", cause, held: await isHeld(storage, shareId) });
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      if (missed) return setPhase({ name: "failed", cause: "missed", held: false });
      const storage = browserCaches();
      if (!storage || !isShareId(shareId)) return setPhase({ name: "failed", cause: "expired", held: false });
      const now = Date.now();
      await pruneInbox(storage);
      const entry = await readEntry(storage, shareId);
      if (!entry) return setPhase({ name: "failed", cause: "expired", held: false });

      const { meta, file } = entry;
      const fields = { title: meta.title, text: meta.text, url: meta.url, problem: meta.problem, hasFile: file !== null };
      const what = interpretShare(fields);
      const held: Shared = { what, text: sharedText(fields, what), fileCount: meta.fileCount, file };
      setShared(held);

      if (what.kind === "refused") {
        // Nothing here can be saved, so nothing is kept.
        await deleteEntry(storage, shareId);
        return setPhase({ name: "failed", cause: causeOfRefusal(what.reason), held: false });
      }
      const auto = mayAutoSave({
        android: platformOf(navigator.userAgent, navigator.maxTouchPoints) === "android",
        standalone: window.matchMedia("(display-mode: standalone)").matches,
        // How this document was loaded: a page the app opened from a hand-off is a new load (USE-212).
        arrivedByRedirect: arrivedByRedirect(navigationEntries(window.performance), shareId, location.origin),
        receivedAt: meta.receivedAt,
        openedAt: meta.openedAt,
        now,
      });
      // Any later look at this share (a reload, coming back to it) asks first.
      await markOpened(storage, meta, now);
      if (auto) {
        savedWithoutAsking.current = true;
        await save(held);
      } else setPhase({ name: "check" });
    })();
    // The screen is keyed by account and share, so this runs once for each.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Every new state starts at its heading, for a screen reader too. In the
  // task that draws it: "Discard" has gone by then (USE-399).
  useLayoutEffect(() => {
    if (phase.name !== "loading") heading.current?.focus();
  }, [phase.name]);

  async function discard() {
    const storage = browserCaches();
    if (storage && isShareId(shareId)) await deleteEntry(storage, shareId);
    setPhase({ name: "discarded" });
  }

  const signInAgain = isShareId(shareId) ? `${SIGN_IN_PATH}?next=${encodeURIComponent(`/share?id=${shareId}`)}` : SIGN_IN_PATH;

  return (
    <>
      <Body phase={phase} shared={shared} preview={preview} skipAiByDefault={skipAiByDefault} heading={heading} onSave={() => shared && void save(shared)} onDiscard={() => void discard()} signInAgain={signInAgain} />
      {/* Polite: "Saving…", then "Saved." or "Nothing was saved." once each. Never anything shared. */}
      <p role="status" className="sr-only">
        {phase.name === "saving" ? (phase.busy ? BUSY_SHARE_WAITING_STATUS : phase.waiting ? SHARE_WAITING_STATUS : "Saving…") : phase.name === "saved" ? "Saved." : phase.name === "discarded" ? "Nothing was saved." : ""}
      </p>
      {/* Every "Not saved" is announced once: its heading and paragraph, both fixed words. */}
      <div role="alert" className="sr-only">
        {phase.name === "failed"
          ? `${failView(phase.cause, phase.held).heading}. ${failView(phase.cause, phase.held).paragraph}`
          : phase.name === "limited"
            ? `${shareLimitView(phase.refusal, phase.at).heading}. ${shareLimitView(phase.refusal, phase.at).paragraph}`
            : phase.name === "slowed"
              ? `${shareSlowDownView(phase.slowDown).heading}. ${shareSlowDownView(phase.slowDown).paragraph}`
              : ""}
      </div>
    </>
  );
}

type BodyProps = {
  phase: Phase;
  shared: Shared | null;
  /** The `blob:` address of the shared file while the page is shown, or null. */
  preview: string | null;
  skipAiByDefault: boolean | null;
  heading: React.RefObject<HTMLHeadingElement | null>;
  onSave(): void;
  onDiscard(): void;
  signInAgain: string;
};

function Body({ phase, shared, preview, skipAiByDefault, heading, onSave, onDiscard, signInAgain }: BodyProps) {
  // Nothing to draw until the share has been read from the device: a moment at most.
  if (phase.name === "loading") return null;

  // At 320px with 200% text "Tuckaway?" is wider than the column, so on a phone the heading may use a little of the right margin, as the status line does.
  const title = (text: string) => (
    <h1 ref={heading} tabIndex={-1} className="mt-2 -mr-2 font-serif text-heading font-medium outline-none md:mr-0">
      {text}
    </h1>
  );
  const goHome = (
    // A plain link: home loads as a new document, whoever is signed in now.
    // eslint-disable-next-line @next/next/no-html-link-for-pages
    <a href="/" className={BUTTON_LINK.outlined}>
      Go to your items
    </a>
  );

  switch (phase.name) {
    case "saving":
      return (
        <>
          <Status key={phase.name} icon={<><SpinnerIcon size={20} className="animate-spin motion-reduce:hidden" /><ClockIcon size={20} className="hidden motion-reduce:block" /></>}>Saving…</Status>
          {title("Saving to Tuckaway")}
          {phase.busy ? <Paragraph>{BUSY_SHARE_WAITING_TEXT}</Paragraph> : phase.waiting ? <Paragraph>{SHARE_WAITING_TEXT}</Paragraph> : null}
          {/* While busy, the busy line takes this line's place. */}
          {shared?.what.kind === "image" && !phase.busy ? <Paragraph>Made smaller and location removed before upload.</Paragraph> : null}
          {shared ? <SharedBlock shared={shared} preview={preview} /> : null}
        </>
      );
    case "saved":
      return (
        <>
          <Status key={phase.name} icon={<CheckIcon size={24} />} circled>Saved</Status>
          {title("Saved to Tuckaway")}
          <ul className="mt-6 -mx-4 md:-mx-3">
            {/* While the image allowance is reached the image waits: home's row, with the still clock (USE-166). */}
            <ImagesPaused value={phase.imageWaitsUntil !== null}>
              <ItemRow item={phase.item.kind === "image" ? { ...phase.item, thumbUrl: preview } : phase.item} now={phase.at} timeZone={undefined} />
            </ImagesPaused>
          </ul>
          <PrivacyAfter skipAi={phase.skipAi} />
          {phase.imageWaitsUntil ? <AllowanceLine resetsAt={phase.imageWaitsUntil} now={phase.at} /> : null}
          <div className="mt-8">{goHome}</div>
        </>
      );
    case "check":
      return (
        <>
          <Status key={phase.name} icon={<ShareIcon size={20} />}>Not saved yet</Status>
          {title("Save this to Tuckaway?")}
          <Paragraph>Nothing is saved until you choose Save. If you didn&apos;t share this, choose Discard.</Paragraph>
          {shared ? <SharedBlock shared={shared} preview={preview} checking /> : null}
          <PrivacyBefore skipAiByDefault={skipAiByDefault} />
          <Button variant="primary" className="mt-6" onClick={onSave}>
            Save
          </Button>
          <Button variant="outlined" className="mt-3" onClick={onDiscard}>
            Discard
          </Button>
        </>
      );
    case "discarded":
      return (
        <>
          {/* No status line in this state. The heading keeps its place below the top bar. */}
          <div className="mt-12" />
          {title("Discarded")}
          <Paragraph>Nothing was saved.</Paragraph>
          <div className="mt-6">{goHome}</div>
        </>
      );
    case "limited": {
      // No "Try again": a limit is never passed by trying again (docs/DESIGN.md, "Limits").
      const view = shareLimitView(phase.refusal, phase.at);
      return (
        <>
          <Status key={phase.name} icon={view.icon === "pause" ? <PauseCircleIcon size={20} className="text-pending" /> : <InfoIcon size={20} />}>Not saved</Status>
          {title(view.heading)}
          <Paragraph>{view.paragraph}</Paragraph>
          {shared ? <SharedBlock shared={shared} preview={preview} /> : null}
          <div className="mt-6">{goHome}</div>
        </>
      );
    }
    case "slowed": {
      // No "Try again": nothing lets it in before the time the words give (docs/DESIGN.md, "Limits", section 7).
      const view = shareSlowDownView(phase.slowDown);
      return (
        <>
          <Status key={phase.name} icon={<PauseCircleIcon size={20} className="text-pending" />}>Not saved</Status>
          {title(view.heading)}
          <Paragraph>{view.paragraph}</Paragraph>
          {shared ? <SharedBlock shared={shared} preview={preview} /> : null}
          <div className="mt-6">{goHome}</div>
        </>
      );
    }
    case "failed": {
      const view = failView(phase.cause, phase.held);
      return (
        <>
          {view.icon === "padlock" ? (
            <Status key={phase.name} icon={<PadlockIcon size={20} />}>
              Not saved
            </Status>
          ) : (
            <Status key={phase.name} icon={<ErrorIcon size={20} />} danger>
              Not saved
            </Status>
          )}
          {title(view.heading)}
          <Paragraph>{view.paragraph}</Paragraph>
          {view.showShared && shared ? <SharedBlock shared={shared} preview={preview} /> : null}
          {view.retry ? (
            <Button variant="primary" className="mt-6" onClick={onSave}>
              Try again
            </Button>
          ) : null}
          {view.action === "sign_in" ? (
            // A plain link, so the sign-in page loads as a new document. The share's id goes with it, and nothing else.
            <a href={signInAgain} className={`mt-6 ${BUTTON_LINK.primary}`}>
              Sign in again
            </a>
          ) : view.action === "reload" ? (
            <Button variant="primary" className="mt-6" onClick={() => window.location.reload()}>
              Reload
            </Button>
          ) : (
            <div className={view.retry ? "mt-3" : "mt-6"}>{goHome}</div>
          )}
        </>
      );
    }
  }
}

/**
 * The status line (docs/DESIGN.md, A5, "Share page"). Its icon sits in a 40px
 * box, which up to 200% text is taller than the words, so the line has one
 * height in every state and the heading under it never moves. On a phone the
 * line may use the page's right margin: at 320px and 200% text "Not saved yet"
 * needs 9px of it to stay on one line. `circled` fills the box with the soft
 * green circle behind the "Saved" check.
 *
 * Keyed by the phase where it is drawn, so each new line is put in afresh and
 * fades in, its circle with it (look A, moment 14).
 */
function Status({ icon, danger = false, circled = false, children }: { icon: ReactNode; danger?: boolean; circled?: boolean; children: string }) {
  return (
    <p data-fade-in className={`mt-12 -mr-6 flex items-center gap-[12px] text-label font-medium md:mr-0 ${danger ? "text-danger" : "text-foreground"}`}>
      <span aria-hidden="true" className={`flex size-[40px] shrink-0 items-center justify-center ${circled ? "rounded-full bg-accent-tint text-accent" : ""}`}>
        {icon}
      </span>
      <span>{children}</span>
    </p>
  );
}

function Paragraph({ children }: { children: string }) {
  return <p className="mt-3 text-body-sm text-muted">{children}</p>;
}

/**
 * "What was shared": the plain text, or the phone's own preview of the
 * picture. `preview` is the file's address while the page is shown; it is
 * made before the page is painted, so the picture is never drawn without one.
 */
function SharedBlock({ shared, preview, checking = false }: { shared: Shared; preview: string | null; checking?: boolean }) {
  const link = shared.what.kind === "link" ? safeHttpUrl(shared.what.url) : null;
  let content: ReactNode;
  if (shared.fileCount > 1) {
    content = <p className="text-body-sm">{`${shared.fileCount} images`}</p>;
  } else if (shared.file && checking) {
    content = (
      <div className="flex justify-center rounded-control bg-sunken">
        {/* A local preview of the shared file; nothing is fetched. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {preview ? <img src={preview} alt="" className="max-h-[240px] w-auto max-w-full object-contain" /> : null}
      </div>
    );
  } else if (shared.file) {
    content = (
      <div className="flex items-center gap-3">
        {preview ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview} alt="" className="size-[64px] shrink-0 rounded-control bg-sunken object-cover" />
        ) : (
          <span className="size-[64px] shrink-0 rounded-control bg-sunken" />
        )}
        <p className="text-body-sm">1 image</p>
      </div>
    );
  } else if (link && checking) {
    content = (
      <>
        <p className="text-label font-medium wrap-anywhere">
          <bdi>{link.hostname}</bdi>
        </p>
        <p className="mt-1 line-clamp-6 text-meta text-muted wrap-anywhere">
          <bdi>{link.href}</bdi>
        </p>
      </>
    );
  } else if (shared.text.trim() !== "") {
    content = (
      <p className="line-clamp-6 text-body-sm whitespace-pre-line wrap-anywhere">
        <bdi>{shared.text}</bdi>
      </p>
    );
  } else {
    return null;
  }
  return (
    <section aria-labelledby="shared-label" className="mt-6 border-y border-border py-3">
      <h2 id="shared-label" className="mb-2 text-label font-medium text-muted">
        What was shared
      </h2>
      {content}
    </section>
  );
}

/** "Settings" inside a line of text: an underlined link to the settings page. */
function SettingsLink() {
  return (
    <a href="/settings" className={`text-accent underline underline-offset-2 ${FOCUS}`}>
      Settings
    </a>
  );
}

/**
 * In "Check before saving": whether the item would go to an AI provider, from
 * the owner's setting as the page was drawn. A setting that could not be read
 * gets the "will be sent" line: it never says an item is private when that is
 * not known. The server applies the setting as it is when the save is made.
 */
export function PrivacyBefore({ skipAiByDefault }: { skipAiByDefault: boolean | null }) {
  return (
    <p className="mt-4 flex items-start gap-2 text-meta text-muted">
      {skipAiByDefault === true ? (
        <>
          <BesideLine>
            <EyeOffIcon />
          </BesideLine>
          <span>
            It won&apos;t be analyzed, as set in <SettingsLink />.
          </span>
        </>
      ) : (
        <>
          <BesideLine>
            <InfoIcon />
          </BesideLine>
          <span>If you save it, it will be sent to an AI provider to describe it for search.</span>
        </>
      )}
    </p>
  );
}

/**
 * Under the privacy line, for an image saved to be read while the account's
 * image allowance is reached (USE-166, docs/DESIGN.md, "Image allowance
 * (USE-166)", section 7). Only when the reply gave the time: the page never
 * guesses. Not announced: it is read after the privacy line.
 */
export function AllowanceLine({ resetsAt, now }: { resetsAt: string; now: number }) {
  return (
    <p data-fade-in className="mt-2 flex items-start gap-2 text-meta text-muted">
      <BesideLine>
        <PauseCircleIcon className="text-pending" />
      </BesideLine>
      <span>{shareLine(allowanceTime(resetsAt, now))}</span>
    </p>
  );
}

/**
 * Under a saved item: whether it goes to an AI provider, from the server's
 * reply, which says what was stored. A reply that does not say gets the
 * "will be sent" line, the cautious one.
 */
export function PrivacyAfter({ skipAi }: { skipAi: boolean | null }) {
  return (
    <p className="mt-4 flex items-start gap-2 text-meta text-muted">
      {skipAi ? (
        <>
          <BesideLine>
            <EyeOffIcon />
          </BesideLine>
          <span>
            Not analyzed, as set in <SettingsLink />. It was not sent to an AI provider.
          </span>
        </>
      ) : (
        <>
          <BesideLine>
            <InfoIcon />
          </BesideLine>
          <span>
            It will be sent to an AI provider to describe it for search. To stop this for new items, use <SettingsLink />.
          </span>
        </>
      )}
    </p>
  );
}

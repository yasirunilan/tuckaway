"use client";

import Link from "next/link";
import { useRef, type ComponentType, type ReactNode, type RefObject } from "react";

import { BesideLine } from "@/components/beside-line";
import { FOCUS, PRESS } from "@/components/button";
import { EyeOffIcon, ImagesIcon, InfoIcon, KeyIcon, PhoneIcon, PlusIcon, ShareIcon } from "@/components/icons";
import { AI_NOTE_HEADING, aiNote, type AiNoteFacts } from "@/lib/guide/ai-note";
import { noteLeftBy } from "@/lib/items/opened";
import { GUIDE_SHARE_COPY } from "@/lib/share/install";

import { useFocusWhenInstalled, useInstallPlace } from "./install-guidance";
import { useSave } from "./save-provider";

// The guide of docs/DESIGN.md, "First screen: ways to save (USE-107)": the
// paragraph, the note on what is sent to an AI provider, then the three ways
// to save. It is home's empty state, under "Save your first item", and the
// page `/guide`, under "Ways to save". Whether someone has seen it is never
// stored: home shows it whenever the library is empty.

/** Where the guide is drawn: on home, under its `h2`, or on `/guide`, under its `h1`. */
export type GuidePlace = "home" | "page";

const TEXT_IN_LINE = `text-accent underline underline-offset-2 ${FOCUS}`;
/**
 * The outlined button, as wide as its label plus 16px a side, at every width.
 * The padding and the gap stay in px, so at 200% text on a 320px phone the
 * label has the room; a word still too long for the column breaks rather
 * than push the button past the column's edge. Breaking anywhere is the last
 * resort: the one label with a word that long, "Import screenshots",
 * hyphenates first. Only it takes `hyphens-auto`: on the others Chrome would
 * also split a word on a line that breaks at a space today ("Set up a cap- /
 * ture token"). The 8px above and below count only once a label's lines
 * outgrow the minimum height (USE-380). The invitation to the Play test
 * (USE-174) draws its links with it too.
 */
export const ACTION = `inline-flex min-h-[3.25rem] max-w-full items-center gap-[8px] rounded-control border border-border-strong px-[16px] py-[8px] text-left text-body-sm font-medium wrap-anywhere text-accent ${PRESS} ${FOCUS}`;

type Heading = "h2" | "h3";

export function WaysToSave({ facts, place }: { facts: AiNoteFacts; place: GuidePlace }) {
  // Under home's `h2` the headings are `h3`; under the page's `h1`, `h2`.
  const level: Heading = place === "home" ? "h3" : "h2";
  return (
    <>
      <p className="mt-3 text-body-sm text-muted">Keep links, notes and screenshots here. When you need one, search for it.</p>
      {/* Above the ways, so it is read before any of them is used. */}
      <AiNote facts={facts} level={level} />
      <ul className="mt-6 divide-y divide-border border-y border-border">
        <ShareRow level={level} />
        <SaveRow level={level} place={place} />
        <Row icon={ImagesIcon} level={level} heading="Screenshots you already have">
          <p className="mt-1 text-body-sm text-muted">Bring in hundreds at once. Each is made smaller and has its location removed on this device first.</p>
          {/* At 320px with 200% text "screenshots" is wider than the button: it breaks as "screen-shots", by the page's lang="en", not as "screenshot / s". */}
          <Link href="/import" prefetch={false} onNavigate={() => noteLeftBy("/import")} className={`mt-3 hyphens-auto ${ACTION}`}>
            <ImagesIcon size={20} />
            Import screenshots
          </Link>
        </Row>
      </ul>
    </>
  );
}

/**
 * The done line's pattern, a 16px icon by line 1 and line 2 under line 1's
 * text, on a soft green block that sets it apart from the ways (USE-316). The
 * block's padding and gap are in px, so at 200% text on a 320px phone the
 * words have the room.
 */
function AiNote({ facts, level: Level }: { facts: AiNoteFacts; level: Heading }) {
  const note = aiNote(facts);
  const Icon = note.icon === "eye-off" ? EyeOffIcon : InfoIcon;
  return (
    <div className="mt-5 flex items-start gap-[8px] rounded-control bg-accent-tint p-[16px]">
      <BesideLine text="label">
        <Icon className="text-accent" />
      </BesideLine>
      <div className="min-w-0">
        <Level className="text-label font-medium text-foreground">{AI_NOTE_HEADING}</Level>
        <p className="mt-1 text-body-sm text-muted">
          {note.parts.map((part, index) =>
            typeof part === "string" ? (
              part
            ) : part.link === "skip-ai" ? (
              // To Settings, with its "What's sent to an AI provider" heading at the top and focused.
              <Link key={index} href="/settings#new-items" prefetch={false} onNavigate={() => noteLeftBy("/settings#new-items")} className={TEXT_IN_LINE}>
                Don&apos;t analyze new items
              </Link>
            ) : facts.privacyUrl ? (
              // The public site has no way back into the app, so a new tab, as the other policy links.
              <a key={index} href={facts.privacyUrl} target="_blank" rel="noopener noreferrer" className={TEXT_IN_LINE}>
                privacy policy<span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : null,
          )}
        </p>
      </div>
    </div>
  );
}

type RowProps = { icon: ComponentType<{ size?: 22; className?: string }>; level: Heading; heading: string; headingRef?: RefObject<HTMLHeadingElement | null>; children: ReactNode };

/**
 * One way to save: a 22px icon, then its heading, its sentence and at most
 * one action. Where the text beside the icon would be narrower than 200px
 * (320px at 200% text), the text wraps below the icon and takes the row's
 * full width: 80px plus 7.5rem is both. With `headingRef`, focus can be put
 * on the heading.
 */
function Row({ icon: Icon, level: Level, heading, headingRef, children }: RowProps) {
  return (
    <li className="@container flex flex-wrap items-start gap-x-3 gap-y-2 py-5">
      <BesideLine text="body" className="@max-[calc(102px+8.25rem)]:min-h-0 @max-[calc(102px+8.25rem)]:pt-px">
        <Icon size={22} className="text-muted" />
      </BesideLine>
      <div className="min-w-0 flex-1 basis-[calc(80px+7.5rem)]">
        <Level ref={headingRef} tabIndex={headingRef ? -1 : undefined} className={`text-body font-medium text-foreground${headingRef ? " outline-none" : ""}`}>
          {heading}
        </Level>
        {children}
      </div>
    </li>
  );
}

/** Row 1. Its words depend on the device, so they are drawn after load; a `sunken` bar stands in until then. */
function ShareRow({ level }: { level: Heading }) {
  const { place, install } = useInstallPlace();
  const heading = useRef<HTMLHeadingElement>(null);
  const sentence = useFocusWhenInstalled<HTMLParagraphElement>(place);
  return (
    <Row icon={ShareIcon} level={level} heading="From any app" headingRef={heading}>
      {place === null ? (
        <div aria-hidden="true" className="mt-1 h-11 rounded-control bg-sunken" />
      ) : (
        // Announced politely, once, only when Tuckaway was just installed, as in Settings.
        <p ref={sentence} tabIndex={place === "just_installed" ? -1 : undefined} role={place === "just_installed" ? "status" : undefined} className="mt-1 text-body-sm text-muted outline-none">
          {GUIDE_SHARE_COPY[place]}
        </p>
      )}
      {place === "prompt" ? (
        <button type="button" onClick={() => void install(heading.current)} className={`mt-3 ${ACTION}`}>
          <PhoneIcon size={20} />
          Install Tuckaway
        </button>
      ) : null}
      {/* "Install from Google Play" belongs with "menu", once the Play listing is public (USE-74): until then there is no button. */}
      {place === "ios" ? (
        <Link href="/settings#capture-tokens" prefetch={false} onNavigate={() => noteLeftBy("/settings#capture-tokens")} className={`mt-3 ${ACTION}`}>
          <KeyIcon size={20} />
          Set up a capture token
        </Link>
      ) : null}
    </Row>
  );
}

/** Row 2. On home its button opens the add sheet, as the Save button does; `/guide` has no add sheet, so no button. */
function SaveRow({ level, place }: { level: Heading; place: GuidePlace }) {
  const { dispatch } = useSave();
  const where = place === "page" ? "On your list, " : "";
  return (
    <Row icon={PlusIcon} level={level} heading="With the Save button">
      <p className="mt-1 text-body-sm text-muted">
        <span className="md:hidden">{where ? `${where}tap` : "Tap"}</span>
        <span className="hidden md:inline">{where ? `${where}use` : "Use"}</span> Save to paste a link, write a note or choose an image.
      </p>
      {place === "home" ? (
        <button type="button" aria-haspopup="dialog" onClick={() => dispatch({ type: "open" })} className={`mt-3 ${ACTION}`}>
          <PlusIcon size={20} />
          Save something
        </button>
      ) : null}
    </Row>
  );
}

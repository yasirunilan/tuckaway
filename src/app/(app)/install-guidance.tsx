"use client";

import Link from "next/link";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { Button, TEXT_LINK } from "@/components/button";
import { PhoneIcon } from "@/components/icons";
import { INSTALL_COPY, installEvents, installPlace, platformOf, type InstallPlace, type Platform } from "@/lib/share/install";

// The install guidance of docs/DESIGN.md, "Install guidance": a section in
// settings, and row 1 of the guide on home's empty state and `/guide`
// (USE-107, ./ways-to-save.tsx). Both depend on the device, so neither is
// drawn on the server; the first render in the browser adds them.

const never = () => () => {};
const NO_EVENTS = { prompt: null, justInstalled: false };

type Device = { platform: Platform; standalone: boolean } | null;

function readDevice(): Device {
  return { platform: platformOf(navigator.userAgent, navigator.maxTouchPoints), standalone: window.matchMedia("(display-mode: standalone)").matches };
}

// The value must stay the same between calls, so the device is read once per document.
let device: Device = null;
function useDevice(): Device {
  return useSyncExternalStore(
    never,
    () => (device ??= readDevice()),
    () => null,
  );
}

export const INSTALL_SECTION_ID = "save-from-other-apps";

/**
 * Where the page is open, or null on the server and in the first render.
 * `install` opens Chrome's own prompt, when Chrome offers it.
 */
export function useInstallPlace(): { place: InstallPlace | null; install(): Promise<void> } {
  const where = useDevice();
  const events = useSyncExternalStore(installEvents.subscribe, installEvents.get, () => NO_EVENTS);
  const place = where ? installPlace({ ...where, promptAvailable: events.prompt !== null, justInstalled: events.justInstalled }) : null;
  return { place, install };
}

async function install() {
  const prompt = installEvents.get().prompt;
  if (!prompt) return;
  installEvents.used();
  await prompt.prompt().catch(() => {});
}

/** Just installed: focus moves to the returned element, which is announced. */
export function useFocusWhenInstalled<T extends HTMLElement>(place: InstallPlace | null) {
  const element = useRef<T>(null);
  useEffect(() => {
    if (place === "just_installed") element.current?.focus();
  }, [place]);
  return element;
}

/** Settings: "Save from other apps". */
export function InstallSection() {
  const { place, install } = useInstallPlace();
  const paragraph = useFocusWhenInstalled<HTMLParagraphElement>(place);

  return (
    // 40px below "New items", which comes first on the page.
    <section id={INSTALL_SECTION_ID} aria-labelledby="install-heading" className="mt-10 scroll-mt-4">
      <h2 id="install-heading" className="border-b border-border px-4 pb-2 text-caps font-medium tracking-[0.06em] text-muted uppercase md:px-0">
        Save from other apps
      </h2>
      <div className="px-4 md:px-0">
        {place ? (
          <p ref={paragraph} tabIndex={place === "just_installed" ? -1 : undefined} role={place === "just_installed" ? "status" : undefined} className="mt-4 text-body-sm text-muted outline-none">
            {INSTALL_COPY[place]}
          </p>
        ) : null}
        {place === "prompt" ? (
          <Button variant="outlined" onClick={() => void install()} className="mt-4 flex items-center justify-center gap-2 md:w-auto! md:px-5">
            <PhoneIcon size={20} />
            Install Tuckaway
          </Button>
        ) : null}
        {/* The guide again (USE-107): 12px below the paragraph or the button. Drawn by the server, so it is there before either. */}
        <Link href="/guide" prefetch={false} className={`mt-3 ${TEXT_LINK}`}>
          All the ways to save
        </Link>
      </div>
    </section>
  );
}

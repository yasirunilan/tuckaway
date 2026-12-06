"use client";

import Link from "next/link";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { Button, FOCUS } from "@/components/button";
import { PhoneIcon } from "@/components/icons";
import { INSTALL_COPY, installEvents, installPlace, platformOf, showsHomeHint, type Platform } from "@/lib/share/install";

// The install guidance of docs/DESIGN.md, "Install guidance": a section in
// settings and one line on home's empty state. Both depend on the device, so
// neither is drawn on the server; the first render in the browser adds them.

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

/** Settings: "Save from other apps". */
export function InstallSection() {
  const where = useDevice();
  const events = useSyncExternalStore(installEvents.subscribe, installEvents.get, () => NO_EVENTS);
  const paragraph = useRef<HTMLParagraphElement>(null);
  const place = where ? installPlace({ ...where, promptAvailable: events.prompt !== null, justInstalled: events.justInstalled }) : null;

  // Just installed: focus moves to the paragraph, which is announced.
  useEffect(() => {
    if (place === "just_installed") paragraph.current?.focus();
  }, [place]);

  async function install() {
    const prompt = installEvents.get().prompt;
    if (!prompt) return;
    installEvents.used();
    await prompt.prompt().catch(() => {});
  }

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
      </div>
    </section>
  );
}

/** Home's empty state: one quiet line, on Android in a browser tab only. */
export function InstallHint() {
  const where = useDevice();
  if (!where || !showsHomeHint(where.platform, where.standalone)) return null;
  return (
    <p className="mt-3 flex items-start gap-2 text-meta text-muted">
      <PhoneIcon className="mt-px" />
      <span>
        Install Tuckaway to save from any app&apos;s Share menu.{" "}
        <Link href={`/settings#${INSTALL_SECTION_ID}`} prefetch={false} className={`text-accent underline underline-offset-2 ${FOCUS}`}>
          How
        </Link>
      </span>
    </p>
  );
}

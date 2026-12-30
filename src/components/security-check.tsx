"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { CHECK_WAITING_MESSAGE } from "@/lib/auth/check-answers";
import { createSecurityCheck, NO_CHECK, type BotAction, type SecurityCheck, type Taken } from "@/lib/auth/security-check";

import { BesideLine } from "./beside-line";
import { InfoIcon } from "./icons";

// The security check's slot (USE-103; docs/DESIGN.md, "Security check
// (USE-103)"). It sits directly above the one button that needs a token, and
// stays mounted while the step or view around it changes, so the widget and
// its token outlive the step. While Cloudflare shows nothing it has no
// height, no margin and no tab stop, and the page looks as it did before.
// When Cloudflare's box shows, the slot is a group named "Security check",
// 16px below what is above it. Cloudflare's frame is never styled, wrapped or
// framed by the app.

/**
 * The page's security check: `take()` for a press, and `slot`, to be drawn
 * at one place in the page's tree for as long as the page is open. Without a
 * site key there is no slot, and `take()` gives no token and no reason.
 */
export function useSecurityCheck(siteKey: string | null, action: BotAction, slotClassName?: string): { take: () => Promise<Taken>; slot: ReactNode } {
  const [check] = useState(() => (siteKey === null ? null : createSecurityCheck({ siteKey, action })));
  if (check === null) return { take: NO_CHECK.take, slot: null };
  return { take: check.take, slot: <SecurityCheckSlot key="security-check" check={check} className={slotClassName} /> };
}

function SecurityCheckSlot({ check, className }: { check: SecurityCheck; className?: string }) {
  const host = useRef<HTMLDivElement>(null);
  // Measured, not taken from Cloudflare's callbacks: its frame decides its own size.
  const [showing, setShowing] = useState(false);
  const waiting = useSyncExternalStore(check.subscribe, check.waiting, () => false);

  useEffect(() => check.mount(host.current!), [check]);

  useEffect(() => {
    const element = host.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const visible = element.getBoundingClientRect().height > 0;
      setShowing(visible);
      check.setShowing(visible);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [check]);

  return (
    <div
      role={showing ? "group" : undefined}
      aria-label={showing ? "Security check" : undefined}
      // Hidden, Cloudflare's frame must not be reached by Tab or a screen reader.
      inert={!showing}
      className={`${showing ? "mt-4" : ""} ${className ?? ""}`}
    >
      {/* No line box under Cloudflare's inline frame: the space below the box is the page's own. */}
      <div ref={host} className="leading-[0]" />
      {/* Always present, so the waiting line is announced once when it appears. */}
      <div role="status">
        {waiting && showing ? (
          <p data-fade-in className="mt-2 flex items-start gap-2 text-label text-foreground">
            <BesideLine>
              <InfoIcon />
            </BesideLine>
            <span>{CHECK_WAITING_MESSAGE}</span>
          </p>
        ) : null}
      </div>
    </div>
  );
}

"use client";

import { useEffect } from "react";

import { announceSessionChange } from "@/lib/auth/session-watch";

/**
 * Tells the browser's other tabs that the session may have changed, once,
 * when this document loads. The sign-in page carries it: signing out lands
 * there, so every tab still showing the last account's items hears of it.
 */
export function SessionSignal() {
  useEffect(() => announceSessionChange(), []);
  return null;
}

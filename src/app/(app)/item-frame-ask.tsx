"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, type ReactNode } from "react";

import { askForItemFrame } from "@/lib/items/item-frame";

/**
 * How a row on home asks the router for the item page's empty frame at a
 * touch (USE-313, src/lib/items/item-frame.ts), or null where nothing
 * provides it. Only home does: the share page's row never asks.
 */
export const AskForItemFrame = createContext<((href: string) => void) | null>(null);

/**
 * Home's rows, in the list and in search results, can ask for the item
 * page's empty frame: the route's shell, which holds no item and no account.
 * The router is reached only here, and only to prefetch an item's address.
 */
export function ItemFrameAsk({ children }: { children: ReactNode }) {
  const router = useRouter();
  const ask = useCallback((href: string) => askForItemFrame((to) => router.prefetch(to, { kind: "shell" }), href), [router]);
  return <AskForItemFrame value={ask}>{children}</AskForItemFrame>;
}

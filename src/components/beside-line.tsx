import type { ReactNode } from "react";

const TEXT = { body: "text-body", "body-sm": "text-body-sm", label: "text-label" } as const;

type BesideLineProps = {
  /** The first line's text size, where the words carry it and not the row they share with the icon. */
  text?: keyof typeof TEXT;
  className?: string;
  children?: ReactNode;
};

/**
 * An icon beside words, level with the middle of their first line at any text
 * size (docs/DESIGN.md, Components, "An icon beside words"; USE-390). A box
 * one line high, or as high as the icon where that is more, with the icon in
 * its middle: the icon keeps its size, whatever that is, and needs no margin.
 * It goes in a row whose items start at the top (`items-start`).
 * `beside-line.test.ts` refuses an icon placed beside words in another way.
 */
export function BesideLine({ text, className, children }: BesideLineProps) {
  return <span className={`flex min-h-[1lh] shrink-0 items-center${text ? ` ${TEXT[text]}` : ""}${className ? ` ${className}` : ""}`}>{children}</span>;
}

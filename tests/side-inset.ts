// The Text field's side inset (docs/DESIGN.md, Text field; USE-75): border
// plus side padding is 17px in every state, counted in px, so the text neither
// grows away from the edge with the text size nor moves sideways on focus.

import { expect } from "vitest";

/** The class list of the first `tag` element in rendered markup. */
export function classesOf(html: string, tag: "input" | "textarea", nth = 0): string[] {
  const found = [...html.matchAll(new RegExp(`<${tag}[^>]* class="([^"]*)"`, "g"))][nth];
  if (!found) throw new Error(`no ${tag} number ${nth} in the markup`);
  return found[1].split(/\s+/);
}

/**
 * The left and right border width and padding from a field's Tailwind
 * classes, at rest or with `focus:` applied. Padding from Tailwind's spacing
 * scale (`px-4`) is in rem; only an arbitrary `px-[16px]` is in px.
 */
export function sideInset(classes: string[], focused: boolean) {
  const inset = { border: 0, padding: 0, unit: "none" };
  const apply = (name: string) => {
    const width = /^border(?:-(\d+))?$/.exec(name);
    if (width) inset.border = Number(width[1] ?? 1);
    const fixed = /^px-\[(\d+)px\]$/.exec(name);
    if (fixed) Object.assign(inset, { padding: Number(fixed[1]), unit: "px" });
    // At the default text size, where 1rem is 16px.
    else if (/^px-[\d.]+$/.test(name)) Object.assign(inset, { padding: Number(name.slice(3)) * 4, unit: "rem" });
  };
  classes.filter((name) => !name.includes(":")).forEach(apply);
  if (focused) classes.filter((name) => name.startsWith("focus:")).forEach((name) => apply(name.slice("focus:".length)));
  return { ...inset, total: inset.border + inset.padding };
}

/** What every state of a Text field must give. */
export const TEXT_FIELD_INSET = { border: expect.any(Number), padding: expect.any(Number), unit: "px", total: 17 };

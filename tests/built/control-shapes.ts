// What a page's controls measure (USE-320; docs/DESIGN.md, look A's A2 and
// A3), as a script a test runs in the page: every control's target, and
// whether the ring it shows when it takes focus is cut off anywhere, and
// whether a press on its middle reaches it.

export type Control = {
  /** The first words of its name, to say which one failed. */
  name: string;
  /** What a finger can hit: a row for its link, a label for its checkbox or switch. */
  width: number;
  height: number;
  /** A link in a sentence, which has no size of its own to keep. */
  inSentence: boolean;
  /** The corner of the control itself, as Chrome worked it out. */
  radius: string;
  /** Whether focus drew a ring, or a field's 2px border in its place. */
  ring: boolean;
  /** How much of the ring lies outside the screen or a part that cuts it off, in px. 0 when it shows whole. */
  cut: number;
  /** What cut it, or an empty string. */
  by: string;
  /** What a press on its middle reaches instead of it, or an empty string: where focus leaves it, and in the middle of the screen. */
  under: string;
};

/** Run in the page with `tab.run`: each control that shows, in the open sheet when there is one, each one focused in turn as the keyboard does. */
export const CONTROLS = `(() => {
  const sheet = [...document.querySelectorAll("dialog")].find((dialog) => dialog.matches(":modal"));
  const shows = (element) => element.checkVisibility({ visibilityProperty: true }) && element.getClientRects().length > 0;
  const outlined = (element) => {
    const style = getComputedStyle(element);
    return style.outlineStyle === "none" || parseFloat(style.outlineWidth) === 0 ? null : parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
  };
  const controls = [...(sheet ?? document).querySelectorAll("button, a[href], summary, input:not([type=hidden], [type=file]), textarea")].filter((control) => shows(control) && !control.disabled);
  // What a press on the middle of a control reaches: an empty string for the control or its label, null when the middle is off the screen.
  const press = (control, target) => {
    // A link in a sentence can wrap, so its first line is pressed.
    const pressed = target === control && getComputedStyle(control).display === "inline" ? control.getClientRects()[0] : target.getBoundingClientRect();
    const reached = document.elementFromPoint(pressed.left + pressed.width / 2, pressed.top + pressed.height / 2);
    if (reached === null) return null;
    return control.contains(reached) || (target.matches("label") && target.contains(reached)) ? "" : reached.tagName.toLowerCase() + " " + reached.textContent.trim().slice(0, 40);
  };
  const targets = [];
  const seen = controls.map((control) => {
    // With nothing focused, as the control shows by itself: the floating Save is hidden while a row's Delete has the focus.
    document.activeElement?.blur();
    const label = control.matches("[type=checkbox]") ? control.closest("label") ?? document.querySelector('label[for="' + control.id + '"]') : null;
    const row = control.matches("li a") && getComputedStyle(control, "::after").position === "absolute" ? control.closest("li") : null;
    targets.push(label ?? row ?? control);
    const target = targets.at(-1).getBoundingClientRect();
    const own = getComputedStyle(control);
    control.focus({ focusVisible: true });
    // The ring is on the control, on its label (the "Don't analyze" block), on its row, on what is drawn for it (the switch), or inside it (a swiped Delete).
    const drawn = [control, label, row, control.nextElementSibling, ...control.children].find((element) => element && outlined(element) !== null);
    let cut = 0;
    let by = "";
    if (drawn) {
      const reach = outlined(drawn);
      const box = drawn.getBoundingClientRect();
      const ring = { left: box.left - reach, top: box.top - reach, right: box.right + reach, bottom: box.bottom + reach };
      const against = (edge, what) => {
        const out = Math.max(edge.left - ring.left, edge.top - ring.top, ring.right - edge.right, ring.bottom - edge.bottom);
        if (out > cut) [cut, by] = [out, what];
      };
      against({ left: 0, top: 0, right: document.documentElement.clientWidth, bottom: innerHeight }, "the screen");
      for (let part = drawn.parentElement; part && part !== document.body && part !== document.documentElement; part = part.parentElement) {
        const style = getComputedStyle(part);
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        const edge = part.getBoundingClientRect();
        against({ left: edge.left + part.clientLeft, top: edge.top + part.clientTop, right: edge.left + part.clientLeft + part.clientWidth, bottom: edge.top + part.clientTop + part.clientHeight }, part.tagName.toLowerCase() + "." + part.className.slice(0, 40));
      }
    }
    return {
      name: (control.getAttribute("aria-label") || control.textContent || control.id || control.tagName).trim().slice(0, 40),
      width: Math.round(target.width * 10) / 10,
      height: Math.round(target.height * 10) / 10,
      inSentence: !row && own.display === "inline",
      radius: own.borderTopLeftRadius,
      ring: drawn !== undefined || control.matches("input, textarea"),
      cut: Math.round(cut * 10) / 10,
      by,
      under: press(control, targets.at(-1)) ?? "",
    };
  });
  // Focus brings only a checkbox's box into view, and the middle of a tall label can stay below the screen. So each is
  // pressed again in the middle of the screen, after all the rings: this scrolling would change where focus puts them.
  controls.forEach((control, at) => {
    document.activeElement?.blur();
    control.focus({ focusVisible: true });
    targets[at].scrollIntoView({ block: "center", behavior: "instant" });
    seen[at].under ||= press(control, targets[at]) ?? "nothing";
  });
  return seen;
})()`;

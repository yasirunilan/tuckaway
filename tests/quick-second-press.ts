import { act } from "@testing-library/react";
import type { Mock } from "vitest";

// For page tests of a busy button (USE-278, docs/DESIGN.md "Busy button"): a
// second press that comes before React has drawn the busy label. React draws
// it in a microtask after the press, and Testing Library's presses wait
// between events, so a second press made with it always finds the label
// drawn. These make both presses in one go, with nothing drawn between.

/** Two clicks on `button`, both before React draws anything. */
export async function clickTwiceAtOnce(button: HTMLElement): Promise<void> {
  await act(async () => {
    button.click();
    button.click();
  });
}

/** Enter twice in `field`, both before React draws anything. */
export async function enterTwiceAtOnce(field: HTMLInputElement): Promise<void> {
  await act(async () => {
    pressEnter(field);
    pressEnter(field);
  });
}

/** Enter or Space twice on the focused `button`, both before React draws anything. */
export async function keyTwiceAtOnce(button: HTMLButtonElement, key: "Enter" | "Space"): Promise<void> {
  if (document.activeElement !== button) throw new Error("Keys go to the focused element: focus the button first.");
  await act(async () => {
    pressKey(button, key);
    pressKey(button, key);
  });
}

/**
 * Enter or Space on `button`, as a browser handles it: unless a listener
 * prevents the key, Enter presses the button as it goes down, and Space as
 * it comes up. happy-dom does none of this by itself.
 */
function pressKey(button: HTMLButtonElement, code: "Enter" | "Space") {
  const key = { key: code === "Enter" ? "Enter" : " ", code, bubbles: true, cancelable: true };
  const down = button.dispatchEvent(new KeyboardEvent("keydown", key));
  if (down && code === "Enter") button.click();
  if (button.dispatchEvent(new KeyboardEvent("keyup", key)) && down && code === "Space") button.click();
}

/**
 * Enter in `field`, as a browser handles it: unless a listener prevents the
 * key, the form is sent by a click on its default button, the first submit
 * button whose form it is, inside the form or not. happy-dom does none of
 * this by itself.
 */
function pressEnter(field: HTMLInputElement) {
  const key = { key: "Enter", code: "Enter", bubbles: true, cancelable: true };
  const form = field.form;
  if (!form) throw new Error("Enter sends nothing from a field outside a form.");
  const button = Array.from(form.elements).find((element) => element instanceof HTMLButtonElement && element.type === "submit");
  if (!(button instanceof HTMLButtonElement)) throw new Error("The form has no submit button for Enter to press.");
  if (field.dispatchEvent(new KeyboardEvent("keydown", key))) button.click();
  field.dispatchEvent(new KeyboardEvent("keyup", key));
}

/**
 * Holds each call's reply until `answer` gives it, oldest call first, so a
 * test can look at the page while a request is on its way. Every call a test
 * makes must be answered before it ends: React holds back the answers of later
 * actions while an earlier one is still on its way.
 */
export function holdReplies(mock: Mock) {
  const held: ((reply: unknown) => void)[] = [];
  mock.mockImplementation(() => new Promise((resolve) => held.push(resolve)));
  return {
    /** How many calls wait for their reply. */
    get waiting() {
      return held.length;
    },
    /** Gives the oldest waiting call `reply`, and lets the page draw the answer. */
    async answer(reply: unknown): Promise<void> {
      await act(async () => {
        held.shift()?.(reply);
        await new Promise((done) => setTimeout(done, 0));
      });
    },
  };
}

import { act, fireEvent, render, screen } from "@testing-library/react";
import { Activity, createElement, StrictMode, useState, type ActivityProps } from "react";
import { describe, expect, it } from "vitest";

import { keptLabel, keptText, shownText } from "../../tests/kept-space";

import { KeptMessage, KeptSize, SizedAs } from "./kept-message";
import { TextField } from "./text-field";

// A message's space, kept while the button below it waits for an answer
// (USE-241, docs/DESIGN.md "Busy button", "Nothing moves while it waits").
// Each button that uses it is in src/app/kept-space.page.test.ts.

type Said = { text: string; link?: boolean };
type State = { waiting: boolean; shown: Said | null };

/** Made anew at each render, as a message put together while drawing is. */
function drawing({ waiting, shown }: State) {
  const props = { waiting, shown: shown && { ...shown }, children: ({ text, link }: Said) => createElement("p", null, text, link ? createElement("a", { href: "/sign-in" }, "Sign in again") : null) };
  return createElement("div", { role: "alert" }, createElement(KeptMessage<Said>, props));
}
const area = () => screen.getByRole("alert");
const WRONG: Said = { text: "Couldn't save." };
const BUSY: Said = { text: "Tuckaway is busy." };

describe.each([
  ["", false],
  [", in Strict Mode", true],
])("a message whose button waits%s", (_mode, strict) => {
  const element = (state: State, mode: "visible" | "hidden" = "visible") => {
    const kept = createElement(Activity, { mode } as ActivityProps, drawing(state));
    return strict ? createElement(StrictMode, null, kept) : kept;
  };
  function draw(state: State) {
    const view = render(element(state));
    return { to: (next: State) => view.rerender(element(next)), mode: (state: State, mode: "visible" | "hidden") => act(async () => view.rerender(element(state, mode))) };
  }

  it("leaves nothing at a first press, which had no message", () => {
    const { to } = draw({ waiting: false, shown: null });
    to({ waiting: true, shown: null });
    expect(area().childNodes).toHaveLength(0);
  });

  it("leaves its space at the press, unseen, with all that was drawn in it, and gives it up for the answer", () => {
    const { to } = draw({ waiting: false, shown: { ...WRONG, link: true } });
    const before = area().querySelector("p");
    to({ waiting: true, shown: null });
    expect(shownText(area())).toBe("");
    expect(keptText(area())).toBe("Couldn't save.Sign in again");
    const kept = area().querySelector("p");
    expect(kept).not.toBe(before);

    // The same words again: a new element, so a screen reader says them again.
    to({ waiting: false, shown: { ...WRONG, link: true } });
    expect(shownText(area())).toBe("Couldn't save.Sign in again");
    expect(keptText(area())).toBeNull();
    expect(area().querySelector("p")).not.toBe(kept);
    expect(kept?.isConnected).toBe(false);
  });

  it("leaves the space of the newest message, not of an earlier one", () => {
    const { to } = draw({ waiting: false, shown: WRONG });
    to({ waiting: true, shown: null });
    to({ waiting: false, shown: BUSY });
    to({ waiting: true, shown: null });
    expect(keptText(area())).toBe(BUSY.text);
  });

  it("leaves none once the message has gone without a press, or the answer had none", () => {
    const { to } = draw({ waiting: false, shown: WRONG });
    to({ waiting: false, shown: null });
    to({ waiting: true, shown: null });
    expect(area().childNodes).toHaveLength(0);

    to({ waiting: false, shown: WRONG });
    to({ waiting: true, shown: null });
    to({ waiting: false, shown: null });
    expect(area().childNodes).toHaveLength(0);
  });

  it("draws a message that stays while the button waits once, and as itself", () => {
    const { to } = draw({ waiting: false, shown: WRONG });
    const before = area().querySelector("p");
    to({ waiting: true, shown: WRONG });
    expect(shownText(area())).toBe(WRONG.text);
    expect(keptText(area())).toBeNull();
    expect(area().querySelector("p")).toBe(before);
  });

  it("keeps the space when the page is left during the wait and shown again", async () => {
    const view = draw({ waiting: false, shown: WRONG });
    const waiting = { waiting: true, shown: null };
    view.to(waiting);
    await view.mode(waiting, "hidden");
    await view.mode(waiting, "visible");
    expect(shownText(area())).toBe("");
    expect(keptText(area())).toBe(WRONG.text);
  });
});

describe.each([
  ["", false],
  [", in Strict Mode", true],
])("the label of a button with others next to it%s", (_mode, strict) => {
  function draw(waiting: boolean, label: string) {
    const element = (waiting: boolean, label: string) => {
      const props = { waiting, children: label };
      const drawn = createElement("button", { type: "button" }, createElement(KeptSize, props));
      return strict ? createElement(StrictMode, null, drawn) : drawn;
    };
    const view = render(element(waiting, label));
    return (waiting: boolean, label: string) => view.rerender(element(waiting, label));
  }
  const pressed = () => screen.getByRole("button");

  it("is only its words while nothing waits, whatever they change to", () => {
    const to = draw(false, "Send in 0:02");
    expect(pressed().innerHTML).toBe("Send in 0:02");
    to(false, "Send in 0:01");
    expect(pressed().innerHTML).toBe("Send in 0:01");
  });

  it("keeps the room of the one it had at the press, until the answer, and says only the new one", () => {
    const to = draw(false, "Send in 0:01");
    to(false, "Send a new code");
    to(true, "Sending…");
    expect(keptLabel(pressed())).toBe("Send a new code");
    expect(pressed().textContent).toBe("Sending…");
    expect(screen.getByRole("button", { name: "Sending…" })).toBe(pressed());

    to(false, "Send in 1:00");
    expect(pressed().innerHTML).toBe("Send in 1:00");
  });

  it("keeps the room of the one it had when the button next to it was pressed, once its own changes", () => {
    const to = draw(false, "Send in 0:02");
    to(true, "Send in 0:02");
    expect(pressed().innerHTML).toBe("Send in 0:02");
    to(true, "Send in 0:01");
    expect(keptLabel(pressed())).toBe("Send in 0:02");
    to(true, "Send");
    expect(keptLabel(pressed())).toBe("Send in 0:02");
    expect(pressed().textContent).toBe("Send");
    to(false, "Send");
    expect(pressed().innerHTML).toBe("Send");
  });
});

describe("a button as wide as its widest label", () => {
  it("has that label's room whatever it says, and says only its own", () => {
    const element = (label: string) => {
      const props = { label: "Checking…", children: label };
      return createElement("button", { type: "button" }, createElement(SizedAs, props));
    };
    const view = render(element("Pause"));
    const button = screen.getByRole("button");
    for (const label of ["Pause", "Checking…", "Resume"]) {
      view.rerender(element(label));
      expect(keptLabel(button)).toBe("Checking…");
      expect(button.textContent).toBe(label);
      expect(screen.getByRole("button", { name: label })).toBe(button);
    }
  });
});

describe("a text field whose button waits", () => {
  const HELPER = "We'll email you a code.";
  type Answer = { error?: string; notice?: string; info?: string; refusal?: string };

  /** As the forms use it: typing takes the message away, and so does the press. */
  function Form({ helper, first }: { helper?: string; first: Answer }) {
    const [answer, setAnswer] = useState<Answer>(first);
    const [waiting, setWaiting] = useState(false);
    const [value, setValue] = useState("");
    const { error, ...others } = answer;
    const refused = error ? { error, answer } : {};
    return createElement(
      "form",
      null,
      createElement(TextField, {
        id: "made-up",
        label: "Code",
        helper,
        waiting,
        value,
        onChange: (event) => {
          setValue(event.target.value);
          setAnswer({});
        },
        ...others,
        ...refused,
      }),
      createElement("button", { type: "button", onClick: () => (setAnswer({}), setWaiting(true)) }, "Send"),
      createElement("button", { type: "button", onClick: () => (setAnswer(first), setWaiting(false)) }, "Answer"),
    );
  }
  const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Code" });
  const note = () => document.getElementById("made-up-note")!;
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  const KINDS: [string, Answer, string][] = [
    ["an error", { error: "That code is wrong." }, "text-danger"],
    ["a notice", { notice: "Wait a minute." }, "text-pending"],
    ["an info line", { info: "Sign-ups are closed." }, "text-foreground"],
    ["a refusal", { refusal: "Use another address." }, "text-danger"],
  ];

  it.each(KINDS)("%s: keeps its space, with the icon, without the helper, and with nothing said or marked", (_name, answer, tone) => {
    const words = Object.values(answer)[0];
    render(createElement(Form, { helper: HELPER, first: answer }));
    const shown = note().firstElementChild!;
    expect(shown.className).toContain(tone);
    const html = shown.outerHTML;

    press("Send");
    expect(shownText(note())).toBe("");
    expect(keptText(note())).toBe(words);
    // Drawn just as it was, so it is just as tall.
    expect(note().firstElementChild!.innerHTML).toBe(html);
    expect(note().getAttribute("role")).toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(field().hasAttribute("aria-invalid")).toBe(false);
    expect(field().hasAttribute("aria-describedby")).toBe(false);
    // What is typed during the wait doesn't take the space away.
    fireEvent.change(field(), { target: { value: "1" } });
    expect(keptText(note())).toBe(words);

    const kept = note().querySelector("p");
    press("Answer");
    expect(shownText(note())).toBe(words);
    expect(keptText(note())).toBeNull();
    expect(note().querySelector("p")).not.toBe(kept);
    expect(field().getAttribute("aria-describedby")).toBe("made-up-note");
  });

  it("typing before the press brings the helper back, which then stays during the wait", () => {
    render(createElement(Form, { helper: HELPER, first: { error: "That code is wrong." } }));
    fireEvent.change(field(), { target: { value: "1" } });
    expect(note().textContent).toBe(HELPER);
    press("Send");
    expect(note().textContent).toBe(HELPER);
    expect(field().getAttribute("aria-describedby")).toBe("made-up-note");
  });

  it("without a helper, a field that had no message has nothing under it during the wait", () => {
    render(createElement(Form, { first: { error: "That code is wrong." } }));
    fireEvent.change(field(), { target: { value: "1" } });
    press("Send");
    expect(note().childNodes).toHaveLength(0);
  });
});

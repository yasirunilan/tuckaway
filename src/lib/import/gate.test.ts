import { describe, expect, it } from "vitest";

import { createUploadGate } from "./gate";
import { markSignedOut, type MarkerStore } from "./writer";

// The upload gate (USE-149): open only after a press on the page while it is
// shown, and only while the page stays shown, this device hasn't signed out
// since the press, and no other account is signed in.

function markers(): MarkerStore {
  const values = new Map<string, string>();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) };
}

/** A gate on a page that is shown, with a sign-out marker the test controls. */
function shownGate() {
  const store = markers();
  const gate = createUploadGate(store);
  gate.show();
  return { gate, store };
}

describe("the upload gate", () => {
  it("is closed until a press on the shown page arms it, and open after", () => {
    const { gate } = shownGate();
    expect(gate.closed()).toBe("unarmed");
    expect(gate.arm(gate.press(1000))).toBe(true);
    expect(gate.closed()).toBeNull();
  });

  it("is closed while the page is hidden, and a press taken then never arms it", () => {
    const gate = createUploadGate(markers());
    expect(gate.closed()).toBe("hidden");
    const press = gate.press(1000);
    gate.show();
    expect(gate.arm(press)).toBe(false);
    expect(gate.closed()).toBe("unarmed");
  });

  it("closes when the page is hidden, and stays closed when it is shown again, until the next press", () => {
    const { gate } = shownGate();
    gate.arm(gate.press(1000));
    gate.hide();
    expect(gate.closed()).toBe("hidden");
    gate.show();
    expect(gate.closed()).toBe("unarmed");
    expect(gate.arm(gate.press(2000))).toBe(true);
    expect(gate.closed()).toBeNull();
  });

  it("is not armed by a press from before a hide, even once the page is shown again", () => {
    const { gate } = shownGate();
    const press = gate.press(1000);
    gate.hide();
    gate.show();
    expect(gate.arm(press)).toBe(false);
    expect(gate.closed()).toBe("unarmed");
  });

  it("closes when this device signs out at or after the press that armed it, read each time it is asked", () => {
    const { gate, store } = shownGate();
    markSignedOut(500, store);
    gate.arm(gate.press(1000));
    // A sign-out before the press is not this press's business: Resume's checks deal with it first.
    expect(gate.closed()).toBeNull();
    markSignedOut(1000, store);
    expect(gate.closed()).toBe("signed_out");
  });

  it("closes for good when another account is signed in", () => {
    const { gate } = shownGate();
    gate.arm(gate.press(1000));
    gate.accountChanged();
    expect(gate.closed()).toBe("account_changed");
    expect(gate.arm(gate.press(2000))).toBe(false);
    expect(gate.closed()).toBe("account_changed");
  });

  it("is disarmed when the batch view that used it goes, though the page is still shown", () => {
    const { gate } = shownGate();
    gate.arm(gate.press(1000));
    gate.disarm();
    expect(gate.closed()).toBe("unarmed");
  });

  it("with no storage for the marker, still opens and closes with the page", () => {
    const gate = createUploadGate(null);
    gate.show();
    gate.arm(gate.press(1000));
    expect(gate.closed()).toBeNull();
    gate.hide();
    expect(gate.closed()).toBe("hidden");
  });
});

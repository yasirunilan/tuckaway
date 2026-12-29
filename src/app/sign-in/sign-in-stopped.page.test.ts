import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { BesideLine } from "@/components/beside-line";
import { ErrorIcon } from "@/components/icons";
import { SESSION_ENDED_COOKIE } from "@/lib/auth/ended-marker";
import { GOOGLE_NOTICES } from "@/lib/auth/google";

import { SignInForm } from "./sign-in-form";

// USE-265: the app signed out a session of a stopped account, and the proxy
// set the ended marker to `stopped`. The sign-in page reads it with the real
// marker module and shows the line a stopped account sees after Google
// (docs/DESIGN.md, "Limits", section 8). The page reads the marker once per
// document, so this file draws that one page.

vi.mock("@/lib/auth/request-code", () => ({ requestCode: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ verifyCode: vi.fn() }));
// The font is made by Next.js's compiler, which tests do not run.
vi.mock("next/font/google", () => ({ Google_Sans: () => ({ variable: "google-sans-variable", className: "google-sans" }) }));

describe("the sign-in page after the app signed out a stopped account", () => {
  it("shows the stopped line in danger, with the error icon, and moves no focus", () => {
    document.cookie = `${SESSION_ENDED_COOKIE}=stopped; Path=/`;
    render(createElement(SignInForm, { next: "/", google: true }));
    const status = screen.getAllByRole("status")[0];
    expect(status.textContent).toBe(`${GOOGLE_NOTICES.stopped.first}${GOOGLE_NOTICES.stopped.second}`);
    expect(status.textContent).toBe("This account can't sign in.If you think this is a mistake, ask whoever runs this Tuckaway.");
    expect(status.querySelector(".text-danger")).not.toBeNull();
    expect(status.innerHTML).toContain(renderToStaticMarkup(createElement(BesideLine, { text: "label" }, createElement(ErrorIcon))));
    expect(document.activeElement).toBe(document.body);
  });
});

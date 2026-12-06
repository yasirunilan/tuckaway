import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PrivacyAfter, PrivacyBefore } from "./share-screen";

// The share page's privacy lines and "Don't analyze new items" (USE-25). The
// words are in docs/DESIGN.md, "The saved item and the privacy line". What
// the page sends is tested in src/lib/share/save.test.ts: never a `skipAi`.

const text = (html: string) => html.replace(/<[^>]+>/g, "");
const SETTINGS_LINK = '<a href="/settings" class="text-accent underline underline-offset-2';

describe("before saving, in Check before saving", () => {
  it("setting on: the crossed-eye line, with Settings as a link", () => {
    const html = renderToStaticMarkup(createElement(PrivacyBefore, { skipAiByDefault: true }));
    expect(text(html)).toBe("It won't be analyzed, as set in Settings.".replace("'", "&#x27;"));
    expect(html).toContain(SETTINGS_LINK);
  });

  it.each([false, null])("setting %s: it will be sent, never a promise that it won't", (skipAiByDefault) => {
    const html = renderToStaticMarkup(createElement(PrivacyBefore, { skipAiByDefault }));
    expect(text(html)).toBe("If you save it, it will be sent to an AI provider to describe it for search.");
    expect(html).not.toContain("/settings");
  });
});

describe("under the saved item, from the server's reply", () => {
  it("stored as don't analyze: the crossed-eye line", () => {
    const html = renderToStaticMarkup(createElement(PrivacyAfter, { skipAi: true }));
    expect(text(html)).toBe("Not analyzed, as set in Settings. It was not sent to an AI provider.");
    expect(html).toContain(SETTINGS_LINK);
  });

  it.each([false, null])("stored to be analyzed (%s): the info line gets back its second sentence, with Settings as a link", (skipAi) => {
    const html = renderToStaticMarkup(createElement(PrivacyAfter, { skipAi }));
    expect(text(html)).toBe("It will be sent to an AI provider to describe it for search. To stop this for new items, use Settings.");
    expect(html).toContain(SETTINGS_LINK);
  });
});

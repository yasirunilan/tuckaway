import type { MatcherFunction } from "@testing-library/react";

// A text matcher for page tests, for a message that holds an email or web
// address. A string given to `getByText` and its kin matches only the text
// nodes directly inside one element, and the text field keeps each address
// whole in a span of its own (USE-164, src/components/text-field.tsx), so
// such a message is split between its paragraph and that span. This finds the
// innermost element whose whole text is the message: the paragraph, the same
// element a string found before the span.

export function wholeText(text: string): MatcherFunction {
  return (_ownText, element) => element !== null && element.textContent === text && !Array.from(element.children).some((child) => child.textContent === text);
}

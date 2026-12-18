import { inject } from "vitest";

import { CODE_LENGTH } from "@/lib/auth/sign-in-state";

// Reads the local stack's mail catcher (Mailpit) over its HTTP API.
const { mailUrl } = inject("supabase");

export type Mail = { subject: string; text: string; html: string };

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${mailUrl}${path}`);
  if (!response.ok) throw new Error(`mail inbox: ${response.status} for ${path.split("?")[0]}`);
  return (await response.json()) as T;
}

async function messagesTo(address: string): Promise<Mail[]> {
  const found = await getJson<{ messages: { ID: string }[] }>(`/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`);
  return Promise.all(
    found.messages.map(async ({ ID }) => {
      const message = await getJson<{ Subject: string; Text: string; HTML: string }>(`/api/v1/message/${ID}`);
      return { subject: message.Subject, text: message.Text, html: message.HTML };
    }),
  );
}

/** Every message sent to one address, waiting until at least `atLeast` have arrived. */
export async function waitForMail(address: string, atLeast = 1, timeoutMs = 10_000): Promise<Mail[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const mail = await messagesTo(address);
    if (mail.length >= atLeast) return mail;
    if (Date.now() > deadline) throw new Error(`mail inbox: expected ${atLeast} message(s), found ${mail.length}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** What is in the inbox for one address right now, after giving a stray message time to arrive. */
export async function mailAfter(address: string, waitMs: number): Promise<Mail[]> {
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  return messagesTo(address);
}

// How the code emails print the code: one digit at a time, with a zero-width
// non-joiner between each two (USE-170, decision 147). The mail catcher's text
// view decodes the template's `&zwnj;` into the character itself.
const SEPARATOR = "\u200C";
// Not part of a longer run, so a code printed with an extra digit is not found.
const PRINTED_CODE = new RegExp(`(?<![\\d${SEPARATOR}])\\d(?:${SEPARATOR}\\d){${CODE_LENGTH - 1}}(?![\\d${SEPARATOR}])`, "g");

/**
 * The sign-in code in an email as a person copies it, separators and all. It
 * must be printed exactly once, separated as designed; and no run of more than
 * two digits may be left anywhere in the email (its only other number is
 * "10 minutes"), so nothing in it reads as a phone number to a mail app.
 * Messages never quote the code.
 */
export function copiedCodeIn(mail: Mail): string {
  const printed = mail.text.match(PRINTED_CODE) ?? [];
  if (printed.length !== 1) throw new Error(`mail: expected the code printed once with its separators, found ${printed.length}`);
  if (/\d{3,}/.test(mail.text)) throw new Error("mail: three or more digits side by side, which a mail app can take for a phone number");
  return printed[0];
}

/** The sign-in code in an email, as its 10 digits. */
export function codeIn(mail: Mail): string {
  return copiedCodeIn(mail).replaceAll(SEPARATOR, "");
}

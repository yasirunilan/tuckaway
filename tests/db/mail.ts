import { inject } from "vitest";

import type { Mail } from "./mail-code";

export { codeIn, copiedCodeIn, type Mail } from "./mail-code";

// Reads the local stack's mail catcher (Mailpit) over its HTTP API.
const { mailUrl } = inject("supabase");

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

/**
 * What is in the inbox for one address right now, after giving a stray
 * message time to arrive. That time is only a margin: the sign-in service
 * hands its mail over before it answers the request that sends it.
 */
export async function mailAfter(address: string, waitMs: number): Promise<Mail[]> {
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  return messagesTo(address);
}

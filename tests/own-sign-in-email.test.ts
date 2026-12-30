import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { GAP_MS, LIMIT_MS, notOwnYet, ownSubject, seenIn, summary, waitForOwnEmail, type Seen } from "./db/own-sign-in-email";

// The wait before every database, built-app and live run (USE-229), with a
// made-up sign-in service and clock. tests/db/own-sign-in-email.test.ts runs
// the real one against the local stack.

const SUBJECT = "Your Tuckaway sign-in code";
const OWN: Seen = { kind: "own" };
// The sign-in service's own default for the email, which a stack sends while
// it has not loaded Tuckaway's templates: a link and no code.
const DEFAULT: Seen = { kind: "other", subject: "Your sign-in link", code: false };

/** A sign-in service that gives `answers` in turn, each taking `msEach` of a made-up clock, and fails the test if asked once more. */
function service(answers: readonly Seen[], msEach = 500) {
  let t = 0;
  const askedAt: number[] = [];
  const slept: number[] = [];
  return {
    ask: async (): Promise<Seen> => {
      if (askedAt.length === answers.length) throw new Error("asked for another email after the last answer");
      askedAt.push(t);
      t += msEach;
      return answers[askedAt.length - 1];
    },
    now: () => t,
    sleep: async (ms: number) => {
      slept.push(ms);
      t += ms;
    },
    askedAt,
    slept,
  };
}

const wait = (fake: ReturnType<typeof service>) => waitForOwnEmail(fake.ask, SUBJECT, { now: fake.now, sleep: fake.sleep });

describe("waiting for Tuckaway's own sign-in email", () => {
  it("ends at the first email on a warm stack: one email, no pause", async () => {
    const fake = service([OWN]);
    expect(await wait(fake)).toEqual({ asked: 1, ms: 500, seen: [OWN] });
    expect(fake.slept).toEqual([]);
  });

  it("goes on past the service's default emails and ends only once Tuckaway's own arrives, asking for no more after it", async () => {
    const fake = service([DEFAULT, DEFAULT, OWN]);
    const waited = await wait(fake);
    expect(waited.asked).toBe(3);
    expect(waited.seen).toEqual([DEFAULT, DEFAULT, OWN]);
    // One email at a time, a pause between two.
    expect(fake.askedAt).toEqual([0, 500 + GAP_MS, 2 * (500 + GAP_MS)]);
    expect(fake.slept).toEqual([GAP_MS, GAP_MS]);
  });

  it("goes on past a refused request and an email that never arrived", async () => {
    const fake = service([{ kind: "failed", reason: "asking for a code (500)" }, { kind: "none" }, OWN]);
    expect((await wait(fake)).asked).toBe(3);
  });

  it("stops with a clear message when the service sends only its default, before the time limit passes and without asking again", async () => {
    const fake = service(Array.from({ length: 100 }, () => DEFAULT));
    const stopped = await wait(fake).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(stopped).toBeInstanceOf(Error);
    const message = (stopped as Error).message;
    expect(message).toMatch(/^The local sign-in service isn't sending Tuckaway's own sign-in email yet, so no test has run \(USE-229\)\./);
    // Every 3.5 seconds of the made-up clock, 18 emails fit in the 60 seconds.
    expect(fake.askedAt).toHaveLength(18);
    expect(message).toContain(`In ${LIMIT_MS / 1000} seconds the setup asked it for 18 code emails: 18 came with the subject "Your sign-in link" and no code.`);
    expect(message).toContain(`Tuckaway's own has the subject "${SUBJECT}", from supabase/config.toml, and carries a code.`);
    expect(fake.now()).toBeLessThanOrEqual(LIMIT_MS);
    // No pause after the last email: the run stops at once.
    expect(fake.slept).toHaveLength(17);
  });

  // A made-up limit, with emails of half a second and the real pause: the
  // second email ends at 4 seconds, and the next would start at 7.
  const askedBefore = async (limitMs: number) => {
    const fake = service([DEFAULT, DEFAULT, DEFAULT, OWN]);
    await expect(waitForOwnEmail(fake.ask, SUBJECT, { limitMs, now: fake.now, sleep: fake.sleep })).rejects.toThrow("asked it for 2 code emails");
    return fake;
  };

  it("never pauses into the limit: it stops once the next email would start after it, not once the limit has passed", async () => {
    const fake = await askedBefore(5_000);
    expect(fake.askedAt).toEqual([0, 500 + GAP_MS]);
    expect(fake.now()).toBe(2 * 500 + GAP_MS);
  });

  it("starts no email at the limit itself", async () => {
    const fake = await askedBefore(2 * 500 + 2 * GAP_MS);
    expect(fake.askedAt).toEqual([0, 500 + GAP_MS]);
    expect(fake.slept).toEqual([GAP_MS]);
  });

  it("stops after one email when the next would start after the limit", async () => {
    const fake = service([DEFAULT, OWN], LIMIT_MS);
    await expect(waitForOwnEmail(fake.ask, SUBJECT, { now: fake.now, sleep: fake.sleep })).rejects.toThrow("asked it for 1 code email: 1 came with");
    expect(fake.askedAt).toHaveLength(1);
  });
});

describe("what the message says was seen", () => {
  it("counts alike emails together, in the order they first came, and leaves out Tuckaway's own", () => {
    const seen: Seen[] = [
      DEFAULT,
      { kind: "none" },
      DEFAULT,
      { kind: "failed", reason: "asking for a code (500)" },
      { kind: "other", subject: SUBJECT, code: false },
      OWN,
    ];
    expect(summary(seen)).toBe(
      '2 came with the subject "Your sign-in link" and no code; 1 never reached the mail catcher; 1 failed: asking for a code (500); ' +
        `1 came with the subject "${SUBJECT}" and no code`,
    );
  });

  it("says whether an email carried a code, never the code", () => {
    const message = notOwnYet([{ kind: "other", subject: "Something else", code: true }], SUBJECT);
    expect(message).toContain('1 came with the subject "Something else" and a code.');
  });
});

describe("telling Tuckaway's own sign-in email from another", () => {
  // The text the mail catcher shows for Tuckaway's own: the code one digit at
  // a time, joined by zero-width non-joiners (tests/db/auth.test.ts).
  const code = "0123456789".split("").join("\u200C");
  const own = { subject: SUBJECT, text: `Your Tuckaway sign-in code is\n\n${code}\n\nIt works once and expires 10 minutes after it was sent.` };
  const fallback = { subject: "Your sign-in link", text: "Your sign-in link\n\nFollow the link below to sign in. This link expires shortly and can only be used once.\n\nSign in" };

  it("takes the subject from supabase/config.toml and a code the tests can read", () => {
    expect(seenIn(own, SUBJECT)).toEqual(OWN);
  });

  it("does not take the service's default email, which has its own subject and a link", () => {
    expect(seenIn(fallback, SUBJECT)).toEqual(DEFAULT);
  });

  it("does not take an email with Tuckaway's subject and no code, nor one with a code and another subject", () => {
    expect(seenIn({ subject: SUBJECT, text: fallback.text }, SUBJECT)).toEqual({ kind: "other", subject: SUBJECT, code: false });
    expect(seenIn({ ...own, subject: "Your sign-in link" }, SUBJECT)).toEqual({ kind: "other", subject: "Your sign-in link", code: true });
  });

  it("takes the subject exactly as supabase/config.toml writes it, case and all", () => {
    for (const subject of [SUBJECT.toUpperCase(), SUBJECT.toLowerCase()]) {
      expect(seenIn({ ...own, subject }, SUBJECT)).toEqual({ kind: "other", subject, code: true });
    }
  });
});

describe("the subject the check waits for", () => {
  it("is the one supabase/config.toml gives the sign-in code email", () => {
    expect(ownSubject()).toBe(SUBJECT);
  });

  /** `ownSubject` read from a supabase/config.toml that holds `toml`. */
  function subjectIn(toml: string): string {
    const root = mkdtempSync(path.join(tmpdir(), "own-sign-in-email-"));
    try {
      mkdirSync(path.join(root, "supabase"));
      writeFileSync(path.join(root, "supabase", "config.toml"), toml);
      return ownSubject(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("stops the run when supabase/config.toml gives it none", () => {
    expect(() => subjectIn('[auth.email.template.magic_link]\ncontent_path = "./supabase/templates/magic_link.html"\n')).toThrow(
      "supabase/config.toml gives the sign-in email, [auth.email.template.magic_link], no subject.",
    );
  });

  it("stops the run when the subject is empty", () => {
    expect(() => subjectIn('[auth.email.template.magic_link]\nsubject = ""\ncontent_path = "./supabase/templates/magic_link.html"\n')).toThrow(
      "supabase/config.toml gives the sign-in email, [auth.email.template.magic_link], no subject.",
    );
  });

  it("is the sign-in code email's, not another email's: each template here has a subject of its own", () => {
    const templates = ["invite", "confirmation", "recovery", "magic_link", "email_change", "reauthentication"];
    const toml = templates.map((name) => `[auth.email.template.${name}]\nsubject = "The ${name} email"\n`).join("\n");
    expect(subjectIn(toml)).toBe("The magic_link email");
  });
});

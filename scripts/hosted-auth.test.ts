import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { apiError, buildPayload, parseRef, parseToml, payloadProblems, readBack, readToken } from "./hosted-auth.mjs";

// USE-93: the script that applies the sign-in emails and code settings to a
// hosted project. Only its pure parts are tested; the two calls it makes need
// a real project and a personal access token.

const root = path.join(import.meta.dirname, "..");
const config = parseToml(readFileSync(path.join(root, "supabase", "config.toml"), "utf8"));
// Made up at run time, so nothing that looks like a token is in the repository.
const sampleToken = ["sample", "x".repeat(30)].join("_");

describe("the payload", () => {
  const payload = buildPayload(root);

  it("sets the code settings that keep one live code per address (threat 36)", () => {
    expect(payload).toMatchObject({ smtp_max_frequency: 3600, mailer_otp_exp: 3600, mailer_otp_length: 10 });
  });

  it("takes every subject from supabase/config.toml and every body from supabase/templates/", () => {
    expect(payload.mailer_subjects_magic_link).toBe("Your Tuckaway sign-in code");
    expect(payload.mailer_subjects_recovery).toBe("Your Tuckaway sign-in code");
    expect(payload.mailer_subjects_mfa_factor_enrolled_notification).toBe(config["auth.email.notification.mfa_factor_enrolled"].subject);
    expect(payload.mailer_templates_reauthentication_content).toBe(
      readFileSync(path.join(root, "supabase", "templates", "reauthentication.html"), "utf8"),
    );
    expect(payload.mailer_templates_email_changed_notification_content).toBe(
      readFileSync(path.join(root, "supabase", "templates", "email_changed.html"), "utf8"),
    );
    const contents = Object.keys(payload).filter((key) => key.endsWith("_content"));
    expect(contents).toHaveLength(10);
  });

  it("turns all four notices on, the authenticator-app ones too, though the local stack keeps those off (decision 79)", () => {
    expect(config["auth.email.notification.mfa_factor_enrolled"].enabled).toBe(false);
    for (const name of ["password_changed", "email_changed", "mfa_factor_enrolled", "mfa_factor_unenrolled"]) {
      expect(payload[`mailer_notifications_${name}_enabled`]).toBe(true);
    }
  });

  it("passes its own checks", () => {
    expect(payloadProblems(payload)).toEqual([]);
  });
});

describe("the checks on a payload", () => {
  const good = buildPayload(root);

  it("refuses a sign-in email without the code", () => {
    const problems = payloadProblems({ ...good, mailer_templates_magic_link_content: "<p>Hello</p>" });
    expect(problems).toEqual(["mailer_templates_magic_link_content does not contain {{ .Token }}."]);
  });

  it("refuses a reset email without the code", () => {
    expect(payloadProblems({ ...good, mailer_templates_recovery_content: "<p>Hello</p>" })).toHaveLength(1);
  });

  it("refuses a code in any other email", () => {
    const problems = payloadProblems({ ...good, mailer_templates_invite_content: "<p>{{ .Token }}</p>" });
    expect(problems).toEqual([expect.stringContaining("mailer_templates_invite_content carries a code")]);
  });

  it.each(['<a href="x">x</a>', "{{ .ConfirmationURL }}", "{{ .TokenHash }}", "{{ .SiteURL }}", "https://example.com/"])(
    "refuses a link in any email: %s",
    (body) => {
      const problems = payloadProblems({ ...good, mailer_templates_magic_link_content: `<p>{{ .Token }}</p>${body}` });
      expect(problems.length).toBeGreaterThan(0);
      expect(problems.every((problem) => problem.startsWith("mailer_templates_magic_link_content"))).toBe(true);
    },
  );

  it("refuses an empty body and an interval that differs from the code's lifetime", () => {
    expect(payloadProblems({ ...good, mailer_templates_confirmation_content: " " })).toEqual(["mailer_templates_confirmation_content is empty."]);
    expect(payloadProblems({ ...good, smtp_max_frequency: 60 })).toEqual(["smtp_max_frequency must equal mailer_otp_exp (threat 36)."]);
  });

  it("never quotes a body in what it reports", () => {
    const secretish = "<p>do-not-print-me</p>";
    const problems = payloadProblems({ ...good, mailer_templates_magic_link_content: secretish });
    expect(problems.join("\n")).not.toContain("do-not-print-me");
  });
});

describe("the read-back", () => {
  const payload = buildPayload(root);
  const smtpPassword = ["pass", "word", "y".repeat(20)].join("-");
  const held = {
    ...payload,
    // A body can come back with its final newline trimmed.
    mailer_templates_magic_link_content: String(payload.mailer_templates_magic_link_content).trimEnd(),
    smtp_pass: smtpPassword,
    smtp_host: "smtp.example.com",
    disable_signup: true,
    password_min_length: 73,
  };

  it("finds nothing amiss when the project holds what was sent", () => {
    expect(readBack(held, payload).mismatches).toEqual([]);
  });

  it("names a setting that did not come back as sent", () => {
    const { lines, mismatches } = readBack({ ...held, mailer_otp_length: 6, mailer_templates_recovery_content: "<p>other</p>" }, payload);
    expect(mismatches).toEqual(["mailer_otp_length", "mailer_templates_recovery_content"]);
    expect(lines).toContain("  mailer_otp_length: 6  DIFFERS, sent 10");
    expect(lines).toContain("  mailer_templates_recovery_content: DIFFERS from the repository");
  });

  it("marks a dashboard setting the README asks for differently, without failing", () => {
    const { lines, mismatches } = readBack({ ...held, disable_signup: false }, payload);
    expect(mismatches).toEqual([]);
    expect(lines).toContain("  disable_signup: false  <- the README asks for true");
    expect(lines).toContain("  external_phone_enabled: not in the reply  <- the README asks for false");
  });

  it("never prints the SMTP password or a template body", () => {
    const printed = readBack(held, payload).lines.join("\n");
    expect(printed).not.toContain(smtpPassword);
    expect(printed).not.toContain("{{ .Token }}");
    expect(printed).not.toContain("<p");
    expect(printed).toContain("  smtp_host: \"smtp.example.com\"");
  });
});

describe("the token", () => {
  const noClipboard = () => {
    throw new Error("the clipboard is not read when the token was piped in");
  };

  it("is read from standard input, without spaces or newlines", () => {
    expect(readToken({ stdin: ` ${sampleToken}\n`, platform: "linux", paste: noClipboard })).toEqual({ token: sampleToken, source: "stdin" });
  });

  it("is read from the clipboard on macOS when standard input is empty or a terminal", () => {
    for (const stdin of ["", null]) {
      expect(readToken({ stdin, platform: "darwin", paste: () => `${sampleToken}\n` })).toEqual({ token: sampleToken, source: "clipboard" });
    }
  });

  it("is refused when there is none, and the message holds no value", () => {
    expect(readToken({ stdin: "", platform: "linux", paste: noClipboard }).error).toMatch(/standard input/);
    const short = readToken({ stdin: null, platform: "darwin", paste: () => "abc" });
    expect(short).toMatchObject({ source: "clipboard" });
    expect(short.error).not.toContain("abc");
  });

  it("is refused when it holds a character that could break the header", () => {
    expect(readToken({ stdin: `${sampleToken}é`, platform: "linux", paste: noClipboard }).error).toBeDefined();
  });
});

describe("the project ref and error replies", () => {
  it("takes only the 20 letters of a ref", () => {
    expect(parseRef("abcdefghijklmnopqrst")).toBe("abcdefghijklmnopqrst");
    for (const bad of [undefined, "", "abc", "ABCDEFGHIJKLMNOPQRST", "abcdefghijklmnopqrs/", "https://abcdefghijklmnopqrst.supabase.co"]) {
      expect(parseRef(bad)).toBeNull();
    }
  });

  it("shows only the message fields of a JSON error reply", () => {
    expect(apiError(JSON.stringify({ message: "Feature not available", code: "entitlement_required", other: "x" }))).toBe(
      "message: Feature not available, code: entitlement_required",
    );
  });

  it("shows the start of any other reply", () => {
    expect(apiError("Bad gateway")).toBe("Bad gateway");
    expect(apiError("z".repeat(1000))).toHaveLength(300);
  });
});

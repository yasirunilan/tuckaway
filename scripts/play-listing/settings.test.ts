import { parseEnv } from "node:util";

import { describe, expect, it, vi } from "vitest";

import { localAddress, pickSettings } from "./settings.mjs";

// Watches what pickSettings hands to the .env parser, and still parses it.
vi.mock("node:util", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:util")>();
  return { ...actual, parseEnv: vi.fn(actual.parseEnv) };
});

// What the Play listing's screenshot script takes in (USE-215): only the two
// settings it uses from .env.local, and only addresses on this computer.

describe("pickSettings", () => {
  const file = [
    "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:55601",
    'SUPABASE_SECRET_KEY="made-up-secret"',
    "CONTENT_KEY=made-up-content-key",
    "CRON_SECRET=made-up-cron-secret-of-enough-length",
    "CRON_SECRET_OLD=not-this-one",
    "# AI_DESCRIBE_BASE_URL=http://127.0.0.1:1/v1",
    "export AI_DESCRIBE_BASE_URL='http://127.0.0.1:55690/v1'",
    "",
  ].join("\n");

  it("keeps the named settings and drops every other line", () => {
    expect(pickSettings(file, ["CRON_SECRET", "AI_DESCRIBE_BASE_URL"])).toEqual({
      CRON_SECRET: "made-up-cron-secret-of-enough-length",
      AI_DESCRIBE_BASE_URL: "http://127.0.0.1:55690/v1",
    });
  });

  it("drops every other line before parsing, so the stack's keys never become values", () => {
    vi.mocked(parseEnv).mockClear();
    pickSettings(file, ["CRON_SECRET", "AI_DESCRIBE_BASE_URL"]);
    const parsed = vi.mocked(parseEnv).mock.calls.map(([text]) => text).join("\n");
    expect(parsed).toContain("CRON_SECRET=made-up-cron-secret-of-enough-length");
    expect(parsed).not.toMatch(/SUPABASE_SECRET_KEY|made-up-secret"|CONTENT_KEY|CRON_SECRET_OLD|127\.0\.0\.1:1\//);
  });

  it("leaves out a named setting the file doesn't have", () => {
    expect(pickSettings("CONTENT_KEY=x\r\nCRON_SECRET=y\r\n", ["CRON_SECRET", "AI_DESCRIBE_BASE_URL"])).toEqual({ CRON_SECRET: "y" });
  });
});

describe("localAddress", () => {
  it("takes http on 127.0.0.1 or localhost, without a trailing slash", () => {
    expect(localAddress("APP", "http://127.0.0.1:3215/")).toBe("http://127.0.0.1:3215");
    expect(localAddress("MAIL", "http://localhost:55604")).toBe("http://localhost:55604");
  });

  it("refuses anything else", () => {
    for (const value of ["https://app.usetuckaway.com", "http://example.com", "https://127.0.0.1:3215", "http://127.0.0.2:3215", "http://localhost.example.com", "127.0.0.1:3215", ""]) {
      expect(() => localAddress("APP", value), value).toThrow(/local stack only/);
    }
  });

  it("reads localhost@evil.example as a user name on evil.example, and refuses it", () => {
    expect(() => localAddress("APP", "http://localhost@evil.example")).toThrow("not http://evil.example: the screenshots are made from a local stack only");
  });
});

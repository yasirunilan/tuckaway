import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// Guards the local sign-in settings, which the hosted project is set up to mirror.
const root = process.cwd();
const config = readFileSync(join(root, "supabase/config.toml"), "utf8");

/** The uncommented `key = value` lines of one `[section]`, without nested sections. */
function section(name: string): Record<string, string> {
  const lines = config.split("\n");
  const start = lines.indexOf(`[${name}]`);
  if (start === -1) throw new Error(`No [${name}] section in supabase/config.toml`);
  const values: Record<string, string> = {};
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("[")) break;
    const match = line.match(/^([a-z_]+)\s*=\s*(.+)$/);
    if (match) values[match[1]] = match[2].trim();
  }
  return values;
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("sign-in settings in supabase/config.toml", () => {
  const auth = section("auth");
  const email = section("auth.email");

  it("keeps sign-ups and anonymous sign-ins off", () => {
    expect(auth.enable_signup).toBe("false");
    expect(auth.enable_anonymous_sign_ins).toBe("false");
  });

  it("keeps the email provider on, or nobody could sign in", () => {
    expect(email.enable_signup).toBe("true");
  });

  it("allows no wildcard redirect address", () => {
    expect(auth.additional_redirect_urls).toBeDefined();
    expect(auth.additional_redirect_urls).not.toContain("*");
  });

  it("rotates refresh tokens", () => {
    expect(auth.enable_refresh_token_rotation).toBe("true");
  });

  it("uses 8-digit codes that expire in 10 minutes", () => {
    expect(email.otp_length).toBe("8");
    expect(email.otp_expiry).toBe("600");
  });

  it("sends an email with the code and no link", () => {
    const template = section("auth.email.template.magic_link");
    const path = JSON.parse(template.content_path) as string;
    const html = readFileSync(join(root, path), "utf8");
    expect(html).toContain("{{ .Token }}");
    expect(html).not.toContain("ConfirmationURL");
    expect(html).not.toContain("SiteURL");
    expect(html).not.toMatch(/href|https?:/i);
  });
});

describe("the app's source", () => {
  const files = sourceFiles(join(root, "src"));

  it("has no browser Supabase client, so the session stays out of reach of page scripts", () => {
    expect(files.length).toBeGreaterThan(5);
    const offenders = files.filter((file) => readFileSync(file, "utf8").includes("createBrowserClient"));
    expect(offenders).toEqual([]);
  });

  it("has no password field and never signs in with a password", () => {
    const offenders = files.filter((file) => /type=["']password["']|signInWithPassword|signUp\(/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("does not use the secret key in sign-in code", () => {
    const signIn = files.filter((file) => /src\/(lib\/(auth|supabase)|app)\/|src\/proxy\.ts$/.test(file));
    expect(signIn.length).toBeGreaterThan(5);
    const offenders = signIn.filter((file) => /SUPABASE_SECRET_KEY|service_role/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});

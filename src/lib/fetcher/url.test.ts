import { describe, expect, it } from "vitest";

import { checkUrl } from "./url";

function reasonOf(raw: string): string {
  const result = checkUrl(raw);
  return result.ok ? "ok" : result.reason;
}

describe("checkUrl", () => {
  it("accepts a public http or https address and reports the parsed host", () => {
    const result = checkUrl("https://Example.COM./a?b=1");
    expect(result).toMatchObject({ ok: true, host: "example.com", literal: null });
    expect(reasonOf("http://example.com/")).toBe("ok");
    expect(reasonOf("http://example.com:80/")).toBe("ok");
    expect(reasonOf("https://example.com:443/")).toBe("ok");
  });

  it("accepts a public IP literal and marks it so DNS is skipped", () => {
    expect(checkUrl("http://93.184.216.34/")).toMatchObject({
      ok: true,
      literal: { address: "93.184.216.34", family: 4 },
    });
    expect(checkUrl("http://[2606:4700:4700::1111]/")).toMatchObject({
      ok: true,
      literal: { address: "2606:4700:4700::1111", family: 6 },
    });
  });

  it.each(["ftp://example.com/", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "gopher://example.com/", "ws://example.com/"])(
    "refuses the scheme of %s",
    (raw) => {
      expect(reasonOf(raw)).toBe("scheme_not_allowed");
    },
  );

  it.each(["", "not a url", "http://", "//example.com/", "/relative", "http://exa mple.com/"])(
    "refuses %j as invalid",
    (raw) => {
      expect(reasonOf(raw)).toBe("invalid_url");
    },
  );

  it("refuses an over-long URL", () => {
    expect(reasonOf(`http://example.com/${"a".repeat(2048)}`)).toBe("invalid_url");
    expect(reasonOf(`http://example.com/${"a".repeat(2048 - "http://example.com/".length)}`)).toBe("ok");
  });

  it.each(["http://user@example.com/", "http://user:pass@example.com/", "http://:pass@example.com/"])(
    "refuses credentials in %s",
    (raw) => {
      expect(reasonOf(raw)).toBe("credentials_not_allowed");
    },
  );

  it("is not fooled by a public-looking name before an @", () => {
    expect(reasonOf("http://example.com@127.0.0.1/")).toBe("credentials_not_allowed");
  });

  it.each(["http://example.com:8080/", "http://example.com:22/", "https://example.com:80/", "http://example.com:443/"])(
    "refuses the port of %s",
    (raw) => {
      expect(reasonOf(raw)).toBe("port_not_allowed");
    },
  );

  it.each([
    "http://127.0.0.1/",
    "http://0x7f.1/",
    "http://2130706433/",
    "http://017700000001/",
    "http://127.1/",
    "http://１２７.0.0.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[fd00:ec2::254]/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.5/",
    "http://192.168.1.1/",
    "http://0.0.0.0/",
    "http://[64:ff9b::7f00:1]/",
  ])("refuses the internal literal %s", (raw) => {
    expect(reasonOf(raw)).toBe("blocked_address");
  });

  it.each([
    "http://localhost/",
    "http://localhost./",
    "http://LOCALHOST/",
    "http://a.localhost/",
    "http://intranet/",
    "http://x.internal/",
    "http://printer.local/",
    "http://router.home.arpa/",
    "http://metadata.google.internal./",
  ])("refuses the internal name %s", (raw) => {
    expect(reasonOf(raw)).toBe("blocked_address");
  });
});

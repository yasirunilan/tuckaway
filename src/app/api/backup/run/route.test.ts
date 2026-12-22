import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The secret check itself is covered in `src/lib/worker/auth.test.ts`. These
// tests cover the wiring: the backup route runs that check before it starts a
// run, for both methods, and answers with the run's counts and codes only.
const startBackupRun = vi.hoisted(() => vi.fn());

vi.mock("@/lib/worker/backup/start", () => ({ startBackupRun }));

import { GET, POST } from "./route";

const SECRET = "s".repeat(40);
const URL = "http://localhost/api/backup/run";
const COUNTS = { accounts: 0, departed: 0, left: 0, uploaded: 0, hidden: 0, strays: 0, repaired: 0, snapshot: false };

const request = (method: "GET" | "POST", authorization?: string) => new Request(URL, { method, headers: authorization ? { authorization } : {} });

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  startBackupRun.mockReset().mockResolvedValue({ outcome: "ok", ...COUNTS, accounts: 2, snapshot: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each([
  ["GET", GET],
  ["POST", POST],
] as const)("the backup route (%s)", (method, handler) => {
  it.each([
    ["no header", undefined],
    ["a wrong secret", `Bearer ${"x".repeat(40)}`],
    ["a short secret", `Bearer ${SECRET.slice(0, 16)}`],
    ["the secret without the Bearer scheme", SECRET],
    ["the secret with extra characters", `Bearer ${SECRET}x`],
  ])("refuses %s with an empty 401 and starts nothing", async (_name, authorization) => {
    const response = await handler(request(method, authorization));

    expect(response.status).toBe(401);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(startBackupRun).not.toHaveBeenCalled();
  });

  it("refuses every header when no secret is configured", async () => {
    vi.stubEnv("CRON_SECRET", "");

    expect((await handler(request(method, "Bearer "))).status).toBe(401);
    expect((await handler(request(method, `Bearer ${SECRET}`))).status).toBe(401);
    expect(startBackupRun).not.toHaveBeenCalled();
  });

  it("starts one run for the right secret and answers its counts, never cached", async () => {
    const response = await handler(request(method, `Bearer ${SECRET}`));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ outcome: "ok", ...COUNTS, accounts: 2, snapshot: true });
    expect(startBackupRun).toHaveBeenCalledTimes(1);
  });

  it("starts the run's clock when the request arrived, not when its work starts", async () => {
    const arrived = Date.now();
    await handler(request(method, `Bearer ${SECRET}`));

    const [env, requestAt] = startBackupRun.mock.calls[0];
    expect(env).toBe(process.env);
    expect(requestAt).toBeGreaterThanOrEqual(arrived);
    expect(requestAt).toBeLessThanOrEqual(Date.now());
  });

  it.each(["ok", "partial", "already_done", "not_configured"])("answers 200 for %s", async (outcome) => {
    startBackupRun.mockResolvedValue({ outcome, ...COUNTS });
    expect((await handler(request(method, `Bearer ${SECRET}`))).status).toBe(200);
  });

  it.each(["config_error", "db_error", "storage_error", "store_error", "timeout", "snapshot_too_large", "tampered"])("answers 500 for %s, so the schedule's log shows a failure", async (outcome) => {
    startBackupRun.mockResolvedValue({ outcome, ...COUNTS });
    const response = await handler(request(method, `Bearer ${SECRET}`));
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ outcome });
  });

  // USE-246: the trigger check's field rides along, and the status follows the backup alone.
  it.each([
    ["ok", "ok", 200],
    ["ok", "missing:google_identity_allowed", 200],
    ["partial", "unreadable", 200],
    ["already_done", "changed:items_file_limit", 200],
    ["store_error", "ok", 500],
    ["store_error", "missing:google_identity_allowed", 500],
    ["tampered", "ok", 500],
  ])("answers %s with triggers %s as %i, with the field and the backup's counts", async (outcome, triggers, status) => {
    const result = { outcome, triggers, ...COUNTS, accounts: 2, snapshot: outcome === "ok" };
    startBackupRun.mockResolvedValue(result);
    const response = await handler(request(method, `Bearer ${SECRET}`));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual(result);
  });
});

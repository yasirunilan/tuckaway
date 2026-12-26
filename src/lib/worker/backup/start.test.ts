import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { generateHybridIdentity, generateX25519Identity, identityToRecipient } from "age-encryption";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The wiring of one backup run: the settings decide what is read, the
// database connection is always closed, and a run that cannot start says so
// through the alert. The run itself is run.test.ts.

const runBackup = vi.hoisted(() => vi.fn());
const openBackupDatabase = vi.hoisted(() => vi.fn());
const createQueue = vi.hoisted(() => vi.fn());
const sendBackupPing = vi.hoisted(() => vi.fn());
// The real B2 store, watched, so a test can see that a run never made one.
const createB2Store = vi.hoisted(() => vi.fn());

vi.mock("./run", async (original) => ({ ...(await original<typeof import("./run")>()), runBackup }));
vi.mock("./dump", async (original) => ({ ...(await original<typeof import("./dump")>()), openBackupDatabase }));
vi.mock("./notify", async (original) => ({ ...(await original<typeof import("./notify")>()), sendBackupPing }));
vi.mock("../queue", () => ({ createQueue }));
vi.mock("./b2", async (original) => {
  const real = await original<typeof import("./b2")>();
  createB2Store.mockImplementation(real.createB2Store);
  return { ...real, createB2Store };
});

import { RECORDED, startFakePostgres, type FakePostgres, type Refusal } from "../../../../tests/fake-postgres";
import { FakeStore } from "./fake-store";
import { startBackupRun } from "./start";

const PASSWORD = "made-up-password-0123456789";
const DATABASE = `postgresql://tuckaway_backup.madeupref:${PASSWORD}@pooler.example.com:5432/postgres`;
const PING = "https://hc-ping.example.com/made-up-check";
const RESULT = { outcome: "ok", accounts: 1, departed: 0, left: 0, uploaded: 2, hidden: 0, strays: 0, repaired: 0, snapshot: true };

let recipient: string;
let hybrid: string;
beforeAll(async () => {
  recipient = await identityToRecipient(await generateX25519Identity());
  hybrid = await identityToRecipient(await generateHybridIdentity());
});

let lines: string[];
let database: { close: ReturnType<typeof vi.fn> };
const folders: string[] = [];

beforeEach(() => {
  lines = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    lines.push(line);
  });
  database = { close: vi.fn().mockResolvedValue(undefined) };
  openBackupDatabase.mockReset().mockReturnValue(database);
  runBackup.mockReset().mockResolvedValue(RESULT);
  createQueue.mockReset().mockReturnValue({ name: "the queue" });
  sendBackupPing.mockReset().mockResolvedValue("ok");
  createB2Store.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function b2Settings(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    BACKUP_DATABASE_URL: DATABASE,
    BACKUP_B2_KEY_ID: "005madeupkeyid0000000001",
    BACKUP_B2_KEY: "K005MadeUpApplicationKeyValue0",
    BACKUP_B2_BUCKET: "tuckaway-backups-test01",
    BACKUP_AGE_RECIPIENT: recipient,
    BACKUP_HEALTHCHECK_URL: PING,
    ...overrides,
  };
}

describe("a backup run", () => {
  it("with no backup settings, reads nothing, calls nothing and says not_configured", async () => {
    const result = await startBackupRun({});

    expect(result).toMatchObject({ outcome: "not_configured", accounts: 0, snapshot: false });
    for (const mock of [openBackupDatabase, createQueue, runBackup, sendBackupPing]) expect(mock).not.toHaveBeenCalled();
    expect(lines.map((line) => JSON.parse(line))).toEqual([expect.objectContaining({ event: "backup_run", outcome: "not_configured" })]);
  });

  it("with a setting wrong, names it, pings /fail when the alert's address is good, and reads nothing", async () => {
    const result = await startBackupRun(b2Settings({ BACKUP_B2_BUCKET: "b2-reserved" }));

    expect(result).toMatchObject({ outcome: "config_error", setting: "store_bucket" });
    expect(sendBackupPing).toHaveBeenCalledWith(new URL(PING), "fail", "config_error");
    expect(openBackupDatabase).not.toHaveBeenCalled();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "backup_run", outcome: "config_error", setting: "store_bucket" });
    expect(lines[0]).not.toContain(PASSWORD);
  });

  // USE-335: the setting a deployer is likeliest to fill with the wrong line.
  describe("with an age key it can't use", () => {
    const EXPECTS =
      'BACKUP_AGE_RECIPIENT takes the public key age-keygen prints after "Public key:": age1pq1… for a post-quantum key or age1… for a classic one. Never the AGE-SECRET-KEY- line.';
    const LOGGED = ["accounts", "departed", "event", "hidden", "left", "ms", "outcome", "repaired", "setting", "snapshot", "source", "strays", "uploaded"];

    it.each<[string, () => Promise<string>]>([
      ["the post-quantum private key", () => generateHybridIdentity()],
      ["the post-quantum public key cut at 1,000 characters", async () => hybrid.slice(0, 1000)],
      ["the public key with age-keygen's label in front", async () => `Public key: ${hybrid}`],
    ])("given %s, stops before the queue, the store and the database, and says what the setting takes", async (_name, make) => {
      const value = await make();
      const result = await startBackupRun(b2Settings({ BACKUP_AGE_RECIPIENT: value }));

      expect(result).toEqual({ outcome: "config_error", setting: "age_recipient", expects: EXPECTS, accounts: 0, departed: 0, left: 0, uploaded: 0, hidden: 0, strays: 0, repaired: 0, snapshot: false });
      for (const mock of [createQueue, createB2Store, openBackupDatabase, runBackup]) expect(mock).not.toHaveBeenCalled();
      expect(sendBackupPing).toHaveBeenCalledWith(new URL(PING), "fail", "config_error");
      // The words are in the reply only; the log line keeps to its codes and counts.
      expect(lines).toHaveLength(1);
      const logged = JSON.parse(lines[0]);
      expect(Object.keys(logged).sort()).toEqual(LOGGED);
      expect(logged).toMatchObject({ source: "worker", event: "backup_run", outcome: "config_error", setting: "age_recipient" });
      const said = JSON.stringify(result) + lines.join("\n");
      for (let at = 0; at + 16 <= value.length; at += 1) expect(said).not.toContain(value.slice(at, at + 16));
    });

    it("says it for the age key's setting alone", async () => {
      expect(await startBackupRun(b2Settings({ BACKUP_B2_BUCKET: "b2-reserved" }))).not.toHaveProperty("expects");
      expect(await startBackupRun(b2Settings({ BACKUP_HEALTHCHECK_URL: "" }))).not.toHaveProperty("expects");
    });

    it("runs with either kind of public key", async () => {
      for (const key of [hybrid, recipient]) expect(await startBackupRun(b2Settings({ BACKUP_AGE_RECIPIENT: key }))).toEqual(RESULT);
      expect(runBackup.mock.calls.map(([deps]) => deps.recipient)).toEqual([hybrid, recipient]);
      expect(createB2Store).toHaveBeenCalledTimes(2);
    });
  });

  it("with the alert's own address wrong, has nowhere to ping", async () => {
    const result = await startBackupRun(b2Settings({ BACKUP_HEALTHCHECK_URL: "http://hc-ping.example.com/x" }));

    expect(result).toMatchObject({ outcome: "config_error", setting: "healthcheck_url" });
    expect(sendBackupPing).not.toHaveBeenCalled();
  });

  it("without the Supabase settings, says so without the cause", async () => {
    createQueue.mockImplementation(() => {
      throw new Error(`missing ${PASSWORD}`);
    });

    const result = await startBackupRun(b2Settings());

    expect(result).toMatchObject({ outcome: "config_error", setting: "supabase" });
    expect(sendBackupPing).toHaveBeenCalledWith(new URL(PING), "fail", "config_error");
    expect(lines.join("\n")).not.toContain(PASSWORD);
    expect(openBackupDatabase).not.toHaveBeenCalled();
  });

  it("runs once with B2, the database and the queue, and closes the connection after", async () => {
    const result = await startBackupRun(b2Settings({ VERCEL_GIT_COMMIT_SHA: "abc1234" }));

    expect(result).toEqual(RESULT);
    expect(openBackupDatabase).toHaveBeenCalledWith(expect.objectContaining({ status: "ok", host: "pooler.example.com", username: "tuckaway_backup.madeupref" }));
    expect(runBackup).toHaveBeenCalledTimes(1);
    const deps = runBackup.mock.calls[0][0];
    expect(deps).toMatchObject({ recipient, commit: "abc1234", database, queue: { name: "the queue" } });
    expect(deps.store).not.toBeInstanceOf(FakeStore);
    expect(database.close).toHaveBeenCalledTimes(1);

    await deps.ping("fail", "store_error");
    expect(sendBackupPing).toHaveBeenLastCalledWith(new URL(PING), "fail", "store_error", { triggers: undefined });
    // The trigger check's field goes with the backup's own outcome (USE-246).
    await deps.ping("fail", "ok", "missing:one_authenticator");
    expect(sendBackupPing).toHaveBeenLastCalledWith(new URL(PING), "fail", "ok", { triggers: "missing:one_authenticator" });
    await deps.ping("success", "ok", "ok");
    expect(sendBackupPing).toHaveBeenLastCalledWith(new URL(PING), "success", "ok", { triggers: "ok" });
  });

  it("reads the sign-in service's version at the project's address with the publishable key, never the secret key (USE-290)", async () => {
    const PROJECT = "https://madeupref.supabase.example.com";
    const PUBLISHABLE = "sb_publishable_SENTINEL-publishable-key";
    const SECRET = "sb_secret_SENTINEL-service-key";
    const requests: { url: string; headers: [string, string][] }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ url: String(input), headers: [...new Headers(init?.headers)] });
        return new Response(JSON.stringify({ version: "v2.201.0", name: "GoTrue" }), { status: 200 });
      }),
    );

    await startBackupRun(b2Settings({ NEXT_PUBLIC_SUPABASE_URL: PROJECT, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE, SUPABASE_SECRET_KEY: SECRET }));
    const deps = runBackup.mock.calls[0][0];

    expect(await deps.signInVersion(5_000)).toBe("moved:v2.200.0->v2.201.0");
    expect(requests).toEqual([{ url: `${PROJECT}/auth/v1/health`, headers: [["apikey", PUBLISHABLE]] }]);
    expect(JSON.stringify(requests)).not.toContain(SECRET);
    // The field goes with the ping, after the trigger check's.
    await deps.ping("fail", "ok", "ok", "moved:v2.200.0->v2.201.0");
    expect(sendBackupPing).toHaveBeenLastCalledWith(new URL(PING), "fail", "ok", { triggers: "ok", signInVersion: "moved:v2.200.0->v2.201.0" });
  });

  it("is unreadable, asking nothing, without the project's address or its publishable key, even with the secret key set (USE-290)", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await startBackupRun(b2Settings({ SUPABASE_SECRET_KEY: "sb_secret_SENTINEL-service-key", NEXT_PUBLIC_SUPABASE_URL: "https://madeupref.supabase.example.com" }));
    await startBackupRun(b2Settings({ NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_SENTINEL-publishable-key" }));

    for (const [deps] of runBackup.mock.calls) expect(await deps.signInVersion(5_000)).toBe("unreadable");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("closes the connection, and still answers, when closing fails", async () => {
    database.close.mockRejectedValue(new Error("closing"));
    expect(await startBackupRun(b2Settings())).toEqual(RESULT);
  });

  it("uses the drill's folder under `next dev`, with no alert to ping", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const dir = mkdtempSync(path.join(tmpdir(), "tuckaway-drill-"));
    folders.push(dir);

    await startBackupRun({ BACKUP_DATABASE_URL: DATABASE, BACKUP_AGE_RECIPIENT: recipient, BACKUP_FAKE_STORE_DIR: dir });

    const deps = runBackup.mock.calls[0][0];
    expect(deps.store).toBeInstanceOf(FakeStore);
    expect(await deps.ping("fail", "store_error")).toBe("failed");
    expect(sendBackupPing).not.toHaveBeenCalled();
  });

  it("refuses a drill folder that holds something else", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const dir = mkdtempSync(path.join(tmpdir(), "tuckaway-drill-"));
    folders.push(dir);
    writeFileSync(path.join(dir, "index.json"), "{}");

    const result = await startBackupRun({ BACKUP_DATABASE_URL: DATABASE, BACKUP_AGE_RECIPIENT: recipient, BACKUP_FAKE_STORE_DIR: dir });

    expect(result).toMatchObject({ outcome: "config_error", setting: "fake_store" });
    expect(runBackup).not.toHaveBeenCalled();
  });
});

// USE-216. The run here is the real one, with the real database connection,
// against a made-up server on this computer that refuses every login as the
// database or the pooler does (tests/fake-postgres.ts). The B2 settings are
// made up, and nothing reaches B2: the run stops at its first read.
describe("a backup run that can't log in to the database", () => {
  const REF = "madeupref";
  const LOGIN_PASSWORD = `made-up-${randomBytes(12).toString("hex")}`;
  const servers: FakePostgres[] = [];
  const NONE = { accounts: 0, departed: 0, left: 0, uploaded: 0, hidden: 0, strays: 0, repaired: 0, snapshot: false };

  beforeEach(async () => {
    const dump = await vi.importActual<typeof import("./dump")>("./dump");
    const run = await vi.importActual<typeof import("./run")>("./run");
    openBackupDatabase.mockImplementation(dump.openBackupDatabase);
    runBackup.mockImplementation(run.runBackup);
  });

  afterEach(async () => {
    for (const server of servers.splice(0)) await server.close();
  });

  async function serverRefusing(refusal: Refusal) {
    const server = await startFakePostgres(refusal);
    servers.push(server);
    return server;
  }

  const address = (user: string, port: number) => `postgresql://${user}:${LOGIN_PASSWORD}@127.0.0.1:${port}/postgres`;

  it.each([
    ["postgres. in front of the role, the 21 December 2026 mistake", `postgres.tuckaway_backup.${REF}`],
    ["Supabase's own user from the Connect dialog, unchanged", `postgres.${REF}`],
    ["the project's superuser alone", "postgres"],
  ])("with %s, ends config_error database_url at once, pings /fail, and nothing reaches the database", async (_name, user) => {
    const server = await serverRefusing(RECORDED.poolerNoRole());

    const result = await startBackupRun(b2Settings({ BACKUP_DATABASE_URL: address(user, server.port) }));

    expect(result).toEqual({ outcome: "config_error", setting: "database_url", ...NONE });
    expect(sendBackupPing).toHaveBeenCalledWith(new URL(PING), "fail", "config_error");
    expect(server.startups).toEqual([]);
    for (const mock of [openBackupDatabase, createQueue, runBackup]) expect(mock).not.toHaveBeenCalled();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({ source: "worker", event: "backup_run", outcome: "config_error", setting: "database_url", ...NONE, ms: 0 });
    for (const value of [LOGIN_PASSWORD, REF, user, "127.0.0.1"]) expect(lines[0]).not.toContain(value);
  });

  it.each([
    ["the pooler finds no such role, as on 21 December 2026", `tuckaway_backup.${REF}`, RECORDED.poolerNoRole()],
    ["the pooler refuses the password", `tuckaway_backup.${REF}`, RECORDED.poolerPassword("tuckaway_backup")],
    ["the database refuses the password", "tuckaway_backup", RECORDED.databasePassword("tuckaway_backup")],
  ])("ends db_error auth, pings /fail, and logs nothing of the address or the server's words, when %s", async (_name, user, refusal) => {
    const server = await serverRefusing(refusal);

    const result = await startBackupRun(b2Settings({ BACKUP_DATABASE_URL: address(user, server.port) }));

    expect(server.startups).toEqual([expect.objectContaining({ user, application_name: "tuckaway-backup" })]);
    expect(result).toEqual({ outcome: "db_error", ...NONE });
    // The run never read the triggers: no field.
    expect(sendBackupPing).toHaveBeenCalledWith(new URL(PING), "fail", "db_error", { triggers: undefined });
    expect(sendBackupPing).toHaveBeenCalledTimes(1);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({ source: "worker", event: "backup_run", outcome: "db_error", errorCode: "auth", ...NONE, ms: expect.any(Number) });
    const said = refusal.error.find(([letter]) => letter === "M")![1];
    for (const value of [LOGIN_PASSWORD, REF, user, "127.0.0.1", said, "EAUTHQUERY", "password authentication"]) expect(lines[0]).not.toContain(value);
  });
});

import { describe, expect, it } from "vitest";

import { EnrichError } from "./errors";
import { createWorkerLogger, type LogFields } from "./log";

const JOB = "0b0e7a52-6c1f-4c56-9a53-0d6f5a7f3c11";
const ITEM = "5f0d2a4e-9a3b-4b7c-8d1e-2f3a4b5c6d7e";

function capture() {
  const lines: string[] = [];
  return { lines, log: createWorkerLogger((line) => lines.push(line)) };
}

describe("the worker logger", () => {
  it("writes identifiers and outcomes as one JSON line", () => {
    const { lines, log } = capture();
    log({ event: "job_finished", jobId: JOB, itemId: ITEM, kind: "enrich", outcome: "retry", errorCode: "ai_error", attempt: 2, ms: 153 });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({
      source: "worker",
      event: "job_finished",
      jobId: JOB,
      itemId: ITEM,
      kind: "enrich",
      outcome: "retry",
      errorCode: "ai_error",
      attempt: 2,
      ms: 153,
    });
  });

  it("keeps how the describe and embed steps ended, as codes only", () => {
    const { lines, log } = capture();
    log({ event: "job_finished", outcome: "done", description: "cut", vector: "failed" });
    expect(JSON.parse(lines[0])).toEqual({ source: "worker", event: "job_finished", outcome: "done", description: "cut", vector: "failed" });
    log({ event: "job_finished", description: "A title, SENTINEL", vector: "maximum input length is 8192 tokens SENTINEL" });
    expect(lines[1]).not.toContain("SENTINEL");
    expect(JSON.parse(lines[1])).toEqual({ source: "worker", event: "job_finished" });
  });

  // USE-52: the settings probe's line and a release that counted.
  it("keeps a probe's input type and a counted release as codes, and drops anything else in their place", () => {
    const { lines, log } = capture();
    log({ event: "config_probe", jobId: JOB, input: "image", outcome: "wrong_setting", ms: 12 });
    expect(JSON.parse(lines[0])).toEqual({ source: "worker", event: "config_probe", jobId: JOB, input: "image", outcome: "wrong_setting", ms: 12 });
    log({ event: "job_finished", outcome: "released", errorCode: "ai_config", counted: true });
    expect(JSON.parse(lines[1])).toEqual({ source: "worker", event: "job_finished", outcome: "released", errorCode: "ai_config", counted: true });
    log({ event: "job_finished", input: "Shopping list SENTINEL", counted: "yes SENTINEL" as unknown as true });
    log({ event: "job_finished", counted: false as unknown as true });
    expect(lines.slice(2).join("")).not.toContain("SENTINEL");
    expect(lines.slice(2).map((line) => JSON.parse(line))).toEqual([
      { source: "worker", event: "job_finished" },
      { source: "worker", event: "job_finished" },
    ]);
  });

  // USE-108: the capacity line is percentages and codes only.
  it("keeps the capacity check's percentages, closed as a boolean and the ping as a code, and drops anything else in their place", () => {
    const { lines, log } = capture();
    log({ event: "capacity", outcome: "ok", db: 41, storage: 12, egress: 63, closed: false, ping: "ok", ms: 9 });
    expect(JSON.parse(lines[0])).toEqual({ source: "worker", event: "capacity", outcome: "ok", db: 41, storage: 12, egress: 63, closed: false, ping: "ok", ms: 9 });
    log({
      event: "capacity",
      db: "41 MB SENTINEL" as unknown as number,
      storage: -1,
      closed: "yes SENTINEL" as unknown as boolean,
      ping: "https://hc-ping.example.com/SENTINEL",
    });
    expect(lines[1]).not.toContain("SENTINEL");
    expect(JSON.parse(lines[1])).toEqual({ source: "worker", event: "capacity" });
  });

  // USE-28: the sweep's line is counts only.
  it("keeps the sweep's counts, and drops a path, a name or an id given in their place", () => {
    const { lines, log } = capture();
    log({ event: "orphan_sweep", outcome: "ok", removed: 3, notRemoved: 1, skipped: 2, owners: 2, ms: 40 });
    expect(JSON.parse(lines[0])).toEqual({ source: "worker", event: "orphan_sweep", outcome: "ok", removed: 3, notRemoved: 1, skipped: 2, owners: 2, ms: 40 });
    const path = `${ITEM}/${JOB}.png`;
    log({ event: "orphan_sweep", removed: path as unknown as number, notRemoved: -1, skipped: Number.NaN, owners: ITEM as unknown as number, path, userId: ITEM, name: "x.png" } as LogFields);
    expect(lines[1]).not.toContain(ITEM);
    expect(lines[1]).not.toContain(".png");
    expect(JSON.parse(lines[1])).toEqual({ source: "worker", event: "orphan_sweep" });
  });

  // USE-47: the backup's line is counts and fixed codes only.
  it("keeps the backup run's counts and codes, and drops a name, a version or an id given in their place", () => {
    const { lines, log } = capture();
    log({ event: "backup_run", outcome: "partial", errorCode: "cap_or_denied", accounts: 3, departed: 1, left: 2, uploaded: 9, hidden: 4, strays: 0, repaired: 0, snapshot: false, ms: 1200 });
    expect(JSON.parse(lines[0])).toEqual({
      source: "worker",
      event: "backup_run",
      outcome: "partial",
      errorCode: "cap_or_denied",
      accounts: 3,
      departed: 1,
      left: 2,
      uploaded: 9,
      hidden: 4,
      strays: 0,
      repaired: 0,
      snapshot: false,
      ms: 1200,
    });
    const name = `o/${"a".repeat(52)}`;
    log({
      event: "backup_run",
      outcome: "tampered",
      accounts: ITEM as unknown as number,
      uploaded: -1,
      hidden: Number.NaN,
      repaired: name as unknown as number,
      snapshot: "yes" as unknown as boolean,
      errorCode: "4_z27c88f1d182b150646ff0b16_f200ec353a2184825_d20180606_m193526_c001_v0001039_t0028",
      name,
      bucket: "tuckaway-backups-example",
      userId: ITEM,
    } as LogFields);
    expect(lines[1]).not.toContain(ITEM);
    expect(lines[1]).not.toContain("o/");
    expect(lines[1]).not.toContain("tuckaway-backups");
    expect(lines[1]).not.toContain("4_z");
    expect(JSON.parse(lines[1])).toEqual({ source: "worker", event: "backup_run", outcome: "tampered" });
  });

  it("keeps what the check under runs/ found as codes, and drops a name or free text given in their place", () => {
    const { lines, log } = capture();
    log({ event: "backup_run", outcome: "tampered", alarms: "runs_replaced,runs_hidden_early" });
    log({ event: "backup_run", outcome: "tampered", alarms: "runs/20261218T030000Z.age" });
    log({ event: "backup_run", outcome: "tampered", alarms: "runs_replaced, see 4_zabc" });
    log({ event: "backup_run", outcome: "tampered", alarms: Array.from({ length: 11 }, () => "runs_replaced").join(",") });
    expect(lines.map((line) => JSON.parse(line).alarms)).toEqual(["runs_replaced,runs_hidden_early", undefined, undefined, undefined]);
  });

  it("keeps the trigger check's field in its fixed form only, and drops anything else given in its place (USE-246)", () => {
    const { lines, log } = capture();
    const kept = ["ok", "missing:one_authenticator", "changed:google_identity_allowed,items_file_limit", "missing:sign_up_claim;changed:items_no_multipart", "unreadable"];
    for (const triggers of kept) log({ event: "backup_run", outcome: "ok", triggers });
    const dropped = ["missing:00000000-0000-4000-8000-00000000000a", "missing:a\nchanged:b", "changed:A", "OK", "connection refused", `missing:${"a".repeat(401)}`];
    for (const triggers of dropped) log({ event: "backup_run", outcome: "ok", triggers });
    expect(lines.map((line) => JSON.parse(line).triggers)).toEqual([...kept, ...dropped.map(() => undefined)]);
  });

  it("writes a backup run's own outcome straight after the event, and the trigger check's field straight after it", () => {
    const { lines, log } = capture();
    log({ event: "backup_run", accounts: 2, snapshot: true, errorCode: "cap_or_denied", alarms: "runs_replaced", triggers: "missing:google_identity_allowed", outcome: "store_error", ms: 5 });
    expect(Object.keys(JSON.parse(lines[0]))).toEqual(["source", "event", "outcome", "triggers", "errorCode", "accounts", "snapshot", "alarms", "ms"]);
    expect(lines[0]).toMatch(/^\{"source":"worker","event":"backup_run","outcome":"store_error","triggers":"missing:google_identity_allowed",/);
  });

  it("keeps the sign-in service's version field in its fixed form only, and drops anything else given in its place (USE-290)", () => {
    const { lines, log } = capture();
    const kept = ["ok", "moved:v2.200.0->v2.201.0", "moved:v2.200.0->v2.199.0", "unreadable", "not_a_version"];
    for (const signInVersion of kept) log({ event: "backup_run", outcome: "ok", signInVersion });
    const dropped = ["v2.201.0", "moved:v2.200.0->v2.201.0\noutcome=ok", "moved:v2.200.0->v2.201.0-rc.1", "OK", "GoTrue is a user registration and authentication API", '{"version":"v2.201.0"}', "missing:one_authenticator"];
    for (const signInVersion of dropped) log({ event: "backup_run", outcome: "ok", signInVersion });
    expect(lines.map((line) => JSON.parse(line).signInVersion)).toEqual([...kept, ...dropped.map(() => undefined)]);
  });

  it("writes the sign-in service's version straight after the trigger check's field (USE-290)", () => {
    const { lines, log } = capture();
    log({ event: "backup_run", accounts: 2, snapshot: true, signInVersion: "moved:v2.200.0->v2.201.0", errorCode: "cap_or_denied", triggers: "ok", outcome: "store_error", ms: 5 });
    expect(Object.keys(JSON.parse(lines[0]))).toEqual(["source", "event", "outcome", "triggers", "signInVersion", "errorCode", "accounts", "snapshot", "ms"]);
    expect(lines[0]).toMatch(/^\{"source":"worker","event":"backup_run","outcome":"store_error","triggers":"ok","signInVersion":"moved:v2\.200\.0->v2\.201\.0",/);
  });

  it("drops every field that is not on the allow-list", () => {
    const { lines, log } = capture();
    const fields = {
      event: "job_finished",
      note: "SENTINEL note text",
      url: "https://example.com/SENTINEL",
      error: new Error("SENTINEL"),
      details: "Failing row contains (SENTINEL)",
      message: "SENTINEL",
    };
    log(fields as unknown as LogFields);
    expect(lines[0]).not.toContain("SENTINEL");
    expect(JSON.parse(lines[0])).toEqual({ source: "worker", event: "job_finished" });
  });

  it("drops allow-listed fields whose value is not an identifier, a code or a number", () => {
    const { lines, log } = capture();
    log({
      event: "SENTINEL free text",
      jobId: "SENTINEL",
      itemId: `${ITEM} SENTINEL`,
      kind: "https://example.com/SENTINEL",
      outcome: "SENTINEL: provider said no",
      errorCode: "Error: SENTINEL",
      attempt: "SENTINEL" as unknown as number,
      ms: Number.NaN,
    });
    expect(lines[0]).not.toContain("SENTINEL");
    expect(JSON.parse(lines[0])).toEqual({ source: "worker" });
  });
});

describe("EnrichError", () => {
  it("keeps a fixed code and its retryable flag", () => {
    const error = new EnrichError("blocked_address", false);
    expect(error.code).toBe("blocked_address");
    expect(error.retryable).toBe(false);
  });

  it("replaces anything that is not a plain code, so free text cannot travel in it", () => {
    const error = new EnrichError("fetch failed for https://example.com/SENTINEL", true);
    expect(error.code).toBe("internal");
    expect(error.message).not.toContain("SENTINEL");
    expect(String(error)).not.toContain("SENTINEL");
  });
});

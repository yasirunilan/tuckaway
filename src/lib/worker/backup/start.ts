import { createWorkerLogger, type WorkerLogger } from "../log";
import { createQueue } from "../queue";

import { createB2Store } from "./b2";
import { AGE_RECIPIENT_EXPECTS, HEALTHCHECK_URL_SETTING, readBackupConfig } from "./config";
import { openBackupDatabase } from "./dump";
import { FakeStore } from "./fake-store";
import { sendBackupPing, type PingKind } from "./notify";
import { runBackup, type BackupCounts, type BackupOutcome, type BackupResult } from "./run";
import { readSignInVersion } from "./sign-in-version";

const NOTHING: BackupCounts = { accounts: 0, departed: 0, left: 0, uploaded: 0, hidden: 0, strays: 0, repaired: 0, snapshot: false };

/** The alert's address alone, so that a run that cannot start can still say so. */
function pingAddress(env: Record<string, string | undefined>): URL | null {
  const text = (env[HEALTHCHECK_URL_SETTING] ?? "").trim();
  if (text === "" || text.length > 2048) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" && url.username === "" && url.password === "" && url.hash === "" ? url : null;
  } catch {
    return null;
  }
}

async function stopped(log: WorkerLogger, outcome: BackupOutcome, setting: string | undefined, ping: URL | null): Promise<BackupResult> {
  log({ event: "backup_run", outcome, setting, ...NOTHING, ms: 0 });
  if (outcome !== "not_configured" && ping) await sendBackupPing(ping, "fail", outcome);
  if (!setting) return { outcome, ...NOTHING };
  // The age key's setting is the one a deployer is likely to fill with the
  // wrong line, so the reply says what belongs there (USE-335). Only the
  // reply: the log line keeps to codes (threat 24).
  return setting === "age_recipient" ? { outcome, setting, expects: AGE_RECIPIENT_EXPECTS, ...NOTHING } : { outcome, setting, ...NOTHING };
}

/**
 * One backup run with the deployment's own settings, for the backup route.
 * It never throws. The caller decides who may start a run; this function
 * checks nothing. `requestAt` is when the request arrived: the run's limits
 * count from it.
 */
export async function startBackupRun(env: Record<string, string | undefined> = process.env, requestAt: number = Date.now()): Promise<BackupResult> {
  const log = createWorkerLogger();
  const answer = readBackupConfig(env);
  if (answer.status === "not_configured") return stopped(log, "not_configured", undefined, null);
  if (answer.status === "config_error") return stopped(log, "config_error", answer.setting, pingAddress(env));

  const { config } = answer;
  let queue;
  try {
    // Missing Supabase settings: the cause is not logged or returned.
    queue = createQueue(undefined, { log });
  } catch {
    return stopped(log, "config_error", "supabase", config.ping);
  }
  let store;
  try {
    store = config.store.kind === "b2" ? createB2Store(config.store) : new FakeStore({ dir: config.store.dir });
  } catch {
    // The drill's folder holds something that is not a fake store.
    return stopped(log, "config_error", "fake_store", config.ping);
  }
  const database = openBackupDatabase(config.database);
  try {
    return await runBackup({
      recipient: config.recipient,
      commit: config.commit,
      store,
      database,
      queue,
      log,
      now: Date.now,
      startedAt: requestAt,
      // The project's address and its publishable key, which every visitor's browser holds: never the secret key.
      signInVersion: (withinMs: number) =>
        readSignInVersion({ url: env.NEXT_PUBLIC_SUPABASE_URL, publishableKey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, timeoutMs: withinMs }),
      ping: async (kind: PingKind, outcome: BackupOutcome, triggers?: string, signInVersion?: string) =>
        config.ping ? sendBackupPing(config.ping, kind, outcome, { triggers, signInVersion }) : "failed",
    });
  } finally {
    // A connection that will not close cleanly does not change the outcome.
    await database.close().catch(() => {});
  }
}

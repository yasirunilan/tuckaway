// What `pnpm backup:restore` starts (USE-410; README, "Restoring from a
// backup"). A restore is needed on a bad day, so it asks for each value, one
// at a time, checks it at once, and loads nothing before a yes:
//
//   pnpm backup:restore
//     A restore into a new, empty project.
//   pnpm backup:restore --drill
//     The restore drill (README, health check 42): into this checkout's own
//     local stack, whose addresses and key it finds itself.
//
// Either may be given `--from-dir <folder>`: the made-up drill's folder in
// place of the bucket. Anything else after the command is the form with
// flags, scripts/backup-restore.mjs, unchanged.
//
// This is a layer in front of that tool, in the same process: it collects the
// values and calls the same three steps, so every check a restore makes, it
// makes here too. The keys stay in this process's memory. They are never in a
// file, an argument, the environment or another program, and nothing typed
// ever shows (scripts/held-terminal.mjs). No value is sent anywhere before it
// looks like the one its question wants (scripts/restore-values.mjs).
//
// It writes no file and starts no program. For the drill, backup-drill.mjs
// starts Docker and the repository's CLI, before the first question.

import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";

import {
  createB2Reader,
  createDirReader,
  listSnapshots,
  loadBackup,
  LOOPBACK,
  main as restoreWithFlags,
  makeReady,
  openBackup,
  postgresTarget,
  readAgeIdentities,
  readMainKeys,
  readsItemsBucket,
  Refused,
  reportCheck,
  SNAPSHOT_LIMITS,
  storageUploader,
  targetAddress,
  UNEXPECTED,
  UNEXPECTED_LOADING,
  USAGE,
} from "./backup-restore.mjs";
import { drillTarget, localTargetProblem, readStackConfig } from "./backup-drill.mjs";
import { holdTerminal, NotATerminal } from "./held-terminal.mjs";
import * as values from "./restore-values.mjs";

const { QUESTIONS } = values;

export const HELP = [
  "pnpm backup:restore                asks for each value, and loads a backup into a new project",
  "pnpm backup:restore --drill        the same for the restore drill, into this checkout's own stack",
  "Either may be given --from-dir <folder>, the made-up drill's folder in place of the bucket.",
  "",
  "Without questions:",
  USAGE,
].join("\n");

const STOPPED = "Stopped. Nothing was loaded.";
const STOPPED_LOADING = "Stopped while loading. The rows' transaction was rolled back if it had not finished; check the target before trying again.";
/** Supabase's pooler refuses an address for two minutes after 10 wrong passwords, so three are enough. */
const PASSWORD_TRIES = 3;
const CERTIFICATE_BYTES = 64 * 1024;

/**
 * The questions these arguments ask for, or null for the form with flags.
 * @param {string[]} argv
 * @returns {{ drill: boolean, fromDir: string | null } | { help: true } | null}
 */
export function questionsFor(argv) {
  if (argv.length === 1 && argv[0] === "--help") return { help: true };
  const rest = [...argv];
  const drill = rest.includes("--drill");
  if (drill) rest.splice(rest.indexOf("--drill"), 1);
  if (rest.length === 0) return { drill, fromDir: null };
  if (rest.length === 2 && rest[0] === "--from-dir" && !rest[1].startsWith("--")) return { drill, fromDir: rest[1] };
  return null;
}

/**
 * What an error of the new project's database means for the questions before
 * it. Its message is read, and never shown.
 * @param {any} error
 * @returns {"password" | "blocked" | "certificate" | "address"}
 */
export function databaseFault(error) {
  const code = String(error?.code ?? "");
  const message = String(error?.message ?? "");
  if (/circuit ?breaker|too many authentication/i.test(message)) return "blocked";
  if (code === "28P01" || code === "28000") return "password";
  if (/CERT|SELF_SIGNED|UNABLE_TO_(?:VERIFY|GET_ISSUER)/.test(code)) return "certificate";
  return "address";
}

/** The questions, on a terminal held by the caller. Answers the exit code. */
async function ask({ drill, fromDir }, terminal, run, deps) {
  const {
    fetchImpl = fetch,
    target = postgresTarget,
    uploader = storageUploader,
    takesKey = readsItemsBucket,
    stackConfig = readStackConfig,
    drillStack = drillTarget,
    limits = SNAPSHOT_LIMITS,
    timeZone,
  } = deps;
  // After Ctrl-C the terminal is on its way back to the shell: nothing more is said.
  const say = (text) => {
    if (!run.stopped) terminal.say(text);
  };
  const hear = (question) => {
    run.asked = true;
    return terminal.ask(`\n${question}`);
  };

  /** Asks until `read` takes the answer. */
  const askFor = async (asks, read) => {
    for (;;) {
      const found = await read(await hear(asks.join("\n")));
      if (found.refusal === undefined) return found;
      say(found.refusal);
    }
  };
  const askChoice = async (question, count) => (await askFor([question], (raw) => values.readChoice(raw, count))).number;

  // --- where it goes ---

  const askAddress = async () => {
    const { value } = await askFor(QUESTIONS.address.asks, (raw) => values.readAddress(raw, (host) => LOOPBACK.has(host)));
    if (value.api === null) value.api = (await askFor(QUESTIONS.project.asks, values.readProject)).value;
    const problem = localTargetProblem({ db: value.address, api: value.api, local: LOOPBACK, config: stackConfig });
    if (problem) throw new Refused("local_target_refused", `local_target_refused: ${problem} Nothing was loaded.`);
    say(`Accepted: ${value.ref === null ? "" : `project ${value.ref}, `}at ${value.host}.`);
    return value;
  };
  const askCertificate = async () => {
    const { text } = await askFor(QUESTIONS.certificate.asks, (raw) => {
      const found = values.readCertificate(raw);
      if (!("path" in found)) return found;
      try {
        const file = statSync(found.path);
        const inFile = file.isFile() && file.size <= CERTIFICATE_BYTES ? readFileSync(found.path, "utf8") : "";
        if (values.isCertificate(inFile)) return { text: inFile };
      } catch {
        return { refusal: values.refusal("certificate", "That file couldn't be read.") };
      }
      return { refusal: values.refusal("certificate", "That file isn't a certificate.") };
    });
    say("Accepted.");
    return text;
  };

  /** Questions 1 to 3, until the new project's database opens with their answers. */
  const askDatabase = async () => {
    let project = null;
    let ca = null;
    let password = null;
    let wrong = 0;
    for (;;) {
      project ??= await askAddress();
      ca ??= await askCertificate();
      password ??= (await askFor(QUESTIONS.password.asks, values.readPassword)).value;
      say("Trying it...");
      const { address } = project;
      const tried = target(address, ca, password);
      let fault = null;
      try {
        await tried.reach();
      } catch (error) {
        fault = databaseFault(error);
      } finally {
        await tried.end().catch(() => {});
      }
      if (fault === null) {
        say("Accepted: the new project's database opens with it.");
        const given = [address, ca, password];
        return { api: project.api, into: `${project.ref === null ? "the project" : `project ${project.ref},`} at ${project.host}`, open: () => target(...given) };
      }
      if (fault === "blocked") throw new Refused("password_blocked", "The new project's database refuses logins from here for a while, after too many wrong passwords. Wait two minutes, then start again. Nothing was loaded.");
      if (fault === "password") {
        wrong += 1;
        if (wrong === PASSWORD_TRIES) throw new Refused("password_refused", "The new project's database refused three passwords, and refuses every login for two minutes after ten. Look the password up, then start again. Nothing was loaded.");
        say(values.refusal("password", "The database refused that password."));
        password = null;
      } else if (fault === "certificate") {
        say(values.refusal("certificate", "That certificate isn't the one this database has."));
        ca = null;
      } else {
        say(values.refusal("address", "No database answered at that address, or this computer is offline."));
        project = null;
        password = null;
      }
    }
  };
  const askSecretKey = async (api) => {
    const { value } = await askFor(QUESTIONS.secretKey.asks, async (raw) => {
      const found = values.readSecretKey(raw);
      if (found.refusal !== undefined) return found;
      say("Trying it...");
      const answer = await takesKey(api, found.value, fetchImpl);
      if (answer === "ok") return found;
      if (answer === "missing") throw new Refused("no_items_bucket", "The new project has no `items` bucket: push the migrations into it first (README, \"Restoring from a backup\", step 1). Nothing was loaded.");
      return { refusal: values.refusal("secretKey", answer === "refused" ? "The new project refused that key." : "The new project didn't answer, so the key isn't checked yet.") };
    });
    say("Accepted: the new project takes it.");
    return value;
  };

  // --- the keys ---

  /** @param {"ageKey" | "otherAgeKey"} question @returns the identities, or null for no */
  const askAgeKey = async (question = "ageKey") => {
    const { identities } = await askFor(QUESTIONS[question].asks, async (raw) => {
      if (question === "otherAgeKey" && values.isNo(raw)) return { identities: null };
      const found = values.readAgeKey(raw, question);
      if (found.refusal !== undefined) return found;
      const bytes = Buffer.from(found.value.text, "utf8");
      for (;;) {
        const passphrase = found.value.sealed ? (await askFor(QUESTIONS.passphrase.asks, values.readPassphrase)).value : "";
        try {
          return { identities: await readAgeIdentities(bytes, async () => passphrase) };
        } catch (caught) {
          if (!(caught instanceof Refused)) throw caught;
          if (!caught.facts.passphrase) return { refusal: values.ageKeyNotWhole(question) };
          say(values.WRONG_PASSPHRASE);
        }
      }
    });
    if (identities !== null) say("Accepted.");
    return identities;
  };

  /** One main key as readMainKeys gives it, or null for no. `id` is the one it must have. */
  const askMainKey = async (id = null) => {
    const question = id === null ? "mainKey" : "otherMainKey";
    const { keys } = await askFor(id === null ? QUESTIONS.mainKey.asks : QUESTIONS.otherMainKey.asks(id), async (raw) => {
      if (id !== null && values.isNo(raw)) return { keys: null };
      const found = values.readMainKey(raw, id);
      if (found.refusal !== undefined) return found;
      const check = found.value.check ?? (await askFor(QUESTIONS.mainKeyCheck.asks, values.readMainKeyCheck)).value;
      try {
        return { keys: readMainKeys([values.mainKeyFile(found.value.key, check)]) };
      } catch (caught) {
        if (!(caught instanceof Refused)) throw caught;
        return { refusal: values.mainKeyMismatch(question) };
      }
    });
    if (keys !== null) say(`Accepted: main key ${[...keys.keys()].join("")}, and its check value fits.`);
    return keys;
  };

  /** Questions 7 and 8, until Backblaze lists the backups with their answers. */
  const askBackblaze = async () => {
    for (;;) {
      const { value: keyId } = await askFor(QUESTIONS.restoreKeyId.asks, values.readRestoreKeyId);
      const { value: key } = await askFor(QUESTIONS.restoreKey.asks, values.readRestoreKey);
      let bucket;
      for (;;) {
        say("Trying it...");
        const reader = createB2Reader({ keyId, key, bucket }, fetchImpl);
        try {
          await listSnapshots(reader);
          say("Accepted: Backblaze takes it.");
          return reader;
        } catch (caught) {
          if (!(caught instanceof Refused)) throw caught;
          const { why } = caught.facts;
          if (why === "bucket" || (why === "reach" && bucket !== undefined)) {
            if (bucket !== undefined) say(values.refusal("bucket", "That key doesn't open a bucket with that name."));
            bucket = (await askFor(QUESTIONS.bucket.asks, values.readBucket)).value;
            continue;
          }
          say(
            caught.code !== "store_auth"
              ? "Backblaze couldn't be reached. Check the internet connection, then give the restore key's id and the restore key again."
              : why === "writer"
                ? "That is the writer key, which can't read the backups. Give the restore key's id and the restore key, named tuckaway-backup-restore."
                : why === "key"
                  ? "Backblaze refused that id with that key. Give the restore key's id and the restore key again."
                  : "That key isn't limited to the bucket of the backups, or can't read it. Give the restore key's id and the restore key, named tuckaway-backup-restore.",
          );
          break;
        }
      }
    }
  };

  // --- which backup ---

  /** The stamps there are now, newest first. */
  const stampsIn = async (reader) => {
    const { snapshots } = await listSnapshots(reader);
    if (snapshots.length === 0) throw new Refused("no_snapshot", "There is no backup in that bucket. Nothing was loaded.");
    return snapshots.map((entry) => entry.stamp).reverse();
  };
  const askBackup = async (title, stamps, newest) => {
    let shown = Math.min(values.FIRST_SHOWN, stamps.length);
    for (;;) {
      const all = shown === stamps.length;
      const found = await askFor([values.backupQuestion({ title, stamps, newest, shown, timeZone })], (raw) => values.readChoice(raw, shown, !all));
      if (found.number !== undefined) return stamps[found.number - 1];
      shown = stamps.length;
    }
  };
  /** What --deletions-from would name for this backup, or undefined for the newest. */
  const askDeletions = async (stamps, chosen) => {
    const newest = stamps[0];
    if (chosen === newest) return undefined;
    const between = stamps.filter((stamp) => stamp > chosen && stamp < newest);
    const answer = await askChoice(values.deletionsQuestion(between.length > 0), between.length > 0 ? 3 : 2);
    if (answer === 1) return undefined;
    return answer === 2 ? chosen : askBackup(values.WHICH_DELETIONS, between, newest);
  };

  // --- the restore ---

  let stack = null;
  if (drill) {
    // Before any question, so that no key is given on a checkout, a shell or a stack the drill refuses.
    say("Checking the drill's stack.");
    stack = drillStack();
    if (stack.refusal !== undefined) throw new Refused("drill_refused", stack.refusal);
    const problem = localTargetProblem({ db: stack.db, api: stack.api, local: LOOPBACK, config: stackConfig });
    if (problem) throw new Refused("local_target_refused", `local_target_refused: ${problem} Nothing was loaded.`);
  }
  const folder = fromDir === null ? null : createDirReader(fromDir);
  say([...(stack ? values.FIRST_SCREEN_DRILL(stack.id) : values.FIRST_SCREEN), ...values.HOW_IT_WORKS].join("\n"));

  const goes = stack ? { api: stack.api, into: `the drill's own stack on this computer, ${stack.id}`, open: () => target(stack.db, null, targetAddress(stack.db).password) } : await askDatabase();
  const secretKey = stack ? stack.secretKey : await askSecretKey(goes.api);
  const identities = await askAgeKey();
  const mainKeys = await askMainKey();
  const reader = folder ?? (await askBackblaze());

  /**
   * Opens one backup and checks everything a restore checks, asking for a key
   * it needs. Null when it was refused, with why: the owner chooses again.
   */
  const check = async (at, deletionsFrom) => {
    for (;;) {
      say("\nChecking the backup. This can take a few minutes.");
      let opened = null;
      try {
        const backup = await openBackup({ reader, identities, mainKeys, at, deletionsFrom, limits, log: say });
        opened = goes.open();
        return { backup, ...(await makeReady({ reader, identities, mainKeys, backup, target: opened, log: say })) };
      } catch (caught) {
        // A target that isn't empty is refused whatever the backup.
        if (!(caught instanceof Refused) || caught.code === "target_not_empty") throw caught;
        say(values.explainRefusal(caught, at));
        const needed = values.neededKey(caught);
        if (needed?.mainKey) {
          const more = await askMainKey(needed.mainKey);
          if (more === null) return null;
          for (const [id, key] of more) mainKeys.set(id, key);
        } else if (needed?.ageKey) {
          const more = await askAgeKey("otherAgeKey");
          if (more === null) return null;
          identities.push(...more);
        } else {
          return null;
        }
      } finally {
        await opened?.end().catch(() => {});
      }
    }
  };

  if (stack) {
    // The drill's first half: an older backup, whose deleted note must stay out (USE-178). It loads nothing.
    for (;;) {
      const stamps = await stampsIn(reader);
      if (stamps.length === 1) {
        say("There is only one backup, so there is no older one to check first.");
        break;
      }
      const older = stamps.slice(1);
      const chosen = await askBackup(values.WHICH_BACKUP_DRILL, older, stamps[0]);
      const ready = await check(chosen, undefined);
      if (!ready) continue;
      reportCheck({ ...ready, log: say });
      if (ready.prepared.accounts.some((account) => account.gone.length > 0) || ready.prepared.accountsGone > 0) {
        say("What was deleted after that backup would stay out. Next, the newest backup.");
        break;
      }
      say("Nothing in that backup was deleted later, so it doesn't show that a deleted note stays out. Choose one from before you deleted the note.");
    }
  }

  for (let first = true; ; first = false) {
    const stamps = await stampsIn(reader);
    const newest = stamps[0];
    // The drill loads the newest, and asks only when that one was refused.
    const chosen = stack && first ? newest : await askBackup(values.WHICH_BACKUP, stamps, newest);
    const deletionsFrom = await askDeletions(stamps, chosen);
    const ready = await check(chosen, deletionsFrom);
    if (!ready) continue;
    const { backup, prepared } = ready;
    const answer = await hear(
      values.summary({ stamp: backup.stamp, newest: backup.snapshots.at(-1).stamp, deletionsFrom: backup.deletionsFrom.stamp, into: goes.into, counts: values.tally(prepared, backup.snapshot), timeZone }),
    );
    if (!values.isYes(answer)) {
      say(STOPPED);
      return 1;
    }
    // Hours may have passed at the question: the target must still be empty, at the same migration.
    const opened = goes.open();
    try {
      say("Checking once more that nothing is in it yet, then loading.");
      const now = await opened.check(backup.snapshot);
      await opened.fits(prepared, now);
      if (run.stopped) return 1;
      run.loading = true;
      return await loadBackup({ reader, identities, backup, columns: now, prepared, target: opened, openUpload: () => uploader(goes.api, secretKey), log: say });
    } finally {
      await opened.end().catch(() => {});
    }
  }
}

/**
 * @param {string[]} [argv]
 * @param {Record<string, any>} [deps] stand-ins, for the tests
 * @returns {Promise<number>}
 */
export async function main(argv = process.argv.slice(2), deps = {}) {
  const { log = console.log, error = console.error, withFlags = restoreWithFlags, hold = holdTerminal } = deps;
  const questions = questionsFor(argv);
  if (questions === null) return withFlags(argv);
  if ("help" in questions) {
    log(HELP);
    return 0;
  }
  let terminal;
  try {
    terminal = hold();
  } catch (caught) {
    if (!(caught instanceof NotATerminal)) throw caught;
    error(values.NOT_A_TERMINAL);
    return 1;
  }
  const run = { asked: false, loading: false, stopped: false };
  let code = 1;
  try {
    code = await Promise.race([
      ask(questions, terminal, run, deps),
      terminal.stopped.then(() => {
        run.stopped = true;
        return 1;
      }),
    ]);
    if (run.stopped) terminal.say(`\n${run.loading ? STOPPED_LOADING : STOPPED}`);
  } catch (caught) {
    // A database's or a library's message can hold row data: never printed.
    terminal.say(caught instanceof Refused ? caught.message : run.loading ? UNEXPECTED_LOADING : UNEXPECTED);
  } finally {
    if (run.asked) terminal.say(values.LAST_LINE);
    await terminal.release();
  }
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  process.exitCode = await main(argv);
  // After Ctrl-C a request, or a load, may still be under way: it ends here.
  if (questionsFor(argv) !== null) process.exit();
}

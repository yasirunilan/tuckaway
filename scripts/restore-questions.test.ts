import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { rootCertificates } from "node:tls";

import { armor, Encrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import { describe, expect, it } from "vitest";

import { FakeStore } from "@/lib/worker/backup/fake-store";
import { buildSnapshot } from "@/lib/worker/backup/manifest";

import { mainKeySettings, type MainKeySettings } from "../tests/content-key-env";
import {
  A,
  A1,
  A2,
  ageKeyText,
  B,
  B1,
  folder,
  HOUR,
  identity,
  IMAGE,
  keyFileText,
  plant,
  plantedText,
  project,
  putLater,
  putSnapshot,
  recipient,
  STAMP0,
  T0,
  userRow,
  writeBackup,
  type BackupOptions,
} from "../tests/restore-backup";
import { main as restoreWithFlags, Refused, UNEXPECTED, UNEXPECTED_LOADING } from "./backup-restore.mjs";
import { makeContentKey } from "./content-key.mjs";
import { NotATerminal } from "./held-terminal.mjs";
import { databaseFault, HELP, main, questionsFor } from "./restore-questions.mjs";
import { KINDS, LAST_LINE, NOT_A_TERMINAL, QUESTIONS } from "./restore-values.mjs";

// A restore that asks for each value (USE-410), against the same made-up
// backups and the same stand-in for the new project as the form with flags.
// The terminal is a stand-in too: it answers each question from a list, so a
// test names the question every answer is for. The real terminal is
// scripts/held-terminal.test.ts. Every key and address is made up here.

const ALNUM = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789";
const some = (count: number, from = ALNUM) => Array.from(randomBytes(count), (byte) => from[byte % from.length]).join("");

const REF = some(20, "abcdefghijklmnopqrstuvwxyz");
const HOST = "aws-0-example.pooler.supabase.com";
const ADDRESS = `postgresql://postgres.${REF}:[YOUR-PASSWORD]@${HOST}:5432/postgres`;
const PASSWORD = `made-up-${some(16)}`;
const SECRET_KEY = `sb_secret_${some(31)}`;
const KEY_ID = `005${some(12, "0123456789abcdef")}0000000001`;
const RESTORE_KEY = `K005${some(27)}`;
const CERTIFICATE = rootCertificates[0];
const OWN_CONFIG = 'project_id = "restore-test"\n\n[api]\nport = 56721\n\n[db]\nport = 56722\n';
const mainKeyNote = (settings: MainKeySettings = mainKeySettings()) => keyFileText(settings.key!, settings.check!);

/** The start of each question, which a test's answers are listed by. */
const ASKED = {
  address: QUESTIONS.address.asks[0],
  project: QUESTIONS.project.asks[0],
  certificate: QUESTIONS.certificate.asks[0],
  password: QUESTIONS.password.asks[0],
  secretKey: QUESTIONS.secretKey.asks[0],
  ageKey: `${QUESTIONS.ageKey.asks[0]}\n`,
  otherAgeKey: QUESTIONS.otherAgeKey.asks[0],
  passphrase: QUESTIONS.passphrase.asks[0],
  mainKey: `${QUESTIONS.mainKey.asks[0]}\n`,
  otherMainKey: "Main key k",
  mainKeyCheck: QUESTIONS.mainKeyCheck.asks[0],
  restoreKeyId: QUESTIONS.restoreKeyId.asks[0],
  restoreKey: `${QUESTIONS.restoreKey.asks[0]}\n`,
  bucket: QUESTIONS.bucket.asks[0],
  backup: "Which backup? ",
  drillBackup: "Which backup is from before you deleted the note?",
  deletions: "This isn't the newest backup.",
  laterBackup: "Which later backup says",
  yes: "Nothing is loaded yet.",
} as const;
type Asked = keyof typeof ASKED;
type Answer = [Asked, string];

const TARGET: Answer[] = [
  ["address", ADDRESS],
  ["certificate", CERTIFICATE],
  ["password", PASSWORD],
  ["secretKey", SECRET_KEY],
];
const keys = (mainKey: MainKeySettings = mainKeySettings()): Answer[] => [
  ["ageKey", ageKeyText(identity, recipient)],
  ["mainKey", mainKeyNote(mainKey)],
];

const CTRL_C = "ctrl-c";
type RunOptions = {
  argv?: string[];
  dir?: string;
  answers: Answer[];
  project?: ReturnType<typeof project>;
  /** What the new project's database does when it is first reached, call by call. */
  reach?: (() => void)[];
  takesKey?: string[];
  fetchImpl?: typeof fetch;
  deps?: Record<string, unknown>;
  /** Runs once the question it names is asked, before its answer. */
  before?: Partial<Record<Asked, () => void | Promise<void>>>;
};

/** The questions, answered in turn. Fails when a question isn't the one its answer is for, or an answer is left over. */
async function run({ argv, dir, answers, project: stand = project(), reach = [], takesKey = [], fetchImpl, deps = {}, before = {} }: RunOptions) {
  const left = [...answers];
  const screen: string[] = [];
  const asked: Asked[] = [];
  const wrong: string[] = [];
  const events: string[] = [];
  let stop = () => {};
  let released = 0;
  const terminal = {
    stopped: new Promise<void>((resolve) => (stop = resolve)),
    ask: async (question: string) => {
      screen.push(question);
      const which = (Object.keys(ASKED) as Asked[]).find((name) => question.trimStart().startsWith(ASKED[name]));
      asked.push(which!);
      const next = left.shift();
      if (!which || !next || next[0] !== which) {
        wrong.push(`asked ${which ?? question}, had ${next?.[0] ?? "no answer"}`);
        stop();
        return new Promise<string>(() => {});
      }
      await before[which]?.();
      if (next[1] === CTRL_C) {
        stop();
        return new Promise<string>(() => {});
      }
      return `${next[1]}\r`;
    },
    say: (text: string) => void screen.push(text),
    release: async () => void (released += 1),
  };
  const outside: string[] = [];
  const checks = [...reach];
  const code = await main(argv ?? (dir ? ["--from-dir", dir] : []), {
    log: (line: string) => outside.push(line),
    error: (line: string) => outside.push(line),
    hold: () => terminal,
    target: (address: string, ca: string | null, password: string) => ({
      ...stand.target(address, ca, password),
      reach: async () => {
        events.push("reach");
        checks.shift()?.();
      },
    }),
    takesKey: async () => {
      events.push("takesKey");
      return takesKey.shift() ?? "ok";
    },
    uploader: stand.uploader,
    stackConfig: () => OWN_CONFIG,
    fetchImpl:
      fetchImpl ??
      ((async () => {
        events.push("fetch");
        throw new Error("no fetch in this test");
      }) as typeof fetch),
    timeZone: "UTC",
    ...deps,
  });
  expect(wrong).toEqual([]);
  expect(left).toEqual([]);
  expect(released).toBe(1);
  expect(outside).toEqual([]);
  return { code, screen: screen.join("\n"), asked, events, project: stand };
}

function expectNothingLoaded(result: { code: number; screen: string; project: ReturnType<typeof project> }) {
  expect(result.code).toBe(1);
  expect(result.project.calls).not.toContain("load");
  expect(result.project.loaded()).toBeNull();
  expect(result.project.uploads).toEqual([]);
  expect(result.screen).not.toContain("Result: complete.");
}
/** Nothing of a value's own, past the start every value of its kind has. */
function expectNotShown(screen: string, value: string, from = 12) {
  for (let at = from; at + 8 <= value.length; at++) expect(screen.includes(value.slice(at, at + 8))).toBe(false);
}
const loadedOf = (stand: ReturnType<typeof project>) => stand.loaded()!.accounts.map((account) => [account.user, account.items.map((item) => item.id)]);

/** The same restore through the flags, into the same kind of stand-in. */
async function withFlags(dir: string, { mainKey = mainKeySettings(), extra = [] as string[], stand = project() } = {}) {
  const files = folder();
  writeFileSync(path.join(files, "age"), ageKeyText(identity, recipient));
  writeFileSync(path.join(files, "main"), mainKeyNote(mainKey));
  const said: string[] = [];
  const code = await restoreWithFlags(
    ["--age-key", path.join(files, "age"), "--main-key", path.join(files, "main"), "--db", `postgresql://postgres.${REF}@${HOST}:5432/postgres`, "--api", `https://${REF}.supabase.co`, "--from-dir", dir, ...extra],
    { env: { SUPABASE_SECRET_KEY: SECRET_KEY }, log: (line: string) => said.push(line), error: (line: string) => said.push(line), askPassword: async () => PASSWORD, target: stand.target, uploader: stand.uploader, stackConfig: () => OWN_CONFIG },
  );
  return { code, screen: said.join("\n"), project: stand };
}

describe("which way a command goes", () => {
  it.each([
    [[], { drill: false, fromDir: null }],
    [["--drill"], { drill: true, fromDir: null }],
    [["--from-dir", "x"], { drill: false, fromDir: "x" }],
    [["--drill", "--from-dir", "x"], { drill: true, fromDir: "x" }],
    [["--from-dir", "x", "--drill"], { drill: true, fromDir: "x" }],
    [["--help"], { help: true }],
    [["--list"], null],
    [["--list", "--from-dir", "x"], null],
    [["--from-dir"], null],
    [["--from-dir", "--drill"], null],
    [["--drill", "--drill"], null],
    [["--drill", "--check"], null],
    [["--db", "x"], null],
  ])("%j", (argv, expected) => {
    expect(questionsFor(argv)).toEqual(expected);
  });

  it("gives every other command to the form with flags as it is, and holds no terminal for it", async () => {
    const given: string[][] = [];
    const code = await main(["--list", "--from-dir", "x"], { withFlags: async (argv: string[]) => (given.push(argv), 2), hold: () => expect.unreachable() });

    expect(code).toBe(2);
    expect(given).toEqual([["--list", "--from-dir", "x"]]);
  });

  it("answers --help with both forms, and asks nothing off a terminal", async () => {
    const said: string[] = [];
    expect(await main(["--help"], { log: (line: string) => said.push(line), hold: () => expect.unreachable() })).toBe(0);
    expect(said).toEqual([HELP]);
    expect(HELP).toContain("--age-key <file>");

    const errors: string[] = [];
    const hold = () => {
      throw new NotATerminal();
    };
    expect(await main([], { error: (line: string) => errors.push(line), hold })).toBe(1);
    expect(errors).toEqual([NOT_A_TERMINAL]);
  });

  it("is what `pnpm backup:restore` starts", () => {
    expect(JSON.parse(readFileSync(path.join(process.cwd(), "package.json"), "utf8")).scripts["backup:restore"]).toBe("node scripts/restore-questions.mjs");
  });
});

describe("a restore that asks for each value", () => {
  it("asks for the new project, then the keys, then the backup, shows what it would load, and loads it after yes", async () => {
    const { dir } = await writeBackup();

    const result = await run({ dir, answers: [...TARGET, ...keys(), ["backup", "1"], ["yes", "yes"]] });

    expect(result.code).toBe(0);
    expect(loadedOf(result.project)).toEqual([
      [A, [A1, A2]],
      [B, [B1]],
    ]);
    expect(result.project.uploads).toEqual([{ target: `${A}/${A2}.png`, bytes: IMAGE }]);
    // Each time with the address without its placeholder, the certificate and the password given.
    for (const opened of result.project.opened) expect(opened).toEqual({ address: `postgresql://postgres.${REF}@${HOST}:5432/postgres`, ca: CERTIFICATE.trim(), password: PASSWORD });
    // Checked before the summary, and again after yes, straight before the load.
    expect(result.project.calls).toEqual(["end", "check", "fits", "end", "check", "fits", "load", "end"]);
    expect(result.screen).toContain(`Accepted: project ${REF}, at ${HOST}.`);
    expect(result.screen).toContain(
      [
        "Nothing is loaded yet. If you type yes:",
        `  Backup     ${STAMP0}, made 18 Dec 2026, 01:20 your time (the newest)`,
        "  Deletions  as in the same backup",
        `  Into       project ${REF}, at ${HOST}`,
        "  Accounts   2 of 2, 0 left out",
        "  Items      3 of 4, 1 left out as deleted",
        "  Images     1 of 1, 0 left out",
        "  Images are checked only after yes, so some may still be missing or damaged.",
      ].join("\n"),
    );
    expect(result.screen.indexOf("Main-key check passed.")).toBeLessThan(result.screen.indexOf("Nothing is loaded yet."));
    expect(result.screen).toContain("Loaded 2 of 2 accounts and 3 of 4 items (1 left out as deleted).");
    expect(result.screen).toContain("Result: complete.");
    expect(result.screen.endsWith(LAST_LINE)).toBe(true);
    for (const secret of [PASSWORD, SECRET_KEY, mainKeySettings().key!, mainKeySettings().check!]) expectNotShown(result.screen, secret);
    expectNotShown(result.screen, identity, "AGE-SECRET-KEY-1".length);
    for (const personal of ["example.com\n", "kim.a", A, B, A1, B1]) expect(result.screen).not.toContain(personal);
  });

  it("asks for the project's own address when the database's doesn't say it, and takes the certificate from a file dragged in", async () => {
    const { dir } = await writeBackup();
    const file = path.join(folder(), "a certificate.crt");
    writeFileSync(file, CERTIFICATE);
    const missing = path.join(folder(), "not-there.crt");
    const other = path.join(folder(), "other.txt");
    writeFileSync(other, "made up");
    const large = path.join(folder(), "large.crt");
    writeFileSync(large, `${CERTIFICATE}\n${"x".repeat(64 * 1024)}`);
    const wants = QUESTIONS.certificate.wants;

    const result = await run({
      dir,
      answers: [
        ["address", "postgresql://postgres@db.example.com:5432/postgres"],
        ["project", "https://project.example.com/"],
        ["certificate", missing],
        ["certificate", other],
        ["certificate", large],
        ["certificate", path.dirname(other)],
        ["certificate", file.replaceAll(" ", "\\ ")],
        ["password", PASSWORD],
        ["secretKey", SECRET_KEY],
        ...keys(),
        ["backup", "1"],
        ["yes", "yes"],
      ],
    });

    expect(result.code).toBe(0);
    expect(result.project.opened[0]).toEqual({ address: "postgresql://postgres@db.example.com:5432/postgres", ca: CERTIFICATE, password: PASSWORD });
    expect(result.screen).toContain(`That file couldn't be read. ${wants}`);
    expect(result.screen.split(`That file isn't a certificate. ${wants}`)).toHaveLength(4);
    expect(result.screen).toContain("Into       the project at db.example.com");
  });

  it("refuses a value at its own question, asks that one again, and sends nothing before a value has the right form", async () => {
    const { dir } = await writeBackup();
    const madeUpMain = mainKeyNote();
    // Every other value of a restore, a command and an empty line, at each question in turn.
    const wrongs = (question: Asked, fits: string[]): Answer[] =>
      Object.entries({ ADDRESS, CERTIFICATE, SECRET_KEY, AGE: identity, MAIN: madeUpMain, KEY_ID, RESTORE_KEY, COMMAND: "read -rs L", EMPTY: "" })
        .filter(([name]) => !fits.includes(name))
        .map(([, value]) => [question, value]);
    const steps: [Asked, string[], string][] = [
      ["address", ["ADDRESS"], ADDRESS],
      ["certificate", ["CERTIFICATE"], CERTIFICATE],
      // A key's id isn't secret, and a password may look like one.
      ["password", ["KEY_ID"], PASSWORD],
      ["secretKey", ["SECRET_KEY"], SECRET_KEY],
      ["ageKey", ["AGE"], identity],
      ["mainKey", ["MAIN"], madeUpMain],
    ];
    const sent: Partial<Record<Asked, number>> = {};
    const events: string[] = [];
    const before = Object.fromEntries(steps.map(([question]) => [question, () => void (sent[question] = events.length)]));

    const result = await run({
      dir,
      before,
      deps: {
        takesKey: async () => (events.push("takesKey"), "ok"),
      },
      answers: [...steps.flatMap(([question, fits, right]) => [...wrongs(question, fits), [question, right] as Answer]), ["backup", "1"], ["yes", "yes"]],
    });

    expect(result.code).toBe(0);
    // Nothing went to the project while its secret key was being refused, nor to its database but once.
    expect(sent.secretKey).toBe(0);
    expect(events).toEqual(["takesKey"]);
    expect(result.events).toEqual(["reach"]);
    for (const [question] of steps) expect(result.screen).toContain(`${KINDS.command} ${QUESTIONS[question as keyof typeof QUESTIONS].wants}`);
    for (const [question] of steps) expect(result.screen).toContain(`${KINDS.empty} ${QUESTIONS[question as keyof typeof QUESTIONS].wants}`);
    for (const secret of [PASSWORD, SECRET_KEY, RESTORE_KEY, mainKeySettings().key!]) expectNotShown(result.screen, secret);
    expectNotShown(result.screen, identity, "AGE-SECRET-KEY-1".length);
  });

  it.each(["", "y", "Yes", "YES", `"yes"`, "yes yes", "no", CTRL_C])("loads nothing after %j at the last question", async (typed) => {
    const { dir } = await writeBackup();

    const result = await run({ dir, answers: [...TARGET, ...keys(), ["backup", "1"], ["yes", typed]] });

    expectNothingLoaded(result);
    expect(result.screen).toContain("Stopped. Nothing was loaded.");
    expect(result.project.calls).toEqual(["end", "check", "fits", "end"]);
  });

  it("checks the project again after yes, and loads nothing into one that isn't empty any more", async () => {
    const { dir } = await writeBackup();
    const stand = project();
    const check = stand.target().check;
    let checks = 0;
    const filled = {
      ...stand,
      target: (address = "", ca: string | null = null, password = "") => ({
        ...stand.target(address, ca, password),
        check: async () => {
          checks += 1;
          if (checks === 2) throw new Refused("target_not_empty", "The target project is not empty: it has accounts or items. Restore only into a new project.");
          return check();
        },
      }),
    };

    const result = await run({ dir, project: filled as never, answers: [...TARGET, ...keys(), ["backup", "1"], ["yes", "yes"]] });

    expectNothingLoaded(result);
    expect(checks).toBe(2);
    expect(result.screen).toContain("The target project is not empty");
  });

  it("stops at Ctrl-C at any question, and says so", async () => {
    const { dir } = await writeBackup();
    const all: Answer[] = [...TARGET, ...keys(), ["backup", "1"], ["yes", "yes"]];
    for (let at = 0; at < all.length; at++) {
      const result = await run({ dir, answers: [...all.slice(0, at), [all[at][0], CTRL_C]] });
      expectNothingLoaded(result);
      expect(result.screen).toContain("\nStopped. Nothing was loaded.");
    }
  });

  it("at Ctrl-C during the load, says to check the project; at one just before it, loads nothing", async () => {
    const { dir } = await writeBackup();
    const answers: Answer[] = [...TARGET, ...keys(), ["backup", "1"], ["yes", "yes"]];
    const never = new Promise<never>(() => {});
    /** Ctrl-C when the named step of the second look at the project is reached. */
    const stoppedAt = async (step: "fits" | "load") => {
      let stop = () => {};
      const stopped = new Promise<void>((resolve) => (stop = resolve));
      const stand = project({
        load: async () => {
          stop();
          return never;
        },
      });
      let fits = 0;
      const target = (address = "", ca: string | null = null, password = "") => {
        const opened = stand.target(address, ca, password);
        return {
          ...opened,
          reach: async () => {},
          fits: async () => {
            await opened.fits();
            fits += 1;
            if (step === "fits" && fits === 2) {
              stop();
              // As the event loop would: Ctrl-C is heard before the next step.
              await new Promise((resolve) => setImmediate(resolve));
            }
          },
        };
      };
      const left = [...answers];
      const screen: string[] = [];
      const code = await main(["--from-dir", dir], {
        hold: () => ({ stopped, ask: async () => `${left.shift()![1]}\r`, say: (text: string) => void screen.push(text), release: async () => {} }),
        target,
        takesKey: async () => "ok",
        uploader: stand.uploader,
        stackConfig: () => OWN_CONFIG,
      });
      await new Promise((resolve) => setImmediate(resolve));
      return { code, screen: screen.join("\n"), stand };
    };

    const loading = await stoppedAt("load");
    expect(loading.code).toBe(1);
    expect(loading.screen).toContain("Stopped while loading.");
    expect(loading.screen).toContain("check the target before trying again.");
    expect(loading.screen).not.toContain("Nothing was loaded.");

    const before = await stoppedAt("fits");
    expect(before.code).toBe(1);
    expect(before.screen).toContain("Stopped. Nothing was loaded.");
    expect(before.stand.calls).not.toContain("load");
  });

  it("never prints an error of a service's own, before the load or during it", async () => {
    const { dir } = await writeBackup();
    const row = "duplicate key (email)=(kim.a@example.com)";
    const answers: Answer[] = [...TARGET, ...keys(), ["backup", "1"], ["yes", "yes"]];

    const failing = project({
      load: async () => {
        throw new Error(row);
      },
    });
    const loading = await run({ dir, project: failing, answers });
    expect(loading.code).toBe(1);
    expect(loading.screen).toContain(UNEXPECTED_LOADING);
    expect(loading.screen).not.toContain("kim.a");

    const stand = project();
    const broken = { ...stand, target: () => ({ ...stand.target(), check: async () => Promise.reject(new Error(row)) }) };
    const early = await run({ dir, project: broken as never, answers: answers.slice(0, -1) });
    expect(early.code).toBe(1);
    expect(early.screen).toContain(UNEXPECTED);
    expect(early.screen).not.toContain("kim.a");
  });

  it("reports incomplete with its exit code, and says so before yes", async () => {
    const fixture = await writeBackup();
    rmSync(path.join(fixture.dir, "blobs", fixture.ids[`item:${A1}`]));

    const result = await run({ dir: fixture.dir, answers: [...TARGET, ...keys(), ["backup", "1"], ["yes", "yes"]] });

    expect(result.code).toBe(2);
    expect(result.screen).toContain("  Items      2 of 4, 1 left out as deleted, 1 missing or damaged\n");
    expect(result.screen).toContain('so the result would be "incomplete".');
    expect(result.screen).toContain("Result: incomplete.");
  });

  it("refuses a folder that is no backup before any question, and one with no backup in it", async () => {
    const result = await run({ dir: folder(), answers: [] });
    expectNothingLoaded(result);
    expect(result.screen).toContain("--from-dir is not a backup folder.");
    expect(result.screen).not.toContain(LAST_LINE);

    const empty = folder();
    new FakeStore({ dir: empty });
    writeFileSync(path.join(empty, "index.json"), JSON.stringify({ format: "tuckaway-fake-b2", version: 1, versions: [] }));
    const none = await run({ dir: empty, answers: [...TARGET, ...keys()] });
    expectNothingLoaded(none);
    expect(none.screen).toContain("There is no backup in that bucket. Nothing was loaded.");
  });
});

describe("the new project's database", () => {
  const fault = (code: string, message = "made up") => () => {
    throw Object.assign(new Error(message), { code });
  };

  it("asks again for just the value the database's answer is about", async () => {
    const { dir } = await writeBackup();

    const result = await run({
      dir,
      reach: [fault("28P01"), fault("SELF_SIGNED_CERT_IN_CHAIN"), fault("ENOTFOUND")],
      answers: [
        ["address", ADDRESS],
        ["certificate", CERTIFICATE],
        ["password", "made-up-wrong-password"],
        ["password", PASSWORD],
        ["certificate", CERTIFICATE],
        ["address", ADDRESS],
        ["password", PASSWORD],
        ["secretKey", SECRET_KEY],
        ...keys(),
        ["backup", "1"],
        ["yes", "yes"],
      ],
    });

    expect(result.code).toBe(0);
    expect(result.screen).toContain(`The database refused that password. ${QUESTIONS.password.wants}`);
    expect(result.screen).toContain(`That certificate isn't the one this database has. ${QUESTIONS.certificate.wants}`);
    expect(result.screen).toContain(`No database answered at that address, or this computer is offline. ${QUESTIONS.address.wants}`);
    expect(result.screen).not.toContain("made up");
  });

  it("stops after three wrong passwords, and when the pooler already refuses every login", async () => {
    const three = await run({ answers: [...TARGET.slice(0, 2), ["password", "one"], ["password", "two"], ["password", "three"]], reach: [fault("28P01"), fault("28P01"), fault("28P01")] });
    expectNothingLoaded(three);
    expect(three.screen).toContain("refused three passwords");

    const blocked = await run({ answers: TARGET.slice(0, 3), reach: [fault("XX000", "Circuit breaker open: too many authentication errors")] });
    expectNothingLoaded(blocked);
    expect(blocked.screen).toContain("Wait two minutes, then start again.");
  });

  it.each([
    ["28P01", "", "password"],
    ["XX000", "Circuit breaker open: Too many authentication errors", "blocked"],
    ["CERT_HAS_EXPIRED", "", "certificate"],
    ["ERR_TLS_CERT_ALTNAME_INVALID", "", "certificate"],
    ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "", "certificate"],
    ["XX000", "Tenant or user not found", "address"],
    ["ECONNREFUSED", "", "address"],
    ["CONNECT_TIMEOUT", "", "address"],
    [undefined, undefined, "address"],
  ])("reads %s %s as the %s", (code, message, expected) => {
    expect(databaseFault({ code, message })).toBe(expected);
  });

  it("tries the secret key before anything else, since a wrong one would load every row and no image", async () => {
    const { dir } = await writeBackup();
    const result = await run({ dir, takesKey: ["refused", "unreachable", "ok"], answers: [...TARGET, ["secretKey", SECRET_KEY], ["secretKey", SECRET_KEY], ...keys(), ["backup", "1"], ["yes", "yes"]] });
    expect(result.code).toBe(0);
    expect(result.screen).toContain(`The new project refused that key. ${QUESTIONS.secretKey.wants}`);
    expect(result.screen).toContain(`The new project didn't answer, so the key isn't checked yet. ${QUESTIONS.secretKey.wants}`);

    const missing = await run({ takesKey: ["missing"], answers: TARGET });
    expectNothingLoaded(missing);
    expect(missing.screen).toContain("push the migrations into it first");
  });
});

describe("the keys", () => {
  it("asks for the check value when the main key came without it, and refuses a pair that doesn't fit", async () => {
    const { dir } = await writeBackup();
    const { key, check } = mainKeySettings() as { key: string; check: string };
    const otherCheck = (makeContentKey(key.split(".")[0]) as { check: string }).check;

    const result = await run({ dir, answers: [...TARGET, keys()[0], ["mainKey", key], ["mainKeyCheck", otherCheck], ["mainKey", key], ["mainKeyCheck", check], ["backup", "1"], ["yes", "yes"]] });

    expect(result.code).toBe(0);
    expect(result.screen).toContain(`That key and its check value don't fit together: one has a typing mistake, or they belong to two different main keys. ${QUESTIONS.mainKey.wants}`);
  });

  it("asks for the passphrase of an age key file that has one, and again after a wrong one", async () => {
    const { dir } = await writeBackup();
    const encrypter = new Encrypter();
    encrypter.setPassphrase("made up phrase");
    encrypter.setScryptWorkFactor(10);
    const sealed = armor.encode(await encrypter.encrypt(ageKeyText(identity, recipient)));

    const result = await run({ dir, answers: [...TARGET, ["ageKey", sealed], ["passphrase", "wrong"], ["passphrase", "made up phrase"], keys()[1], ["backup", "1"], ["yes", "yes"]] });

    expect(result.code).toBe(0);
    expect(result.screen).toContain("That passphrase doesn't open the file.");
    expect(result.screen).not.toContain("made up phrase");
  });

  it("refuses an age key with a typing mistake, by its checksum", async () => {
    const { dir } = await writeBackup();
    const at = identity.length - 10;
    const mistyped = `${identity.slice(0, at)}${identity[at] === "Q" ? "P" : "Q"}${identity.slice(at + 1)}`;

    const result = await run({ dir, answers: [...TARGET, ["ageKey", mistyped], ["ageKey", identity.slice(0, 40)], ...keys(), ["backup", "1"], ["yes", "yes"]] });

    expect(result.code).toBe(0);
    expect(result.screen.split("isn't whole or has a typing mistake.")).toHaveLength(3);
  });

  it("asks for the other main key a backup was proven with, by its id, and goes on with it", async () => {
    const newKey = makeContentKey("k2") as MainKeySettings;
    const { dir } = await writeBackup({ proveWith: newKey });

    const result = await run({ dir, answers: [...TARGET, ...keys(), ["backup", "1"], ["otherMainKey", mainKeyNote()], ["otherMainKey", mainKeyNote(newKey)], ["yes", "yes"]] });

    expect(result.code).toBe(0);
    expect(result.screen).toContain("Main key k2, or no");
    expect(result.screen).toContain("That is another main key.");
    expect(result.screen).toContain("may have leaked, don't give it");
  });

  it("asks for the main key an account's key names, when only the other was given", async () => {
    const newKey = makeContentKey("k2") as MainKeySettings;
    const oldKey = makeContentKey("k1") as MainKeySettings;
    const { dir } = await writeBackup({ proveWith: newKey, wrapWith: { [A]: oldKey, [B]: newKey } });

    const result = await run({ dir, answers: [...TARGET, ...keys(newKey), ["backup", "1"], ["otherMainKey", mainKeyNote(oldKey)], ["yes", "yes"]] });

    expect(result.code).toBe(0);
    expect(result.screen).toContain("main_key_check_failed");
    expect(result.screen).toContain("Main key k1, or no");
  });

  it("goes back to the list after no, so that a backup from after the change can be chosen", async () => {
    const oldKey = makeContentKey("k1") as MainKeySettings;
    const newKey = makeContentKey("k2") as MainKeySettings;
    const fixture = await writeBackup({ proveWith: oldKey, wrapWith: { [A]: newKey, [B]: newKey } });
    fixture.at(T0 + HOUR);
    await putSnapshot(fixture.store, T0 + HOUR, { ...fixture.snapshot, createdAt: new Date(T0 + HOUR).toISOString() }, newKey);

    const result = await run({ dir: fixture.dir, answers: [...TARGET, ...keys(newKey), ["backup", "2"], ["deletions", "1"], ["otherMainKey", "no"], ["backup", "1"], ["yes", "yes"]] });

    expect(result.code).toBe(0);
    expect(result.screen).toContain("Snapshot 20261218T022000Z, made");
  });

  it("asks for another age key when the one given doesn't open a backup", async () => {
    const other = await generateX25519Identity();
    const { dir } = await writeBackup();

    const result = await run({ dir, answers: [...TARGET, ["ageKey", other], keys()[1], ["backup", "1"], ["otherAgeKey", "no"], ["backup", "1"], ["otherAgeKey", identity], ["yes", "yes"]] });

    expect(result.code).toBe(0);
    expect(result.screen).toContain("not_decryptable");
    expect(await identityToRecipient(other)).not.toBe(recipient);
  });
});

describe("an older backup", () => {
  /** A backup with both accounts, and a later one that names only A with its picture. */
  async function two() {
    const fixture = await writeBackup();
    const later = await putLater(fixture, T0 + 6 * HOUR, { [A]: [A2] });
    return { ...fixture, later };
  }

  it("keeps out what was deleted later (cross-account: an account the newest doesn't name stays out whole), chosen by number", async () => {
    const { dir, later } = await two();

    const result = await run({ dir, answers: [...TARGET, ...keys(), ["backup", "2"], ["deletions", "1"], ["yes", "yes"]] });

    expect(result.code).toBe(0);
    expect(loadedOf(result.project)).toEqual([[A, [A2]]]);
    expect(result.project.loaded()!.accounts[0].gone).toEqual([A1]);
    expect(result.screen).toContain(`  Deletions  as in ${later.stamp}, made 18 Dec 2026, 07:20 your time (the newest)`);
    expect(result.screen).toContain("  Accounts   1 of 2, 1 left out as deleted");
    expect(result.screen).toContain("  Items      1 of 4, 3 left out as deleted");
  });

  it("brings everything back only when asked to, and says so before yes", async () => {
    const { dir } = await two();

    const result = await run({ dir, answers: [...TARGET, ...keys(), ["backup", "2"], ["deletions", "2"], ["yes", "yes"]] });

    expect(result.code).toBe(0);
    expect(loadedOf(result.project)).toEqual([
      [A, [A1, A2]],
      [B, [B1]],
    ]);
    expect(result.screen).toContain("Everything deleted after this backup comes back.");
  });

  it("takes deletions from one between them, chosen by number, and offers that only when there is one", async () => {
    const fixture = await writeBackup();
    const between = await putLater(fixture, T0 + 6 * HOUR, { [A]: [A1, A2] });
    await putLater(fixture, T0 + 12 * HOUR, { [A]: [A2] });

    const result = await run({ dir: fixture.dir, answers: [...TARGET, ...keys(), ["backup", "3"], ["deletions", "3"], ["laterBackup", "2"], ["laterBackup", "1"], ["yes", "yes"]] });

    expect(result.code).toBe(0);
    // B was gone by then; A's first item was deleted after it, so it comes back.
    expect(loadedOf(result.project)).toEqual([[A, [A1, A2]]]);
    expect(result.screen).toContain(`Deletions taken from snapshot ${between.stamp}.`);

    const { dir } = await two();
    const none = await run({ dir, answers: [...TARGET, ...keys(), ["backup", "2"], ["deletions", "3"], ["deletions", "1"], ["yes", "no"]] });
    expectNothingLoaded(none);
    expect(none.screen).toContain("This question wants a number from the list, from 1 to 2.");
  });

  it("shows the newest twelve of a long list, and every one after all", async () => {
    const fixture = await writeBackup();
    for (let at = 1; at <= 13; at++) await putLater(fixture, T0 + at * HOUR, { [A]: [A1, A2], [B]: [B1] });

    const result = await run({ dir: fixture.dir, answers: [...TARGET, ...keys(), ["backup", "14"], ["backup", "all"], ["backup", "14"], ["deletions", "1"], ["yes", "yes"]] });

    expect(result.code).toBe(0);
    expect(result.screen).toContain("  2 older ones aren't shown. Type all to see every one.");
    expect(result.screen).toContain("from 1 to 12.");
    expect(result.screen).toContain(`Snapshot ${STAMP0}, made`);
  });
});

// Every refusal of the form with flags is a refusal here too: the same
// backup, through both. Neither loads or uploads anything.
describe("refuses what the form with flags refuses", () => {
  const BACK: Answer[] = [["backup", CTRL_C]];
  const other = () => makeContentKey(mainKeySettings().key!.split(".")[0]) as MainKeySettings;

  type Case = { backup: () => Promise<string>; code: string; mainKey?: () => MainKeySettings; stand?: () => ReturnType<typeof project>; after?: Answer[] };
  const planted = (text: (name: string, snapshot: unknown) => Buffer) => async () => {
    const fixture = await writeBackup();
    fixture.at(T0 + HOUR);
    const name = "runs/20261218T022000Z.age";
    await plant(fixture.store, name, text(name, { ...fixture.snapshot, createdAt: new Date(T0 + HOUR).toISOString() }));
    return fixture.dir;
  };
  const written = (options: BackupOptions) => async () => (await writeBackup(options)).dir;
  const refusing = (code: string, message: string) => () => {
    const stand = project();
    return { ...stand, target: () => ({ ...stand.target(), check: async () => Promise.reject(new Refused(code, message)) }) } as never as ReturnType<typeof project>;
  };

  const CASES: Record<string, Case> = {
    "a wrong main key": { backup: written({}), mainKey: other, code: "proof_fails", after: BACK },
    "a planted newest backup": { backup: planted((name, snapshot) => plantedText(name, snapshot)), code: "proof_fails", after: BACK },
    "a backup from before the proof": { backup: planted((_, snapshot) => Buffer.from(JSON.stringify(snapshot))), code: "older_format", after: BACK },
    "a backup that is no backup": { backup: planted(() => Buffer.from("made up")), code: "malformed", after: BACK },
    "a project that isn't empty": { backup: written({}), stand: () => project({ notEmpty: true }), code: "The target project is not empty" },
    "a project at another migration": { backup: written({}), stand: refusing("migration_mismatch", "The target is at migration none, the snapshot at 20261218150000."), code: "The target is at migration none", after: BACK },
    "a row of another account's (cross-account)": {
      backup: written({ change: (kind, user, item, text) => (kind === "item" && item === A1 ? text.replaceAll(A, B) : text) }),
      code: 'snapshot_rejected: public.items, rule "every row is the account\'s own"',
      after: BACK,
    },
    "a sign-in row the database would refuse": { backup: written({ auth: { [B]: { users: [userRow(B, { role: "service_role" })] } } }), code: 'snapshot_rejected: auth.users, rule "role is authenticated"', after: BACK },
    "an account whose key another main key wrapped": { backup: written({ wrapWith: { [B]: other() } }), code: "main_key_check_failed", after: BACK },
  };

  it.each(Object.keys(CASES))("%s", async (name) => {
    const { backup, code, mainKey = mainKeySettings, stand = () => project(), after = [] } = CASES[name];
    const dir = await backup();
    const key = mainKey();

    const flags = await withFlags(dir, { mainKey: key, stand: stand() });
    expectNothingLoaded(flags);
    expect(flags.screen).toContain(code);

    const questions = await run({ dir, project: stand(), answers: [...TARGET, ...keys(key), ["backup", "1"], ...after] });
    expectNothingLoaded(questions);
    expect(questions.screen).toContain(code);
    expect(questions.screen).not.toMatch(/--(?:at|deletions-from|list)\b/);
  });

  it("a newest backup nobody can prove, when an older one takes its deletions from it", async () => {
    const dir = await planted((name, snapshot) => plantedText(name, snapshot))();

    const flags = await withFlags(dir, { extra: ["--at", STAMP0] });
    expectNothingLoaded(flags);
    expect(flags.screen).toContain("newer_snapshots_failed");

    // Then the way out the refusal names, which loads it.
    const questions = await run({ dir, answers: [...TARGET, ...keys(), ["backup", "2"], ["deletions", "1"], ["backup", "2"], ["deletions", "2"], ["yes", "yes"]] });
    expect(questions.screen).toContain("Newer backups say what was deleted later, and no version of these passed its checks.");
    expect(questions.screen).toContain("choose it again and answer 2");
    expect(questions.code).toBe(0);
    expect(questions.project.calls.filter((call) => call === "load")).toHaveLength(1);
  });

  it("the shared local stack's ports, on this computer or any other host", async () => {
    for (const host of ["127.0.0.1:54322", "localhost:54322", "db.example.com:54322"]) {
      const result = await run({ answers: [["address", `postgresql://postgres@${host}/postgres`], ["address", CTRL_C]] });
      expectNothingLoaded(result);
      expect(result.project.opened).toEqual([]);
    }
    const api = await run({ answers: [["address", "postgresql://postgres@db.example.com:5432/postgres"], ["project", "https://db.example.com:54321"]] });
    expectNothingLoaded(api);
    expect(api.screen).toContain("local_target_refused: --api is at port 54321, a port of the shared local stack");
    expect(api.project.opened).toEqual([]);
  });
});

describe("Backblaze (fetch made up: nothing leaves this process)", () => {
  const BUCKET = "tuckaway-backups-test01";
  type Authorized = { buckets?: { id: string; name: string }[] | null; capabilities?: string[] };

  /** Backblaze's native API over a made-up backup's folder. */
  function backblaze(store: FakeStore, answers: (Authorized | number | Error)[]) {
    const sent: { url: URL; authorization: string }[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      sent.push({ url, authorization: new Headers(init?.headers).get("authorization") ?? "" });
      if (url.pathname.endsWith("b2_authorize_account")) {
        const answer = answers.length > 1 ? answers.shift()! : answers[0];
        if (answer instanceof Error) throw answer;
        if (typeof answer === "number") return new Response("the key id is made up", { status: answer });
        const { buckets = [{ id: "b1", name: BUCKET }], capabilities = ["listBuckets", "listFiles", "readFiles"] } = answer;
        return Response.json({ authorizationToken: "4_made_up", apiInfo: { storageApi: { apiUrl: "https://api005.backblazeb2.com", downloadUrl: "https://f005.backblazeb2.com", allowed: { buckets, capabilities, namePrefix: null } } } });
      }
      if (url.pathname.endsWith("b2_list_file_versions")) {
        const files = (await store.listVersions(url.searchParams.get("prefix")!)).versions.map((version) => ({ fileName: version.name, fileId: version.versionId, action: version.action, contentLength: version.size, uploadTimestamp: version.uploadedAt }));
        return Response.json({ files, nextFileName: null, nextFileId: null });
      }
      return new Response(readFileSync(path.join(dirs.get(store)!, "blobs", url.searchParams.get("fileId")!)));
    }) as typeof fetch;
    return { sent, fetchImpl };
  }
  const dirs = new Map<FakeStore, string>();
  const backup = async () => {
    const fixture = await writeBackup();
    dirs.set(fixture.store, fixture.dir);
    return fixture.store;
  };
  const RESTORE: Answer[] = [
    ["restoreKeyId", KEY_ID],
    ["restoreKey", RESTORE_KEY],
  ];
  const END: Answer[] = [
    ["backup", "1"],
    ["yes", "yes"],
  ];

  it("asks for the restore key's id and the restore key, and finds the bucket by itself", async () => {
    const { sent, fetchImpl } = backblaze(await backup(), [{}]);

    const result = await run({ fetchImpl, answers: [...TARGET, ...keys(), ...RESTORE, ...END] });

    expect(result.code).toBe(0);
    expect(result.asked).not.toContain("bucket");
    expect(sent[0].authorization).toBe(`Basic ${Buffer.from(`${KEY_ID}:${RESTORE_KEY}`).toString("base64")}`);
    for (const { url } of sent) expect(url.hostname).toMatch(/\.backblazeb2\.com$/);
    expect(result.screen).not.toContain(BUCKET);
    expectNotShown(result.screen, RESTORE_KEY);
    expectNotShown(result.screen, KEY_ID, 0);
  });

  it("never sends it another key: each is refused before anything leaves", async () => {
    const { sent, fetchImpl } = backblaze(await backup(), [{}]);
    const wrong = [identity, mainKeyNote(), SECRET_KEY, PASSWORD, "pnpm backup:restore", "", RESTORE_KEY.slice(0, 20)];
    let before = -1;

    const result = await run({
      fetchImpl,
      before: { backup: () => void (before = sent.length) },
      answers: [...TARGET, ...keys(), ...wrong.map((value): Answer => ["restoreKeyId", value]), RESTORE[0], ...wrong.map((value): Answer => ["restoreKey", value]), ["restoreKey", KEY_ID], RESTORE[1], ...END],
    });

    expect(result.code).toBe(0);
    // Signed in once to try the key, and once to read with it: with the right pair each time.
    expect(before).toBeGreaterThan(0);
    for (const { authorization } of sent) expect([`Basic ${Buffer.from(`${KEY_ID}:${RESTORE_KEY}`).toString("base64")}`, "4_made_up"]).toContain(authorization);
    expect(result.screen).toContain(`${KINDS.ageKey} ${QUESTIONS.restoreKey.wants}`);
  });

  it.each([
    ["a key it refuses", 401, "Backblaze refused that id with that key."],
    ["the writer key", { capabilities: ["listFiles", "writeFiles"] }, "That is the writer key, which can't read the backups."],
    ["a key that can't list", { capabilities: ["readFiles"] }, "That key isn't limited to the bucket of the backups, or can't read it. Give the restore key's id and the restore key, named tuckaway-backup-restore."],
    ["a key for every bucket", { buckets: null }, "That key isn't limited to the bucket of the backups, or can't read it. Give the restore key's id and the restore key, named tuckaway-backup-restore."],
    ["no answer", new Error("getaddrinfo api.backblazeb2.com"), "Backblaze couldn't be reached."],
  ])("asks for both again after %s", async (_, answer, why) => {
    const { fetchImpl } = backblaze(await backup(), [answer as Authorized | number | Error, {}]);

    const result = await run({ fetchImpl, answers: [...TARGET, ...keys(), ...RESTORE, ...RESTORE, ...END] });

    expect(result.code).toBe(0);
    expect(result.screen).toContain(why);
    expect(result.screen).not.toMatch(/the key id is made up|getaddrinfo/);
  });

  it("asks for the bucket's name only when the key opens several, and names none of them", async () => {
    const buckets = [
      { id: "b1", name: "made-up-other-bucket" },
      { id: "b2", name: BUCKET },
    ];
    const { fetchImpl } = backblaze(await backup(), [{ buckets }]);

    const result = await run({ fetchImpl, answers: [...TARGET, ...keys(), ...RESTORE, ["bucket", "made-up-wrong-bucket"], ["bucket", BUCKET], ...END] });

    expect(result.code).toBe(0);
    expect(result.screen).toContain("That key doesn't open a bucket with that name.");
    for (const { name } of buckets) expect(result.screen).not.toContain(name);
  });
});

describe("the drill (--drill)", () => {
  const STACK = { id: "restore-test", db: "postgresql://postgres:postgres@127.0.0.1:56722/postgres", api: "http://127.0.0.1:56721", secretKey: "made-up-stack-key" };
  const drillStack = () => STACK;
  const drill = (dir: string, answers: Answer[], more: Partial<RunOptions> = {}) => run({ argv: ["--drill", "--from-dir", dir], answers, ...more, deps: { drillStack, ...more.deps } });

  it("asks for no address, checks an older backup first, then loads the newest after yes, with the keys asked for once", async () => {
    const fixture = await writeBackup();
    await putSnapshotOf(fixture, T0 + 6 * HOUR);

    const result = await drill(fixture.dir, [...keys(), ["drillBackup", "1"], ["yes", "yes"]]);

    expect(result.code).toBe(0);
    expect(result.events).toEqual([]);
    for (const opened of result.project.opened) expect(opened).toEqual({ address: STACK.db, ca: null, password: "postgres" });
    // The older one is checked and not loaded.
    expect(result.project.calls).toEqual(["check", "fits", "end", "check", "fits", "end", "check", "fits", "load", "end"]);
    expect(result.screen).toContain("Check only: nothing was loaded");
    expect(result.screen).toContain("What was deleted after that backup would stay out.");
    expect(result.screen).toContain("  Into       the drill's own stack on this computer, restore-test");
    expect(result.screen).toContain("20261218T072000Z, made 18 Dec 2026, 07:20 your time (the newest)");
    expect(result.screen).not.toContain(STACK.secretKey);
  });

  it("doesn't go on from an older backup that shows nothing kept out", async () => {
    const fixture = await writeBackup();
    await putLater(fixture, T0 + HOUR, { [A]: [A1, A2], [B]: [B1] });
    await putSnapshotOf(fixture, T0 + 6 * HOUR);
    // The middle one names what the newest names; the oldest has an account more.
    await expect(drill(fixture.dir, [...keys(), ["drillBackup", "2"], ["yes", "no"]])).resolves.toMatchObject({ code: 1 });

    const same = await writeBackup();
    await putLater(same, T0 + HOUR, { [A]: [A1, A2], [B]: [B1] });
    const result = await drill(same.dir, [...keys(), ["drillBackup", "1"], ["drillBackup", CTRL_C]]);
    expectNothingLoaded(result);
    expect(result.screen).toContain("Choose one from before you deleted the note.");
  });

  it("says when there is no older backup, and goes on to the only one", async () => {
    const { dir } = await writeBackup();

    const result = await drill(dir, [...keys(), ["yes", "yes"]]);

    expect(result.code).toBe(0);
    expect(result.screen).toContain("There is only one backup, so there is no older one to check first.");
  });

  it("refuses, before any question, what the drill's own checks refuse, and a stack that isn't this checkout's", async () => {
    const { dir } = await writeBackup();
    const refused = await drill(dir, [], { deps: { drillStack: () => ({ refusal: "This shell sets DOCKER_HOST. Nothing was loaded." }) } });
    expectNothingLoaded(refused);
    expect(refused.asked).toEqual([]);
    expect(refused.screen).toContain("This shell sets DOCKER_HOST.");

    const shared = await drill(dir, [], { deps: { drillStack: () => ({ ...STACK, db: "postgresql://postgres:postgres@127.0.0.1:54322/postgres" }) } });
    expectNothingLoaded(shared);
    expect(shared.asked).toEqual([]);
    expect(shared.screen).toContain("local_target_refused");
  });

  /** A later snapshot of the fixture's own objects, without account B, as a run after B's deletion writes it. */
  async function putSnapshotOf(fixture: Awaited<ReturnType<typeof writeBackup>>, at: number) {
    fixture.at(at);
    const accounts = fixture.snapshot.accounts.filter((account) => account.user === A);
    await putSnapshot(fixture.store, at, buildSnapshot({ at: new Date(at), migration: "20261218150000", commit: null, accounts }));
  }
});

describe("what it can do", () => {
  it("can save nothing: it imports no way to write a file or start a program", () => {
    const source = readFileSync(path.join(process.cwd(), "scripts", "restore-questions.mjs"), "utf8");
    const imports = [...source.matchAll(/^import\s+([\s\S]+?)\s+from\s+"([^"]+)";$/gm)].map((match) => [match[2], match[1].replace(/\s+/g, " ")]);

    expect(imports.map(([from]) => from)).toEqual(["node:fs", "node:url", "./backup-restore.mjs", "./backup-drill.mjs", "./held-terminal.mjs", "./restore-values.mjs"]);
    expect(imports[0][1]).toBe("{ readFileSync, statSync }");
    // The drill's checks start Docker and the CLI, before the first question; nothing here starts anything.
    expect(imports[3][1]).toBe("{ drillTarget, localTargetProblem, readStackConfig }");
    expect(source).not.toMatch(/writeFile|appendFile|createWriteStream|writeSync|fs\/promises|child_process|process\.env|\bimport\(|\brequire\(/);
  });
});

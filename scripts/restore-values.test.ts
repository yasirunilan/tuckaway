import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { rootCertificates } from "node:tls";

import { generateHybridIdentity, generateX25519Identity, identityToRecipient } from "age-encryption";
import { beforeAll, describe, expect, it } from "vitest";

import { makeContentKey, paperBlocks } from "./content-key.mjs";
import {
  backupQuestion,
  clean,
  deletionsQuestion,
  explainRefusal,
  FIRST_SCREEN,
  FIRST_SCREEN_DRILL,
  HOW_IT_WORKS,
  isNo,
  isYes,
  KINDS,
  kindOf,
  LAST_LINE,
  localTime,
  neededKey,
  QUESTIONS,
  readAddress,
  readAgeKey,
  readBucket,
  readCertificate,
  readChoice,
  readMainKey,
  readMainKeyCheck,
  readPassphrase,
  readPassword,
  readProject,
  readRestoreKey,
  readRestoreKeyId,
  readSecretKey,
  summary,
  tally,
} from "./restore-values.mjs";

// What each question of a restore takes, and what it says to anything else
// (USE-410). Every key is made here, at random and in its real form, so none
// is written into the repository.

const letters = (count: number, from = "abcdefghijklmnopqrstuvwxyz") => Array.from(randomBytes(count), (byte) => from[byte % from.length]).join("");
const ALNUM = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789";
const jwt = (role: string) => [{ alg: "HS256", typ: "JWT" }, { iss: "supabase", role }].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".") + `.${letters(43, ALNUM)}`;

const REF = letters(20);
const NAME = ["CONTENT", "KEY"].join("_");
const main = makeContentKey("k1") as { key: string; check: string };
const other = makeContentKey("k2") as { key: string; check: string };
const isLocal = (host: string) => ["127.0.0.1", "localhost", "[::1]"].includes(host);

let ageKey: string;
let hybridKey: string;
let agePublic: string;
/** One of every kind, in its real form. */
let given: Record<string, string>;

beforeAll(async () => {
  ageKey = await generateX25519Identity();
  hybridKey = await generateHybridIdentity();
  agePublic = await identityToRecipient(ageKey);
  given = {
    empty: "",
    ageKey,
    ageKeySealed: `-----BEGIN AGE ENCRYPTED FILE-----\n${letters(64, ALNUM)}\n-----END AGE ENCRYPTED FILE-----`,
    ageFile: `age-encryption.org/v1\n-> scrypt ${letters(22, ALNUM)} 18`,
    agePublic,
    mainKey: main.key,
    mainKeyCheck: main.check,
    certificate: rootCertificates[0],
    command: `pnpm backup:restore --db ${letters(20)}`,
    secretKey: `sb_secret_${letters(31, ALNUM)}`,
    publishableKey: `sb_publishable_${letters(31, ALNUM)}`,
    databaseAddress: `postgresql://postgres.${REF}:[YOUR-PASSWORD]@aws-0-example.pooler.supabase.com:5432/postgres`,
    webAddress: `https://${REF}.supabase.co`,
    snapshot: "runs/20270329T192818Z.age",
    backblazeKey: `K005${letters(27, ALNUM)}`,
    backblazeKeyId: `005${letters(12, "0123456789abcdef")}0000000001`,
    bucketId: randomBytes(12).toString("hex"),
    file: `/Users/${letters(12)}/Downloads/${letters(12)}.txt`,
    lines: `${letters(12)}\n${letters(12)}`,
  };
});

/** Each question's reader, and the kinds it takes. */
const READERS: Record<string, { read: (raw: string) => object; takes: string[] }> = {
  address: { read: (raw) => readAddress(raw, isLocal), takes: ["databaseAddress"] },
  project: { read: readProject, takes: ["webAddress"] },
  certificate: { read: readCertificate, takes: ["certificate", "file"] },
  // A bucket's id, a path, a stamp and a key's id are no secrets, and a made-up password can look like one.
  password: { read: readPassword, takes: ["bucketId", "file", "snapshot", "backblazeKeyId"] },
  secretKey: { read: readSecretKey, takes: ["secretKey"] },
  ageKey: { read: (raw) => readAgeKey(raw), takes: ["ageKey", "ageKeySealed"] },
  otherAgeKey: { read: (raw) => readAgeKey(raw, "otherAgeKey"), takes: ["ageKey", "ageKeySealed"] },
  mainKey: { read: (raw) => readMainKey(raw), takes: ["mainKey"] },
  otherMainKey: { read: (raw) => readMainKey(raw, "k1"), takes: ["mainKey"] },
  mainKeyCheck: { read: readMainKeyCheck, takes: ["mainKeyCheck"] },
  restoreKeyId: { read: readRestoreKeyId, takes: ["backblazeKeyId"] },
  restoreKey: { read: readRestoreKey, takes: ["backblazeKey"] },
  bucket: { read: readBucket, takes: [] },
};

const refusalOf = (answer: object) => ("refusal" in answer ? String(answer.refusal) : null);
/** What of a value is its own, not the start every value of its kind has. */
const own = (value: string) =>
  value
    .split("\n")
    .flatMap((line) => line.split(/AGE-SECRET-KEY-(?:PQ-)?1|sb_secret_|sb_publishable_|postgresql:\/\/postgres\.|https:\/\/|-----[A-Z ]+-----|\[YOUR-PASSWORD\]|pnpm backup:restore|\.supabase\.co|age-encryption\.org|CONTENT_KEY(?:_CHECK)?=/))
    .filter((part) => part.length >= 8);
function expectNotShown(said: string, value: string) {
  for (const part of own(value)) for (let at = 0; at + 8 <= part.length; at++) expect(said.includes(part.slice(at, at + 8))).toBe(false);
}

describe("each question and each kind of value", () => {
  it("is told apart from every other kind", () => {
    expect(Object.keys(given).sort()).toEqual(Object.keys(KINDS).sort());
    for (const [kind, value] of Object.entries(given)) expect([kind, kindOf(clean(value))]).toEqual([kind, kind]);
  });

  it.each(Object.keys(READERS))("at %s: takes its own kind, and refuses every other by its name, saying what is wanted and showing none of it", (question) => {
    const { read, takes } = READERS[question];
    for (const [kind, value] of Object.entries(given)) {
      const said = refusalOf(read(value));
      if (takes.includes(kind)) {
        expect([kind, said]).toEqual([kind, null]);
        continue;
      }
      expect([kind, said]).toEqual([kind, `${KINDS[kind as keyof typeof KINDS]} ${QUESTIONS[question as keyof typeof QUESTIONS].wants}`]);
      expectNotShown(said!, value);
      // At most two short sentences.
      expect(said!.match(/[.](?= |$)/g)!.length).toBeLessThanOrEqual(2);
    }
  });

  it("refuses half a key at the question it belongs to, and says it isn't whole", () => {
    const half = (value: string) => value.slice(0, Math.floor(value.length / 2));
    const cases: [string, string][] = [
      ["mainKey", half(main.key)],
      ["mainKey", `${NAME}=${half(main.key)}`],
      ["mainKeyCheck", `${NAME}_CHECK=${half(main.check)}`],
      ["restoreKeyId", half(given.backblazeKeyId)],
      ["restoreKey", half(given.backblazeKey)],
      ["restoreKey", `${given.backblazeKey}x`],
      ["certificate", half(given.certificate)],
    ];
    for (const [question, value] of cases) {
      const said = refusalOf(READERS[question].read(value))!;
      expect(said).toContain(QUESTIONS[question as keyof typeof QUESTIONS].wants);
      expectNotShown(said, value);
    }
    for (const [question, value] of cases.slice(1)) expect(refusalOf(READERS[question].read(value))).toMatch(/^That starts the right way, but isn't whole or has a typing mistake\. /);
  });
});

describe("cleaning", () => {
  it.each([
    ["blanks and line ends", (value: string) => `  ${value} \r\n`],
    ["straight double quotes", (value: string) => `"${value}"`],
    ["straight single quotes", (value: string) => `'${value}'`],
    ["curly double quotes", (value: string) => `\u201c${value}\u201d`],
    ["curly single quotes", (value: string) => `\u2018${value}\u2019`],
    ["backticks", (value: string) => `\`${value}\``],
    ["characters that show as nothing", (value: string) => `\ufeff${value.slice(0, 5)}\u200b${value.slice(5)}\u2060`],
  ])("drops %s round a value", (_, dress) => {
    for (const kind of ["databaseAddress", "secretKey", "ageKey", "mainKey", "backblazeKeyId", "backblazeKey"]) expect(clean(dress(given[kind]))).toBe(given[kind]);
    expect(readRestoreKey(dress(given.backblazeKey))).toEqual({ value: given.backblazeKey });
    expect(readSecretKey(dress(given.secretKey))).toEqual({ value: given.secretKey });
  });

  it("drops one pair of quotes only, and none that isn't a pair", () => {
    expect(clean(`""x""`)).toBe(`"x"`);
    expect(clean(`"x`)).toBe(`"x`);
    expect(clean(`"`)).toBe(`"`);
  });

  it("drops a setting's name in front of a value, but not from a password", () => {
    expect(readRestoreKeyId(`BACKUP_B2_KEY_ID=${given.backblazeKeyId}`)).toEqual({ value: given.backblazeKeyId });
    expect(readRestoreKey(`export BACKUP_B2_KEY="${given.backblazeKey}"`)).toEqual({ value: given.backblazeKey });
    expect(readSecretKey(`SUPABASE_SECRET_KEY='${given.secretKey}'`)).toEqual({ value: given.secretKey });
    expect(readPassword("ABC=def")).toEqual({ value: "ABC=def" });
  });
});

describe("the new project", () => {
  const address = (user: string, rest: string) => readAddress(`postgresql://${user}@${rest}`, isLocal);
  const HOST = "aws-0-example.pooler.supabase.com";

  it("takes the Session pooler address as the dashboard copies it, and finds the project's own from it", () => {
    const value = { address: `postgresql://postgres.${REF}@${HOST}:5432/postgres`, host: HOST, ref: REF, api: `https://${REF}.supabase.co` };
    expect(address(`postgres.${REF}:[YOUR-PASSWORD]`, `${HOST}:5432/postgres`)).toEqual({ value });
    expect(address(`postgres.${REF}:%5BYOUR-PASSWORD%5D`, `${HOST}:5432/postgres`)).toEqual({ value });
    expect(address(`postgres.${REF}`, `${HOST}:5432`)).toEqual({ value });
  });

  it("takes an address with no hosted project's name in it, which then has to be asked for", () => {
    expect(address("postgres", "db.example.com:5432/postgres")).toMatchObject({ value: { ref: null, api: null } });
    expect(address("postgres.new-ref", "db.example.com:5432/postgres")).toMatchObject({ value: { ref: "new-ref", api: null } });
  });

  it.each([
    ["a password", `postgres.${REF}:made-up-pass`, `${HOST}:5432/postgres`, /^That address holds a password\./],
    ["a password in its query", `postgres.${REF}`, `${HOST}:5432/postgres?password=made-up-pass`, /^That address holds a password\./],
    ["the Transaction pooler's port", `postgres.${REF}`, `${HOST}:6543/postgres`, /^That is the Transaction pooler's address\. /],
    ["another port", `postgres.${REF}`, `${HOST}:54322/postgres`, /^That address has another port\. /],
    ["the backup role's user", `tuckaway_backup.${REF}`, `${HOST}:5432/postgres`, /^That address is for another user than postgres\. /],
    ["this computer", "postgres:postgres", "127.0.0.1:58322/postgres", /^That address is on this computer\. .*pnpm backup:restore --drill$/],
    ["this computer by its name", "postgres", "localhost:5432/postgres", /^That address is on this computer\. /],
  ])("refuses an address with %s", (_, user, rest, why) => {
    const said = refusalOf(address(user, rest))!;
    expect(said).toMatch(why);
    expect(said).not.toContain("made-up-pass");
  });

  it("takes its own address only over https, and not the dashboard's", () => {
    expect(readProject("https://db.example.com/some/path")).toEqual({ value: "https://db.example.com" });
    expect(refusalOf(readProject("http://db.example.com"))).toMatch(/^That address doesn't start with https:\/\/\. /);
    expect(refusalOf(readProject(`https://supabase.com/dashboard/project/${REF}`))).toMatch(/^That is the dashboard's address\. /);
  });

  it("takes a certificate's text, and a file dragged in as the terminal writes its path", () => {
    expect(readCertificate(`${rootCertificates[0].replaceAll("\n", "\r")}\r`)).toEqual({ text: rootCertificates[0].trim() });
    expect(readCertificate("/Users/kim/My\\ Files/prod-ca\\(1\\).crt \r")).toEqual({ path: "/Users/kim/My Files/prod-ca(1).crt" });
    expect(readCertificate("'/Users/kim/My Files/prod-ca.crt'")).toEqual({ path: "/Users/kim/My Files/prod-ca.crt" });
    expect(refusalOf(readCertificate("-----BEGIN CERTIFICATE-----\nbm90IG9uZQ==\n-----END CERTIFICATE-----"))).toContain("isn't whole");
  });

  it("takes any password that is none of the keys, also one that looks like something harmless", () => {
    for (const password of [letters(16, ALNUM), "with blanks in it", "p@ss:w0rd/%#", randomBytes(12).toString("hex"), `/${letters(20, ALNUM)}`]) expect(readPassword(`${password}\r`)).toEqual({ value: password });
    // Nothing of a restore's keys goes to a database as its password.
    for (const kind of ["ageKey", "mainKey", "mainKeyCheck", "secretKey", "backblazeKey"]) expect(refusalOf(readPassword(given[kind]))).toContain(QUESTIONS.password.wants);
  });

  it("takes an old secret key by the role in it, and refuses the old publishable one", () => {
    const old = jwt("service_role");
    expect(readSecretKey(old)).toEqual({ value: old });
    expect(refusalOf(readSecretKey(jwt("anon")))).toBe(`${KINDS.publishableKey} ${QUESTIONS.secretKey.wants}`);
  });
});

describe("the keys", () => {
  const note = `# Tuckaway content key\n${NAME}=${main.key}\n${NAME}_CHECK=${main.check}\n`;

  it("takes the age key as its line, the whole file, two keys, and a line typed from paper", () => {
    const file = `# created: 2026-12-18T01:20:00Z\r\n# public key: ${agePublic}\r\n${ageKey}\r\n`;
    expect(readAgeKey(ageKey)).toEqual({ value: { text: ageKey, sealed: false } });
    expect(readAgeKey(file)).toEqual({ value: { text: file.replaceAll("\r\n", "\n").trim(), sealed: false } });
    expect(readAgeKey(`${ageKey}\n${hybridKey}\n`)).toEqual({ value: { text: `${ageKey}\n${hybridKey}`, sealed: false } });
    expect(readAgeKey(ageKey.toLowerCase().replace(/(.{10})/g, "$1 "))).toEqual({ value: { text: ageKey, sealed: false } });
  });

  it("takes the main key as its two lines, the whole note, the values alone, the paper form, and the key without its check value", () => {
    const both = { value: { key: main.key, check: main.check } };
    expect(readMainKey(note)).toEqual(both);
    expect(readMainKey(note.replaceAll("\n", "\r\n"))).toEqual(both);
    expect(readMainKey(`${main.key}\n${main.check}`)).toEqual(both);
    expect(readMainKey(`${NAME}_CHECK="${main.check}"\n${NAME}="${main.key}"`)).toEqual(both);
    expect(readMainKey(paperBlocks(main.key))).toEqual({ value: { key: main.key, check: null } });
    expect(readMainKey(`${NAME}=${paperBlocks(main.key)}`)).toEqual({ value: { key: main.key, check: null } });
    expect(readMainKeyCheck(`${NAME}_CHECK=${main.check}`)).toEqual({ value: main.check });
    expect(readMainKeyCheck(note)).toEqual({ value: main.check });
  });

  it("takes only the main key asked for by its id, where one is", () => {
    expect(readMainKey(other.key, "k2")).toEqual({ value: { key: other.key, check: null } });
    expect(refusalOf(readMainKey(main.key, "k2"))).toBe(`That is another main key. ${QUESTIONS.otherMainKey.wants}`);
  });

  it("names the form with flags where Backblaze could change its keys", () => {
    for (const question of ["restoreKeyId", "restoreKey"] as const) expect(QUESTIONS[question].wants).toContain("pnpm backup:restore --help");
  });

  it("takes a bucket's name", () => {
    expect(readBucket("BACKUP_B2_BUCKET=tuckaway-backups-test01")).toEqual({ value: "tuckaway-backups-test01" });
    expect(refusalOf(readBucket("two words"))).toBe(QUESTIONS.bucket.wants);
  });

  it("takes a passphrase with its blanks and quotes, and none of the keys", () => {
    expect(readPassphrase(`"open the door" \r`)).toEqual({ value: `"open the door" ` });
    expect(refusalOf(readPassphrase("\r"))).toBe(`${KINDS.empty} ${QUESTIONS.passphrase.wants}`);
    for (const kind of ["ageKey", "mainKey", "secretKey", "backblazeKey"]) expect(refusalOf(readPassphrase(given[kind]))).toContain(QUESTIONS.passphrase.wants);
  });
});

describe("choosing", () => {
  it("takes yes only as yes, and no in any case", () => {
    for (const yes of ["yes", "yes\r", " yes \r\n"]) expect(isYes(yes)).toBe(true);
    for (const other of ["", "\r", "y", "Yes", "YES", `"yes"`, "yes please", "yes\ryes", "no", "1"]) expect([other, isYes(other)]).toEqual([other, false]);
    for (const no of ["no\r", "No", "NO "]) expect(isNo(no)).toBe(true);
    for (const other of ["", "n", "nope", "yes"]) expect(isNo(other)).toBe(false);
  });

  it("takes a number that is in the list, and all only where there is more", () => {
    expect(readChoice("2\r", 3)).toEqual({ number: 2 });
    expect(readChoice("all\r", 3, true)).toEqual({ all: true });
    for (const wrong of ["0", "4", "-1", "1.5", "one", "all", "", "1 2", given.ageKey, given.snapshot]) {
      const said = refusalOf(readChoice(wrong, 3))!;
      expect(said).toMatch(/ This question wants a number from the list, from 1 to 3\.$/);
      expectNotShown(said, wrong === given.snapshot ? "" : wrong);
    }
  });

  it("lists backups newest first, with the owner's own time, and says when more are not shown", () => {
    const stamps = ["20270329T192818Z", "20270329T132000Z", "20270329T072000Z"];
    expect(localTime(stamps[0], "Asia/Colombo")).toBe("30 Mar 2027, 00:58");
    expect(backupQuestion({ title: "Which?", stamps, newest: stamps[0], shown: 2, timeZone: "Asia/Colombo" }).split("\n")).toEqual([
      "Which?",
      "    1   30 Mar 2027, 00:58 your time  20270329T192818Z  (the newest)",
      "    2   29 Mar 2027, 18:50 your time  20270329T132000Z",
      "  1 older one isn't shown. Type all to see every one.",
      "  Type its number, then press Return (it won't show): ",
    ]);
  });

  it("puts keeping deleted items out first, and says plainly when the others bring them back", () => {
    const question = deletionsQuestion(true);
    expect(question.indexOf("1  Keep them out. This is the normal answer.")).toBeGreaterThan(0);
    expect(question).toMatch(/2 {2}Bring them all back/);
    expect(question).toMatch(/3 {2}Keep out only[\s\S]*come back\./);
    expect(deletionsQuestion(false)).not.toContain("3  ");
  });
});

describe("what would be loaded", () => {
  const [A, B, C, D] = ["a", "b", "c", "d"];
  const object = (kind: string, user: string, item: string | null) => ({ kind, item, name: `${kind}-${user}-${item}` });
  const entry = (user: string, items: string[], images: string[] = []) => ({ user, objects: [object("account", user, null), ...items.map((item) => object("item", user, item)), ...images.map((item) => object("file", user, item))] });
  const item = (file: boolean) => ({ file: file ? {} : null });

  it("counts what is loaded, left out as deleted and missing, so that each line adds up", () => {
    const snapshot = { accounts: [entry(A, ["1", "2", "3", "4"], ["1", "2", "3"]), entry(B, ["5"], ["5"]), entry(C, ["6"], ["6"]), entry(D, [])] };
    const prepared = {
      // Of A's items: 1 loaded, 2 deleted since, 3 missing, 4 deleted before.
      accounts: [
        { user: A, items: [item(true)], deleted: 1, gone: ["2"] },
        { user: D, items: [], deleted: 0, gone: [] },
      ],
      // C is missing whole; B, named by nothing, was deleted since.
      bad: ["item-a-3", "account-c-null", "item-c-6", "file-c-6"],
    };

    expect(tally(prepared, snapshot)).toEqual({
      accounts: { load: 2, of: 4, deleted: 1, missing: 1 },
      items: { load: 1, of: 6, deleted: 3, missing: 2 },
      images: { load: 1, of: 5, deleted: 2, missing: 2 },
    });
  });

  const counts = { accounts: { load: 3, of: 3, deleted: 0, missing: 0 }, items: { load: 40, of: 41, deleted: 1, missing: 0 }, images: { load: 12, of: 12, deleted: 0, missing: 0 } };
  const base = { stamp: "20270329T192818Z", newest: "20270329T192818Z", deletionsFrom: "20270329T192818Z", into: `project ${"a".repeat(20)}, at aws-0-example.pooler.supabase.com`, counts, timeZone: "Asia/Colombo" };

  it("shows the backup, where it goes and the counts, and that only yes loads", () => {
    expect(summary(base).split("\n")).toEqual([
      "Nothing is loaded yet. If you type yes:",
      "  Backup     20270329T192818Z, made 30 Mar 2027, 00:58 your time (the newest)",
      "  Deletions  as in the same backup",
      "  Into       project aaaaaaaaaaaaaaaaaaaa, at aws-0-example.pooler.supabase.com",
      "  Accounts   3 of 3, 0 left out",
      "  Items      40 of 41, 1 left out as deleted",
      "  Images     12 of 12, 0 left out",
      "  Images are checked only after yes, so some may still be missing or damaged.",
      "Type yes and press Return (it won't show). Anything else stops, and nothing is",
      "loaded: ",
    ]);
  });

  it("says that images are checked only after yes, whenever one would be loaded", () => {
    const said = "\n  Images are checked only after yes, so some may still be missing or damaged.\n";
    const withImages = (load: number, of: number) => summary({ ...base, counts: { ...counts, images: { load, of, deleted: of - load, missing: 0 } } });
    for (const load of [1, 11, 12]) expect(withImages(load, 12)).toContain(said);
    for (const of of [0, 12]) expect(withImages(0, of)).not.toContain("Images are checked");
  });

  it("says when something is missing, and when deleted items would come back", () => {
    const missing = summary({ ...base, counts: { ...counts, images: { load: 11, of: 12, deleted: 0, missing: 1 } } });
    expect(missing).toContain("  Images     11 of 12, 0 left out, 1 missing or damaged\n  Images are checked only after yes, so some may still be missing or damaged.\n");
    expect(missing).toContain('so the result would be "incomplete".');
    const undo = summary({ ...base, stamp: "20270328T192818Z", deletionsFrom: "20270328T192818Z" });
    expect(undo).toContain("Everything deleted after this backup comes back.");
    expect(summary({ ...base, stamp: "20270328T192818Z" })).toContain("  Deletions  as in 20270329T192818Z, made 30 Mar 2027, 00:58 your time (the newest)\n");
    expect(summary(base)).not.toContain("comes back");
  });
});

describe("a refused backup", () => {
  const failed = (reason: string, stamp = "20270329T192818Z") => ({ stamp, reason, line: `  runs/${stamp}.age, uploaded 2027-03-29T19:28:20.000Z, version 4_z1: ${reason}` });
  const refused = (reasons: string[], passes: string | null = null, code = "snapshot_unverified") => ({ code, message: "with --deletions-from", facts: { failed: reasons.map((reason) => failed(reason)), passes } });

  it("asks for the key that could help, by its id, and for none where a key can't", () => {
    expect(neededKey(refused(["needs_main_key k2"]))).toEqual({ mainKey: "k2" });
    expect(neededKey({ facts: { mainKey: "k1" } })).toEqual({ mainKey: "k1" });
    expect(neededKey(refused(["proof_fails", "not_decryptable"]))).toEqual({ ageKey: true });
    for (const reason of ["proof_fails", "malformed", "too_large", "older_format", "not_downloadable", "needs_main_key k2; rm"]) expect(neededKey(refused([reason]))).toBeNull();
    expect(neededKey({ facts: {} })).toBeNull();
  });

  it("is explained without a flag's name, with what to choose next", () => {
    const planted = explainRefusal(refused(["proof_fails"]), "20270329T192818Z");
    expect(planted).toMatch(/^No version of this backup passed its checks\. Nothing was loaded\.\n {2}runs\/20270329T192818Z\.age, .*: proof_fails\n/);
    expect(planted).toContain("replace the writer key");
    const same = explainRefusal(refused(["malformed"], "20270328T192818Z", "newer_snapshots_failed"), "20270328T192818Z");
    expect(same).toContain("choose it again and answer 2");
    const between = explainRefusal(refused(["malformed"], "20270329T072000Z", "newer_snapshots_failed"), "20270328T192818Z");
    expect(between).toContain("The newest that passes is 20270329T072000Z.");
    expect(explainRefusal(refused(["needs_main_key k2"]), "20270329T192818Z")).not.toContain("writer key");
    for (const text of [planted, same, between]) expect(text).not.toMatch(/--(?:at|deletions-from|list)/);
    expect(explainRefusal({ code: "migration_mismatch", message: "as it was", facts: {} }, "x")).toBe("as it was");
  });
});

describe("the words", () => {
  const screens = [
    FIRST_SCREEN,
    FIRST_SCREEN_DRILL("restore-drill"),
    HOW_IT_WORKS,
    [LAST_LINE],
    ...Object.values(QUESTIONS).map((question) => (typeof question.asks === "function" ? question.asks("k1") : question.asks)),
    deletionsQuestion(true).split("\n"),
  ];

  it("fit a terminal 80 characters wide", () => {
    for (const line of screens.flat()) expect([line, line.length <= 79]).toEqual([line, true]);
  });

  it("say how each value starts, and end by saying to press Return", () => {
    for (const question of Object.values(QUESTIONS)) {
      const asks = (typeof question.asks === "function" ? question.asks("k1") : question.asks).join(" ").replace(/\s+/g, " ");
      expect(asks).toMatch(/starts? with/);
      expect(asks).toMatch(/press Return: $/);
    }
    // Nothing typed shows: the first screen says so, and so does each question for a number or yes.
    expect(HOW_IT_WORKS.join(" ")).toContain("Nothing you type or paste shows");
    for (const question of [deletionsQuestion(false), backupQuestion({ title: "Which?", stamps: ["20270329T192818Z"], newest: "20270329T192818Z", shown: 1 })]) expect(question).toContain("(it won't show)");
  });
});

describe("what it can do", () => {
  it("only looks at a value: it reads no file, writes none, sends nothing and starts no program", () => {
    const source = readFileSync(path.join(process.cwd(), "scripts", "restore-values.mjs"), "utf8");
    const imports = [...source.matchAll(/^import\s+(.+?)\s+from\s+"([^"]+)";$/gm)].map((match) => [match[2], match[1]]);

    expect(imports).toEqual([["node:crypto", "{ X509Certificate }"]]);
    expect(source).not.toMatch(/\bfetch\(|process\.|console\.|\bimport\(|\brequire\(/);
  });
});

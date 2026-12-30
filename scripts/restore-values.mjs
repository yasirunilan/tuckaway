// What a restore asks for, and what it takes for an answer (USE-410): every
// question's words, how a value is cleaned, which kind of value it is, and
// what a wrong one is told. Pure: it reads no file, no terminal and no
// network, and holds no value. scripts/restore-questions.mjs asks.
//
// Nothing said here repeats what was given. A refusal names the kind, when it
// knows it, and what the question wants, in at most two short sentences.
//
// The keys have one name each, as in the README's table "The keys, and where
// each one lives": age key, main key, restore key. Each question says what it
// wants, what that opens, how it starts and where it is kept, in that order.

import { X509Certificate } from "node:crypto";

// ---------------------------------------------------------------------------
// Cleaning, and telling kinds apart
// ---------------------------------------------------------------------------

/** Characters that show as nothing, which copying from a page can bring along. */
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
const QUOTES = [
  ['"', '"'],
  ["'", "'"],
  ["`", "`"],
  ["\u201c", "\u201d"],
  ["\u2018", "\u2019"],
];

const unquoted = (text) => {
  const pair = QUOTES.find(([first, last]) => text.length > 1 && text.startsWith(first) && text.endsWith(last));
  return pair ? text.slice(1, -1).trim() : text;
};

/**
 * A value without what copying adds: blanks and line ends around it and at
 * the end of each line, characters that show as nothing, and one pair of
 * quotes.
 * @param {string} raw @returns {string}
 */
export function clean(raw) {
  const lines = raw
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(INVISIBLE, "")
    .split("\n")
    .map((line) => line.trim());
  return unquoted(lines.join("\n").trim());
}

/** Without a setting's name in front, as in `SUPABASE_SECRET_KEY=…`. */
const withoutName = (text) => (text.includes("\n") ? text : unquoted(text.replace(/^(?:export\s+)?[A-Z][A-Z0-9_]*\s*=\s*/, "")));

const KEY_VALUE = /^(k(?:0|[1-9][0-9]{0,2}))\.[A-Za-z0-9_-]{43}$/;
const CHECK_VALUE = /^(k(?:0|[1-9][0-9]{0,2}))\.[A-Za-z0-9_-]{44,}$/;
// Typed from paper, the line may have blanks in it, or small letters.
const AGE_KEY = /AGE-SECRET-KEY-/i;
const COMMAND =
  /^(?:[$%]\s+)?(?:(?:sudo|pnpm|npm|npx|node|read|pbpaste|pbcopy|export|unset|printf|echo|cd|ls|cat|cp|mv|rm|git|docker|supabase|b2|age|age-keygen|psql|curl|brew|open|zsh|bash|sh)(?:\s|$)|[A-Za-z_][A-Za-z0-9_]*=\S*\s+\S)/;

/** The role an old Supabase key names, or null when the text is no such key. */
function oldKeyRole(text) {
  const match = /^eyJ[A-Za-z0-9_-]*\.(eyJ[A-Za-z0-9_-]*)\.[A-Za-z0-9_-]+$/.exec(text);
  if (!match) return null;
  try {
    return String(JSON.parse(Buffer.from(match[1], "base64url").toString("utf8")).role);
  } catch {
    return "none";
  }
}

/**
 * The main key and its check value in what was given: their two lines, with
 * or without their names, or a whole note that holds them. The blanks of the
 * paper form, `k1. abcd efgh …`, are dropped.
 * @param {string} text cleaned
 * @returns {{ key: string | null, check: string | null }}
 */
export function mainKeyIn(text) {
  let key = null;
  let check = null;
  for (const line of text.split("\n")) {
    const named = /^(?:export\s+)?CONTENT_KEY(_CHECK)?\s*=\s*(.*)$/.exec(line);
    const value = unquoted(named ? named[2] : line).replace(/\s+/g, "");
    if (KEY_VALUE.test(value) && !named?.[1]) key ??= value;
    else if (CHECK_VALUE.test(value) && (!named || named[1])) check ??= value;
  }
  return { key, check };
}

/**
 * The kind of value a cleaned text is, or null when it is none of them.
 * @param {string} text
 * @returns {keyof typeof KINDS | null}
 */
export function kindOf(text) {
  if (text === "") return "empty";
  if (AGE_KEY.test(text.replace(/[ \t]+/g, ""))) return "ageKey";
  if (/^-----BEGIN AGE ENCRYPTED FILE-----/.test(text)) return "ageKeySealed";
  if (/^age-encryption\.org\//.test(text)) return "ageFile";
  if (/^-----BEGIN CERTIFICATE-----/.test(text)) return "certificate";
  const main = mainKeyIn(text);
  if (main.key || /^(?:export\s+)?CONTENT_KEY\s*=/m.test(text)) return "mainKey";
  if (main.check || /^(?:export\s+)?CONTENT_KEY_CHECK\s*=/m.test(text)) return "mainKeyCheck";
  if (COMMAND.test(text)) return "command";
  const value = withoutName(text);
  if (value === "") return "empty";
  if (/^sb_secret_/.test(value)) return "secretKey";
  if (/^sb_publishable_/.test(value)) return "publishableKey";
  const role = oldKeyRole(value);
  if (role !== null) return role === "service_role" ? "secretKey" : "publishableKey";
  if (/^postgres(?:ql)?:\/\/\S+$/i.test(value)) return "databaseAddress";
  if (/^https?:\/\/\S+$/i.test(value)) return "webAddress";
  if (/^age1[a-z0-9]+$/.test(value)) return "agePublic";
  if (/^(?:runs\/)?[0-9]{8}T[0-9]{6}Z(?:\.age)?$/.test(value)) return "snapshot";
  if (/^K00[A-Za-z0-9/+]{20,}$/.test(value)) return "backblazeKey";
  if (/^00[A-Za-z0-9]{23}$/.test(value)) return "backblazeKeyId";
  if (/^[0-9a-f]{24}$/.test(value)) return "bucketId";
  if (/^(?:~|\/[^\n/]+)\/[^\n]+$/.test(value)) return "file";
  if (text.includes("\n")) return "lines";
  return null;
}

/** What each kind is called in a refusal. */
export const KINDS = {
  empty: "Nothing was given.",
  ageKey: "That is the age key, which opens the backups.",
  ageKeySealed: "That is an age key file with a passphrase.",
  ageFile: "That is an age file, which a terminal can't take whole.",
  agePublic: "That is the public half of the age key.",
  mainKey: "That is the main key, which opens the saved content.",
  mainKeyCheck: "That is the main key's check value.",
  certificate: "That is a certificate.",
  command: "That is a command.",
  secretKey: "That is a Supabase secret key.",
  publishableKey: "That is a Supabase publishable key.",
  databaseAddress: "That is a database address.",
  webAddress: "That is a web address.",
  snapshot: "That is a backup's name.",
  backblazeKey: "That is a key from Backblaze.",
  backblazeKeyId: "That is the id of a key from Backblaze.",
  bucketId: "That is the id of a Backblaze bucket.",
  file: "That is where a file is.",
  lines: "That is several lines.",
};

// ---------------------------------------------------------------------------
// The questions' words
// ---------------------------------------------------------------------------

const PASTE = "  Paste or type it, then press Return: ";
const OTHER_FORM = "if Backblaze has changed its keys, see pnpm backup:restore --help";

/** Each question as it is asked, and what a refusal at it says is wanted. */
export const QUESTIONS = {
  address: {
    asks: [
      "The new project's database address",
      "  It says which project the backup goes into. It starts with postgresql://",
      "  and has port 5432. It is in the new project's dashboard: Connect, then",
      '  "Session pooler". Leave [YOUR-PASSWORD] in it as it is.',
      PASTE,
    ],
    wants: "This question wants the new project's Session pooler address, which starts with postgresql:// and has port 5432.",
  },
  project: {
    asks: [
      "The new project's own address",
      "  It says where the images go. It starts with https://. It is in the new",
      '  project\'s dashboard: Project Settings, then "Data API".',
      PASTE,
    ],
    wants: "This question wants the new project's own address, which starts with https://.",
  },
  certificate: {
    asks: [
      "The new project's certificate",
      "  It proves that the database is your project's. It is a file, and its text",
      "  starts with -----BEGIN CERTIFICATE-----. Download it from the new project's",
      '  dashboard: Database, Settings, then "SSL Configuration".',
      "  Drag the file into this window or paste its text, then press Return: ",
    ],
    wants: "This question wants the new project's certificate: drag the downloaded file in, or paste its text.",
  },
  password: {
    asks: [
      "The new project's database password",
      "  It opens the new project's database. It can start with anything. You chose",
      "  it when you made the project, so it is where you kept it then.",
      PASTE,
    ],
    wants: "This question wants the new project's database password.",
  },
  secretKey: {
    asks: [
      "The new project's secret key",
      "  It lets the images into the new project. It starts with sb_secret_. It is",
      '  in the new project\'s dashboard: Project Settings, then "API Keys".',
      PASTE,
    ],
    wants: "This question wants the new project's secret key, which starts with sb_secret_.",
  },
  ageKey: {
    asks: [
      "The age key",
      "  It opens every backup. Its line starts with AGE-SECRET-KEY-. It is in your",
      "  password manager (the whole file) and on paper (that line).",
      "  Paste the whole file, or type the line, then press Return: ",
    ],
    wants: "This question wants the age key, whose line starts with AGE-SECRET-KEY-.",
  },
  otherAgeKey: {
    asks: [
      "Another age key, or no",
      "  This backup doesn't open with the age key you gave. If you have replaced",
      "  the age key, the old one opens the older backups. Its line starts with",
      "  AGE-SECRET-KEY-. It is where you kept it: your password manager or paper.",
      "  Paste it, or type no to choose another backup, then press Return: ",
    ],
    wants: "This question wants another age key, whose line starts with AGE-SECRET-KEY-, or no.",
  },
  passphrase: {
    asks: [
      "The age key file's passphrase",
      "  It opens the age key file you just gave. It can start with anything. You",
      "  chose it when you made that copy of the file.",
      "  Type it, then press Return: ",
    ],
    wants: "This question wants the passphrase of the age key file.",
  },
  mainKey: {
    asks: [
      "The main key",
      "  It opens the saved content, and proves that a backup is your own. Its line",
      "  starts with CONTENT_KEY=k, and its check value's with CONTENT_KEY_CHECK=k.",
      "  Both are in each of your two offline copies.",
      "  Paste both lines or the whole note, or type the key, then press Return: ",
    ],
    wants: "This question wants the main key, whose line starts with CONTENT_KEY=k.",
  },
  otherMainKey: {
    /** @param {string} id */
    asks: (id) => [
      `Main key ${id}, or no`,
      `  This backup needs main key ${id}, which you haven't given. If you replaced`,
      "  that key because it may have leaked, don't give it: type no, and choose a",
      "  backup made after the change. Its line starts with",
      `  CONTENT_KEY=${id}. It is in your offline copies, with its check value.`,
      "  Paste both lines, or type no, then press Return: ",
    ],
    wants: "This question wants the main key it names, whose line starts with CONTENT_KEY=k, or no.",
  },
  mainKeyCheck: {
    asks: [
      "The main key's check value",
      "  It shows that the main key has no typing mistake. Its line starts with",
      "  CONTENT_KEY_CHECK=k. It is next to the main key in your offline copies.",
      PASTE,
    ],
    wants: "This question wants the main key's check value, whose line starts with CONTENT_KEY_CHECK=k.",
  },
  restoreKeyId: {
    asks: [
      "The restore key's id",
      "  It tells Backblaze which key comes next. It starts with 00 and has 25",
      "  letters and digits. It is with the restore key, in your password manager",
      '  and on paper. Backblaze calls it "keyID".',
      PASTE,
    ],
    wants: `This question wants the restore key's id from Backblaze, which starts with 00 and has 25 letters and digits (${OTHER_FORM}).`,
  },
  restoreKey: {
    asks: [
      "The restore key",
      "  It fetches the backups from Backblaze, and can't open them. It starts with",
      "  K00 and has 31 characters. It is in your password manager and on paper,",
      "  named tuckaway-backup-restore.",
      PASTE,
    ],
    wants: `This question wants the restore key from Backblaze, which starts with K00 and has 31 characters (${OTHER_FORM}).`,
  },
  bucket: {
    asks: [
      "The bucket's name",
      "  That key opens more than one bucket. The name says which one holds the",
      "  backups. It can start with anything. It is on Backblaze's Buckets page.",
      PASTE,
    ],
    wants: "This question wants the name of the bucket that holds the backups.",
  },
};

const HOW_TO_CHOOSE = "  Type its number, then press Return (it won't show): ";
/** How many of the snapshots the list shows at first. */
export const FIRST_SHOWN = 12;

/** What the first screen says, before any question. */
export const FIRST_SCREEN = [
  "This loads a backup into a new, empty Supabase project. It asks for one value",
  "at a time: about the new project, then your keys, then which backup.",
];
/** @param {string} id */
export const FIRST_SCREEN_DRILL = (id) => [
  "This is the restore drill. It loads the newest backup into the drill's own",
  `stack on this computer, ${id}. It asks for one value at a time:`,
  "your keys, then an older backup to check first.",
];
export const HOW_IT_WORKS = [
  "Nothing you type or paste shows, at any question. Wait for the question, paste",
  "or type the answer, then press Return. Ctrl-C stops it. Nothing is loaded until",
  "you type yes at the end.",
];
export const LAST_LINE = "Your clipboard may still hold the last key you copied. Copy something else now.";
export const NOT_A_TERMINAL = "Run this in a terminal, on its own, so that it can ask for each value. pnpm backup:restore --help says how to run it without questions.";

// ---------------------------------------------------------------------------
// What each question takes
// ---------------------------------------------------------------------------

/**
 * What a question answers to a value it doesn't take: what it was, when that
 * is known, and what is wanted.
 * @param {keyof typeof QUESTIONS} question
 * @param {string | null} was a kind, or a sentence of its own
 */
export function refusal(question, was) {
  const first = was === null ? "" : `${Object.hasOwn(KINDS, was) ? KINDS[/** @type {keyof typeof KINDS} */ (was)] : was} `;
  return `${first}${QUESTIONS[question].wants}`;
}

/** @param {keyof typeof QUESTIONS} question @param {string | null} was */
const no = (question, was) => ({ refusal: refusal(question, was) });

/** What is said of a value that has the right start and isn't whole. */
const NOT_WHOLE = "That starts the right way, but isn't whole or has a typing mistake.";

/**
 * The new project's Session pooler address, without the placeholder the
 * dashboard puts where the password goes.
 * @param {string} raw @param {(host: string) => boolean} isLocal
 */
export function readAddress(raw, isLocal) {
  const text = clean(raw);
  const kind = kindOf(text);
  if (kind !== "databaseAddress") return no("address", kind);
  let url;
  try {
    url = new URL(withoutName(text).replace(/:(?:\[YOUR-PASSWORD\]|%5BYOUR-PASSWORD%5D)@/i, "@"));
  } catch {
    return no("address", "That address isn't whole.");
  }
  if (isLocal(url.hostname)) return { refusal: "That address is on this computer. For the restore drill, press Ctrl-C and run: pnpm backup:restore --drill" };
  if (url.password !== "" || url.searchParams.has("password")) return { refusal: "That address holds a password. Paste it as the dashboard shows it: the password has a question of its own." };
  if (url.port === "6543") return no("address", "That is the Transaction pooler's address.");
  if (url.hostname === "" || (url.port !== "" && url.port !== "5432")) return no("address", "That address has another port.");
  const user = /^postgres(?:\.([A-Za-z0-9_-]+))?$/.exec(decodeURIComponent(url.username));
  if (!user) return no("address", "That address is for another user than postgres.");
  const ref = user[1] ?? null;
  return {
    value: {
      address: `postgresql://${url.username}@${url.hostname}:5432${url.pathname === "" ? "/postgres" : url.pathname}`,
      host: url.hostname,
      ref,
      // A hosted project's own address, from its 20 letters. Any other project says its own.
      api: ref !== null && /^[a-z]{20}$/.test(ref) ? `https://${ref}.supabase.co` : null,
    },
  };
}

/** @param {string} raw */
export function readProject(raw) {
  const text = clean(raw);
  const kind = kindOf(text);
  if (kind !== "webAddress") return no("project", kind);
  let url;
  try {
    url = new URL(withoutName(text));
  } catch {
    return no("project", "That address isn't whole.");
  }
  if (url.protocol !== "https:") return no("project", "That address doesn't start with https://.");
  if (/(?:^|\.)supabase\.com$/.test(url.hostname)) return no("project", "That is the dashboard's address.");
  return { value: url.origin };
}

/** The certificate's text, or where its file is. @param {string} raw @returns {{ text: string } | { path: string } | { refusal: string }} */
export function readCertificate(raw) {
  const text = clean(raw);
  const kind = kindOf(text);
  if (kind === "certificate") return isCertificate(text) ? { text } : no("certificate", NOT_WHOLE);
  // A file dragged into a terminal arrives as its path, each odd character after a backslash.
  if (kind === "file" && text.startsWith("/")) return { path: text.replace(/\\(.)/g, "$1") };
  return no("certificate", kind);
}

/** @param {string} text */
export function isCertificate(text) {
  try {
    return Boolean(new X509Certificate(text));
  } catch {
    return false;
  }
}

// Kinds a password a person or a tool made up can look like by chance:
// `openssl rand -hex 12` makes 24 hex characters, as a bucket's id has, and
// base64 can start with a slash. None of them is a secret, and the database
// says at once whether it is the password.
const PASSWORD_MAY_LOOK_LIKE = new Set(["bucketId", "backblazeKeyId", "file", "snapshot"]);

/** @param {string} raw */
export function readPassword(raw) {
  const text = clean(raw);
  const kind = kindOf(text);
  if (kind !== null && !PASSWORD_MAY_LOOK_LIKE.has(kind)) return no("password", kind);
  return { value: text };
}

/** @param {string} raw */
export function readSecretKey(raw) {
  const text = clean(raw);
  const kind = kindOf(text);
  return kind === "secretKey" ? { value: withoutName(text) } : no("secretKey", kind);
}

/**
 * The age key's text, for readAgeIdentities, and whether it needs its
 * passphrase.
 * @param {string} raw @param {"ageKey" | "otherAgeKey"} [question]
 */
export function readAgeKey(raw, question = "ageKey") {
  const text = clean(raw);
  const kind = kindOf(text);
  if (kind === "ageKeySealed") return { value: { text, sealed: true } };
  if (kind !== "ageKey") return no(question, kind);
  const lines = withoutName(text)
    .split("\n")
    .map((line) => {
      const whole = line.replace(/\s+/g, "");
      return whole.search(AGE_KEY) === 0 ? whole.toUpperCase() : line;
    });
  return { value: { text: lines.join("\n"), sealed: false } };
}

/** @param {"ageKey" | "otherAgeKey"} question */
export const ageKeyNotWhole = (question) => refusal(question, NOT_WHOLE);
export const WRONG_PASSPHRASE = refusal("passphrase", "That passphrase doesn't open the file.");

/** @param {string} raw */
export function readPassphrase(raw) {
  // Only its line end: a passphrase may hold blanks and quotes of its own.
  const text = raw.replace(/[\r\n]+$/, "");
  const kind = text === "" ? "empty" : kindOf(clean(text));
  if (text === "" || kind === "ageKey" || kind === "mainKey" || kind === "backblazeKey" || kind === "secretKey") return no("passphrase", kind);
  return { value: text };
}

/**
 * The main key, with its check value when that was given too.
 * @param {string} raw @param {string | null} [id] the one id it must have
 */
export function readMainKey(raw, id = null) {
  const question = id === null ? "mainKey" : "otherMainKey";
  const text = clean(raw);
  const found = mainKeyIn(text);
  if (found.key === null) {
    const kind = kindOf(text);
    return no(question, kind === "mainKey" ? NOT_WHOLE : kind);
  }
  if (id !== null && !found.key.startsWith(`${id}.`)) return no(question, "That is another main key.");
  return { value: { key: found.key, check: found.check } };
}

/** @param {string} raw */
export function readMainKeyCheck(raw) {
  const text = clean(raw);
  const { check } = mainKeyIn(text);
  const kind = kindOf(text);
  if (check !== null) return { value: check };
  return no("mainKeyCheck", kind === "mainKeyCheck" ? NOT_WHOLE : kind);
}

/** The two values as the owner's key file holds them, which readMainKeys reads. @param {string} key @param {string} check */
export const mainKeyFile = (key, check) => `CONTENT_KEY=${key}\nCONTENT_KEY_CHECK=${check}\n`;

/** @param {"mainKey" | "otherMainKey"} question */
export const mainKeyMismatch = (question) => refusal(question, "That key and its check value don't fit together: one has a typing mistake, or they belong to two different main keys.");

/** @param {string} raw */
export function readRestoreKeyId(raw) {
  const text = clean(raw);
  const kind = kindOf(text);
  if (kind === "backblazeKeyId") return { value: withoutName(text) };
  return no("restoreKeyId", kind === null && /^00[A-Za-z0-9]+$/.test(withoutName(text)) ? NOT_WHOLE : kind);
}

/** @param {string} raw */
export function readRestoreKey(raw) {
  const text = clean(raw);
  const value = withoutName(text);
  if (/^K00[A-Za-z0-9/+]{28}$/.test(value)) return { value };
  return no("restoreKey", /^K00[A-Za-z0-9/+]*$/.test(value) ? NOT_WHOLE : kindOf(text));
}

/** @param {string} raw */
export function readBucket(raw) {
  const text = withoutName(clean(raw));
  const kind = kindOf(text);
  return kind === null && /^[A-Za-z0-9-]{6,63}$/.test(text) ? { value: text } : no("bucket", kind);
}

/** Whether the answer is `no`, where a question takes that. @param {string} raw */
export const isNo = (raw) => clean(raw).toLowerCase() === "no";

/** Exactly `yes`: not `y`, `Yes` or `"yes"`. @param {string} raw */
export const isYes = (raw) => raw.trim() === "yes";

/**
 * A number from a list of `count`, or `all` where the list can grow.
 * @param {string} raw @param {number} count @param {boolean} [canShowAll]
 * @returns {{ number: number } | { all: true } | { refusal: string }}
 */
export function readChoice(raw, count, canShowAll = false) {
  const text = clean(raw);
  if (canShowAll && text.toLowerCase() === "all") return { all: true };
  const number = /^[0-9]{1,6}$/.test(text) ? Number(text) : 0;
  if (number >= 1 && number <= count) return { number };
  const kind = kindOf(text);
  return { refusal: `${kind === null ? "That isn't one of them." : KINDS[kind]} This question wants a number from the list, from 1 to ${count}.` };
}

// ---------------------------------------------------------------------------
// The backups, and what would be loaded
// ---------------------------------------------------------------------------

/** A stamp's time where the owner is, such as 30 Mar 2027, 00:58. @param {string} stamp @param {string} [timeZone] */
export function localTime(stamp, timeZone) {
  const at = Date.UTC(Number(stamp.slice(0, 4)), Number(stamp.slice(4, 6)) - 1, Number(stamp.slice(6, 8)), Number(stamp.slice(9, 11)), Number(stamp.slice(11, 13)), Number(stamp.slice(13, 15)));
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(at);
}

/**
 * The question that chooses a backup, with the newest first.
 * @param {{ title: string, stamps: string[], newest: string, shown: number, timeZone?: string }} list stamps newest first
 */
export function backupQuestion({ title, stamps, newest, shown, timeZone }) {
  const lines = stamps.slice(0, shown).map((stamp, at) => `  ${String(at + 1).padStart(3)}  ${localTime(stamp, timeZone).padStart(19)} your time  ${stamp}${stamp === newest ? "  (the newest)" : ""}`);
  const more = stamps.length - shown;
  return [title, ...lines, ...(more > 0 ? [`  ${more} older ${more === 1 ? "one isn't" : "ones aren't"} shown. Type all to see every one.`] : []), HOW_TO_CHOOSE].join("\n");
}

export const WHICH_BACKUP = "Which backup? The newest loses the least.";
export const WHICH_BACKUP_DRILL = "Which backup is from before you deleted the note?";
export const WHICH_DELETIONS = "Which later backup says what was deleted?";

/** What to do with what was deleted after an older backup. @param {boolean} canChoose whether there is a backup between it and the newest */
export const deletionsQuestion = (canChoose) =>
  [
    "This isn't the newest backup. What about items deleted after it was made?",
    "    1  Keep them out. This is the normal answer.",
    "    2  Bring them all back, also what people deleted on purpose. This undoes a",
    "       mass deletion.",
    ...(canChoose ? ["    3  Keep out only what was deleted before a later backup you choose next.", "       Items deleted after that one come back."] : []),
    HOW_TO_CHOOSE,
  ].join("\n");

/**
 * What a prepared restore would load, leave out as deleted, and miss, by
 * accounts, items and images.
 * @param {{ accounts: { user: string, items: { file: unknown }[], deleted: number, gone: string[] }[], bad: string[] }} prepared
 * @param {{ accounts: { user: string, objects: { kind: string, item: string | null, name: string }[] }[] }} snapshot
 */
export function tally(prepared, snapshot) {
  const bad = new Set(prepared.bad);
  const loaded = new Map(prepared.accounts.map((account) => [account.user, account]));
  const none = () => ({ load: 0, of: 0, deleted: 0, missing: 0 });
  const counts = { accounts: none(), items: none(), images: none() };
  for (const entry of snapshot.accounts) {
    const items = entry.objects.filter((object) => object.kind === "item");
    const images = entry.objects.filter((object) => object.kind === "file");
    const account = loaded.get(entry.user);
    counts.accounts.of += 1;
    counts.items.of += items.length;
    counts.images.of += images.length;
    if (!account) {
      // Its own object is missing or bad, or it was deleted since.
      const why = entry.objects.length === 0 || entry.objects.some((object) => bad.has(object.name)) ? "missing" : "deleted";
      counts.accounts[why] += 1;
      counts.items[why] += items.length;
      counts.images[why] += images.length;
      continue;
    }
    counts.accounts.load += 1;
    const missing = new Set(items.filter((object) => bad.has(object.name)).map((object) => object.item));
    counts.items.load += account.items.length;
    counts.items.missing += missing.size;
    counts.items.deleted += items.length - account.items.length - missing.size;
    const withImage = account.items.filter((item) => item.file).length;
    const missingImages = images.filter((object) => missing.has(object.item)).length;
    counts.images.load += withImage;
    counts.images.missing += missingImages;
    counts.images.deleted += images.length - withImage - missingImages;
  }
  return counts;
}

const countLine = (name, { load, of, deleted, missing }) =>
  `  ${name.padEnd(9)}  ${load} of ${of}, ${deleted} left out${deleted > 0 ? " as deleted" : ""}${missing > 0 ? `, ${missing} missing or damaged` : ""}`;

/**
 * Everything the owner needs before typing yes.
 * @param {{ stamp: string, newest: string, deletionsFrom: string, into: string, counts: ReturnType<typeof tally>, timeZone?: string }} what
 */
export function summary({ stamp, newest, deletionsFrom, into, counts, timeZone }) {
  const made = (one) => `${one}, made ${localTime(one, timeZone)} your time${one === newest ? " (the newest)" : ""}`;
  const missing = counts.accounts.missing + counts.items.missing + counts.images.missing > 0;
  return [
    "Nothing is loaded yet. If you type yes:",
    `  Backup     ${made(stamp)}`,
    `  Deletions  ${deletionsFrom === stamp ? "as in the same backup" : `as in ${made(deletionsFrom)}`}`,
    `  Into       ${into}`,
    countLine("Accounts", counts.accounts),
    countLine("Items", counts.items),
    countLine("Images", counts.images),
    // An image is fetched only while it loads, so its count is what the backup names.
    ...(counts.images.load > 0 ? ["  Images are checked only after yes, so some may still be missing or damaged."] : []),
    ...(missing ? ['  Something is missing or damaged, so the result would be "incomplete".'] : []),
    ...(deletionsFrom === stamp && stamp !== newest ? ["  Everything deleted after this backup comes back."] : []),
    "Type yes and press Return (it won't show). Anything else stops, and nothing is",
    "loaded: ",
  ].join("\n");
}

const UNTRUSTED = /^(?:proof_fails|malformed|too_large)$/;

/**
 * A refusal about the backups in words that send the owner back to the list,
 * where the tool's own text names a flag.
 * @param {{ code: string, message: string, facts: { failed?: { stamp: string, reason: string, line: string }[], passes?: string | null } }} refused
 * @param {string} chosen the snapshot being restored
 */
export function explainRefusal({ code, message, facts }, chosen) {
  if (code === "no_snapshot") return "That backup isn't there any more. Nothing was loaded.";
  if (!facts.failed) return message;
  const lines = [
    code === "newer_snapshots_failed"
      ? "Newer backups say what was deleted later, and no version of these passed its checks. Nothing was loaded."
      : "No version of this backup passed its checks. Nothing was loaded.",
    ...facts.failed.map((one) => one.line),
  ];
  if (facts.failed.some((one) => UNTRUSTED.test(one.reason))) {
    lines.push('proof_fails, malformed or too_large: someone else uploaded it, so replace the writer key (README, "Replacing a backup key"). If every backup says proof_fails, check first that you gave your own main key.');
  }
  if (facts.passes === chosen) lines.push("The backup you chose is the newest that passes. To restore it anyway, choose it again and answer 2: what was deleted after it comes back.");
  else if (facts.passes) lines.push(`The newest that passes is ${facts.passes}. Choose it, or choose your backup again and answer 3, then that one.`);
  return lines.join("\n");
}

/** The key a refused backup needs, if giving it could help. @param {{ facts: { mainKey?: string, failed?: { reason: string }[] } }} refused */
export function neededKey({ facts }) {
  if (facts.mainKey) return { mainKey: facts.mainKey };
  const reasons = (facts.failed ?? []).map((one) => one.reason);
  const main = reasons.map((reason) => /^needs_main_key (k[0-9]{1,3})$/.exec(reason)).find(Boolean);
  if (main) return { mainKey: main[1] };
  return reasons.includes("not_decryptable") ? { ageKey: true } : null;
}

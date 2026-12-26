import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterAll, describe, expect, inject, it } from "vitest";

// USE-238: after a migration push, the owner runs the README's trigger check
// on the hosted project and compares its rows with the README's list. A
// trigger missing from the list looks like a failed push, and one on a table
// the check doesn't read is never seen at all. So the list, the check and the
// app's triggers on the sign-in service's tables are held together here, on
// the local stack the migrations built.
const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });

afterAll(() => sql.end());

const read = (file: string) => readFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), "utf8");
const readme = read("README.md");
const lines = (start: string) => readme.split("\n").filter((line) => line.startsWith(start));
const NUMBERS = [
  ...["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"],
  ...["eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"],
];

describe("the README's hosted trigger check", () => {
  // Under "On a hosted Supabase project": the query, then `-- expect N rows, sorted by name: a, b, …`.
  const checks = lines("select tgname, tgrelid::regclass from pg_trigger ");
  const [query, expectation = ""] = (checks[0] ?? "").split(" -- expect ");
  const [, count, names = ""] = /^(\d+) rows, sorted by name: (.+)$/.exec(expectation) ?? [];
  const listed = names.split(", ");

  it("is one line that says how many rows to expect and names each once", () => {
    expect(checks).toHaveLength(1);
    expect(listed.length).toBeGreaterThan(0);
    expect(Number(count)).toBe(listed.length);
    expect(new Set(listed).size).toBe(listed.length);
  });

  // USE-264: the owner compares the rows with the list one by one, so they
  // must come in the same order on every project. `order by 2, 1` sorted by
  // each table's internal number, which another project needn't share. A
  // plain name sorts the same everywhere, and the same here as in Postgres.
  it("lists the names as they sort", () => {
    expect(listed.filter((name) => !/^[a-z0-9_]+$/.test(name))).toEqual([]);
    expect(listed).toEqual([...listed].sort());
  });

  it("gives exactly the rows it names, in that order", async () => {
    const rows = await sql.begin("read only", (tx) => tx.unsafe(query));
    expect(rows.map((row) => row.tgname as string)).toEqual(listed);
  });

  // A trigger on a table the check doesn't read, such as auth.flow_state,
  // would be missing from both the check and the list.
  it("names every trigger the app has on the sign-in service's tables", async () => {
    const triggers = await sql`
      select t.tgname as name
      from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'auth' and not t.tgisinternal`;
    expect(triggers.map((row) => row.name as string).sort()).toEqual([...listed].sort());
  });

  it("names the same rows, in the same order, in first-deployment step 3", () => {
    const steps = lines("3. **Check the migrations took.**");
    expect(steps).toHaveLength(1);
    const [, word = "", second = ""] = /the second (\w+) rows, (.+?); the third/.exec(steps[0]) ?? [];
    expect(NUMBERS.indexOf(word)).toBe(listed.length);
    expect([...second.matchAll(/`([a-z_]+)`/g)].map(([, name]) => name)).toEqual(listed);
  });

  // USE-264: the other places that say how many of these triggers there are.
  // Each is found by the words around its count, so a sentence that stops
  // giving a count fails as surely as one that gives another. The upgrade
  // notes are left out: they say what the check gave at the time.
  const COUNTS = [
    { file: "README.md", place: "health check 10", words: /Run the five SQL checks from step A3 again: `0`, the (\w+) triggers, /g },
    { file: "README.md", place: "the hosted checks' backup-run sentence", words: /every backup run checks these (\w+) triggers again, with storage's two/g },
    { file: "docs/ARCHITECTURE.md", place: "the authenticator app's hosted settings", words: /SQL checks cover the (\w+) triggers on the sign-in service's tables/g },
  ];
  // Counts of some of them only, such as USE-49's three.
  const SOME = [
    { file: "README.md", words: "adds three triggers on Supabase's sessions and authenticators" },
    { file: "README.md", words: "Without the three USE-49 triggers" },
    { file: "docs/ARCHITECTURE.md", words: "Three triggers make the sign-in service keep the authenticator app's rules (USE-49)" },
    { file: "docs/THREAT_MODEL.md", words: "three triggers on its own tables add the time limit" },
    { file: "docs/THREAT_MODEL.md", words: "three triggers on the sign-in service's sessions and authenticators" },
    { file: "docs/THREAT_MODEL.md", words: "Three triggers on the sign-in service's own tables keep its rules" },
    { file: "docs/THREAT_MODEL.md", words: "three triggers that read the sign-in service's columns" },
  ];
  const FILES = [
    "README.md",
    ...readdirSync(fileURLToPath(new URL("../../docs", import.meta.url)), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".md"))
      .map((file) => `docs/${file}`)
      .sort(),
  ];
  /** The file's text, without the README's upgrade notes. */
  const outsideNotes = (file: string) => {
    const text = read(file);
    const start = text.indexOf("\n## Upgrade notes\n");
    if (start === -1) return text;
    const end = text.indexOf("\n## ", start + 1);
    return text.slice(0, start) + (end === -1 ? "" : text.slice(end));
  };
  // A count in digits may have up to three words before "triggers", as one in
  // words may. Those words hold no number, so "step 3 lists the twelve
  // triggers" is a count of twelve. A number that is part of a name, such as
  // USE-242 or v2.199, or has four digits, as a year does, is no count.
  const NO_NUMBER = String.raw`(?!(?:${NUMBERS.join("|")})\b)[^\s.;:,()\d]+`;
  const COUNTED = new RegExp(
    String.raw`\b(?:${NUMBERS.slice(1).join("|")})\b(?:\s+[^\s.;:,()]+){0,3}?\s+triggers?\b|(?<![\w.-])\d{1,3}(?:\s+${NO_NUMBER}){0,3}?\s+triggers\b`,
    "gi",
  );

  it.each(COUNTS)("gives the check's count in $place", ({ file, words }) => {
    const found = [...outsideNotes(file).matchAll(words)];
    expect(found).toHaveLength(1);
    expect(NUMBERS.indexOf(found[0]?.[1] ?? "")).toBe(listed.length);
  });

  it("gives no other count of triggers outside the upgrade notes than those, and the counts of some of them", () => {
    expect(FILES.filter((file) => file.startsWith("docs/")).length).toBeGreaterThan(2);
    for (const { file, words } of SOME) expect(outsideNotes(file).split(words), `${file}: ${words}`).toHaveLength(2);

    const unplaced = FILES.flatMap((file) => {
      const text = outsideNotes(file);
      const placed = [
        ...COUNTS.filter((place) => place.file === file).flatMap(({ words }) => [...text.matchAll(words)].map((match) => [match.index, match.index + match[0].length])),
        ...SOME.filter((place) => place.file === file).map(({ words }) => [text.indexOf(words), text.indexOf(words) + words.length]),
      ];
      return [...text.matchAll(COUNTED)]
        .filter((match) => !placed.some(([start, end]) => match.index >= start && match.index < end))
        .map((match) => `${file}: …${text.slice(Math.max(0, match.index - 60), match.index + match[0].length + 40)}…`);
    });
    expect(unplaced).toEqual([]);
  });

  it("finds a count in the words that give one", () => {
    const counted = (words: string) => [...words.matchAll(COUNTED)].map(([found]) => found);
    expect(counted("Run the checks again: the eleven triggers, the setting")).toEqual(["eleven triggers"]);
    expect(counted("Twelve of the app's triggers stay")).toEqual(["Twelve of the app's triggers"]);
    expect(counted("it adds one trigger on auth.users")).toEqual(["one trigger"]);
    expect(counted("the check lists 13 triggers")).toEqual(["13 triggers"]);
    expect(counted("the 11 auth triggers")).toEqual(["11 auth triggers"]);
    expect(counted("12 of the app's triggers stay")).toEqual(["12 of the app's triggers"]);
    expect(counted("step 3 lists the twelve triggers")).toEqual(["twelve triggers"]);
    expect(counted("USE-242 adds two triggers")).toEqual(["two triggers"]);
    expect(counted("its notice of 2025 supports customer triggers")).toEqual([]);
    expect(counted("Since USE-242 a trigger on auth.flow_state; the 25 MB trigger")).toEqual([]);
  });
});

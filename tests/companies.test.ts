import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// The threat model's "Companies that receive users' data" and the privacy
// policy at usetuckaway.com/privacy must name the same companies (USE-99).
// The policy is in another repository (tuckaway-site, decision 146), so this
// test cannot read it: it holds the policy's list as published, checks the
// threat model's table against it, and checks that every company the threat
// model names anywhere else is in the table or among those that receive
// nothing. Comparing the table with the published policy is QA's written
// check (README, "Changing the policy pages").

const text = readFileSync(path.join(process.cwd(), "docs", "THREAT_MODEL.md"), "utf8");
const HEADING = "## Companies that receive users' data";

/** The section's text, from its heading to the next `## ` heading. */
function companiesSection(): string {
  const start = text.indexOf(`\n${HEADING}\n`);
  if (start < 0) throw new Error(`The threat model has no heading ${HEADING}.`);
  const end = text.indexOf("\n## ", start + 1);
  return text.slice(start, end < 0 ? undefined : end);
}

/** The first cell of each row of the section's first table, header and rule left out. */
function tableCompanies(section: string): string[] {
  const lines = section.split("\n");
  const first = lines.findIndex((line) => line.startsWith("|"));
  const rows: string[] = [];
  for (const line of lines.slice(first + 2)) {
    if (!line.startsWith("|")) break;
    rows.push(line.split("|")[1].trim());
  }
  return rows;
}

/** The bold names of the list after "These receive no user data:", joined. */
function receiveNothing(section: string): string {
  const start = section.indexOf("These receive no user data:");
  if (start < 0) throw new Error("The section has no list of companies that receive nothing.");
  const end = section.indexOf("\n\n", section.indexOf("\n- ", start));
  return [...section.slice(start, end).matchAll(/^- \*\*([^*]+)\*\*/gm)].map((match) => match[1]).join("; ");
}

/**
 * The privacy policy's "Who else receives your data", in its order, as
 * published (tuckaway-site, USE-99). A company added there is added here and
 * to the threat model's table in the same piece of work.
 */
const POLICY_COMPANIES = [
  "Vercel",
  "Vercel AI Gateway",
  "Supabase",
  "Backblaze",
  "Cloudflare",
  "Resend",
  "Anthropic",
  "Microsoft",
  "Google",
  "Spaceship",
  "Healthchecks.io",
  "Websites",
];

/**
 * Every company the threat model may name, with how to find it, and whether
 * it receives users' data. Vertex AI and Bedrock are matched before Google
 * and Amazon so their mentions are not read as the other company's.
 */
const KNOWN: { name: string; pattern: RegExp; receives: boolean }[] = [
  { name: "Vercel", pattern: /\bVercel\b/, receives: true },
  { name: "Supabase", pattern: /\bSupabase\b/, receives: true },
  // The name only, not "B2" (its storage service): the README's deploy steps
  // are named B1, B2 and so on, and the threat model cites them ("step B8").
  { name: "Backblaze", pattern: /\bBackblaze\b/, receives: true },
  { name: "Cloudflare", pattern: /\b(Cloudflare|Turnstile)\b/, receives: true },
  { name: "Resend", pattern: /\bResend\b/, receives: true },
  { name: "Anthropic", pattern: /\bAnthropic\b/, receives: true },
  { name: "Microsoft", pattern: /\b(Microsoft|Azure)\b/, receives: true },
  { name: "Google", pattern: /\b(Google|Gmail)\b(?! Vertex)/, receives: true },
  { name: "Spaceship", pattern: /\b(Spaceship|Spacemail)\b/, receives: true },
  { name: "Healthchecks.io", pattern: /\bHealthchecks(\.io)?\b/, receives: true },
  { name: "OpenAI", pattern: /\bOpenAI\b/, receives: false },
  { name: "Amazon Bedrock", pattern: /\b(Amazon|Bedrock|AWS)\b/, receives: false },
  { name: "Google Vertex AI", pattern: /\bVertex\b/, receives: false },
  { name: "GitHub", pattern: /\bGitHub\b/, receives: false },
  { name: "Linear", pattern: /\bLinear\b/, receives: false },
];

describe("the threat model's companies that receive users' data", () => {
  const section = companiesSection();
  const companies = tableCompanies(section);
  const nothing = receiveNothing(section);

  it("has one row for each company the privacy policy names, in the policy's order", () => {
    expect(companies).toHaveLength(POLICY_COMPANIES.length);
    POLICY_COMPANIES.forEach((name, index) => expect(companies[index], name).toMatch(new RegExp(`^${name.replace(/\./g, "\\.")}\\b`)));
  });

  it("says for each what it receives and why, with the threats it is under", () => {
    const rows = section.split("\n").filter((line) => line.startsWith("| ") && !line.startsWith("| Company"));
    expect(rows).toHaveLength(POLICY_COMPANIES.length);
    for (const row of rows) {
      const cells = row.split("|").slice(1, -1).map((cell) => cell.trim());
      expect(cells, row).toHaveLength(4);
      for (const cell of cells) expect(cell, row).not.toBe("");
    }
  });

  it("names the companies that receive nothing, as the policy does", () => {
    for (const known of KNOWN.filter((company) => !company.receives)) expect(nothing, known.name).toMatch(known.pattern);
    for (const known of KNOWN.filter((company) => company.receives)) expect(nothing, known.name).not.toMatch(known.pattern);
  });

  it("lists every company the rest of the threat model names, in the table or among those that receive nothing", () => {
    const rest = text.replace(section, "");
    for (const known of KNOWN) {
      if (!known.pattern.test(rest)) continue;
      if (known.receives) expect(companies.some((company) => known.pattern.test(company)), known.name).toBe(true);
      else expect(nothing, known.name).toMatch(known.pattern);
    }
  });

  it("finds a company the table is missing", () => {
    // The check above, on a copy of the table without Resend's row.
    const without = tableCompanies(section.replace(/\n\| Resend \|[^\n]*/, ""));
    const resend = KNOWN.find((company) => company.name === "Resend")!;
    expect(resend.pattern.test(text.replace(section, ""))).toBe(true);
    expect(without.some((company) => resend.pattern.test(company))).toBe(false);
  });

  it("says the policy names exactly these, and that a change to one changes the other", () => {
    expect(section).toContain("The privacy policy at usetuckaway.com/privacy, from the merge of tuckaway-site#4 (USE-99), names exactly these. A change to one changes the other in the same piece of work.");
  });
});

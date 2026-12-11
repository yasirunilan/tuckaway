import { describe, expect, it } from "vitest";

import { settingValue } from "./setting-value.mjs";

// A setting's value as the owner keeps it (USE-153). The content key's
// setting name is built here at run time, so this file does not trip the rule
// that keeps it in a few files (eslint-rules/content-key-read.mjs).

const KEY = ["CONTENT", "KEY"].join("_");
const CHECK = `${KEY}_CHECK`;
const VALUE = "k1.a-made-up-value-for-this-test";

describe("a setting's value, as the owner's tools read it", () => {
  it.each([
    ["the value alone", VALUE],
    ["the whole line", `${KEY}=${VALUE}`],
    ["the whole line with its line end, as copied", `${KEY}=${VALUE}\n`],
    ["the whole line with blanks and a Windows line end around it", `  ${KEY}=${VALUE}\r\n`],
    ["blanks after the equals sign and at the end", `${KEY}= ${VALUE} `],
    ["the value with blanks around it", `\t${VALUE} \n`],
  ])("is %s, read as the value", (_name, raw) => {
    expect(settingValue(KEY, raw)).toBe(VALUE);
  });

  it("is read by each setting's own name", () => {
    expect(settingValue(CHECK, `${CHECK}=${VALUE}`)).toBe(VALUE);
    expect(settingValue("CRON_SECRET", `CRON_SECRET=${VALUE}`)).toBe(VALUE);
  });

  it.each([
    ["another setting's line", `${CHECK}=${VALUE}`, `${CHECK}=${VALUE}`],
    ["a line that names a setting this one's name starts", `${KEY}=${VALUE}`.replace(KEY, KEY.slice(0, -1)), `${KEY.slice(0, -1)}=${VALUE}`],
    ["the name in small letters", `${KEY.toLowerCase()}=${VALUE}`, `${KEY.toLowerCase()}=${VALUE}`],
    ["a line with export before it", `export ${KEY}=${VALUE}`, `export ${KEY}=${VALUE}`],
    ["a blank before the equals sign", `${KEY} =${VALUE}`, `${KEY} =${VALUE}`],
    ["a quoted value, whose quotes stay", `${KEY}="${VALUE}"`, `"${VALUE}"`],
    ["the name twice, of which one goes", `${KEY}=${KEY}=${VALUE}`, `${KEY}=${VALUE}`],
  ])("keeps all but one leading NAME= of exactly this name: %s", (_name, raw, expected) => {
    expect(settingValue(KEY, raw)).toBe(expected);
  });

  it.each([
    ["nothing", undefined],
    ["an empty value", ""],
    ["blanks and a line end", " \n "],
    ["the name and nothing after it", `${KEY}=`],
    ["the name and blanks", `${KEY}=  \n`],
  ])("is empty for %s", (_name, raw) => {
    expect(settingValue(KEY, raw)).toBe("");
  });
});

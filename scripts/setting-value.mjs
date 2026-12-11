// A setting's value as the owner keeps it (USE-153): the value alone, or the
// whole line `NAME=value`, as the key file, an env file and the README's
// offline copies hold it. The owner's tools (content-key.mjs and
// check-live.mjs) take either, so a whole line pasted from a password manager
// is compared, or searched for, as its value. The app's own reader of the
// main key takes the value alone, and refuses a whole line loudly
// (src/lib/crypto/main-key.ts).
//
// Blanks and line ends around the text are dropped, then one leading `NAME=`
// with this exact name and case, then blanks again. Quotes and a leading
// `export` are not read: a value written so is taken as it is, and fails the
// check it is given to.

/**
 * @param {string} name The setting's name, such as SOME_SECRET.
 * @param {string | undefined} raw What the shell holds for it.
 * @returns {string} The value, or "" when there is none.
 */
export function settingValue(name, raw) {
  const text = (raw ?? "").trim();
  return text.startsWith(`${name}=`) ? text.slice(name.length + 1).trim() : text;
}

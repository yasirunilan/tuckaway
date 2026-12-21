// The deployment's two review settings (USE-110, threat 196): the review
// account's address, and the review code that Google Play's reviewers type in
// the code box in place of an emailed code. Read here and nowhere else: a lint
// rule (eslint-rules/review-code-read.mjs) lets only this file name the code's
// setting, and only ./review-code.ts and next.config.ts load this file.
//
// With the code blank the review sign-in is off, whatever the address says.
// With the code set, the address must be one email address and the code
// exactly 24 digits. Anything else stops the build and the start, through
// next.config.ts, so a typing mistake can neither lock the reviewers out
// unnoticed nor open the account with a shorter code. Errors name the setting
// and never its value.
//
// next.config.ts loads this file by relative path before the app is built, so
// it imports nothing from the app but ./sign-in-state, which imports only zod.

import { emailSchema } from "./sign-in-state";

export const REVIEW_EMAIL_SETTING = "REVIEW_ACCOUNT_EMAIL";
const REVIEW_CODE_SETTING = "REVIEW_ACCOUNT_CODE";

/** Digits in the review code: about 80 bits, made by `pnpm review-code:new`. Digits only, because the code box opens a number keyboard. */
export const REVIEW_CODE_LENGTH = 24;

const CODE_SHAPE = new RegExp(`^[0-9]{${REVIEW_CODE_LENGTH}}$`);

export class ReviewSettingError extends Error {
  constructor(setting: string, reason: string) {
    super(`${setting} is not usable: ${reason}. See .env.example.`);
    this.name = "ReviewSettingError";
  }
}

export type ReviewSettings = {
  /** The review account's address, trimmed and in lower case, as the sign-in page sends one. */
  email: string;
  /** The review code: 24 digits. */
  code: string;
};

const blank = (value: string | undefined) => value === undefined || value.trim() === "";

/**
 * The review settings, or null when the code's setting is blank: the review
 * sign-in is then off. Throws ReviewSettingError for anything else that
 * isn't usable: the code set with the address blank or not an email address,
 * or a code that isn't exactly 24 digits after trimming.
 */
export function reviewSettings(env: Readonly<Record<string, string | undefined>>): ReviewSettings | null {
  const code = env[REVIEW_CODE_SETTING];
  if (code === undefined || blank(code)) return null;
  const address = env[REVIEW_EMAIL_SETTING];
  if (blank(address)) throw new ReviewSettingError(REVIEW_EMAIL_SETTING, `it is blank while ${REVIEW_CODE_SETTING} is set; set it to the review account's address`);
  const email = emailSchema.safeParse(address);
  if (!email.success) throw new ReviewSettingError(REVIEW_EMAIL_SETTING, "it must be one email address, like name@example.com");
  const trimmed = code.trim();
  if (!CODE_SHAPE.test(trimmed)) throw new ReviewSettingError(REVIEW_CODE_SETTING, `it must be exactly ${REVIEW_CODE_LENGTH} digits, 0 to 9, as \`pnpm review-code:new\` makes it`);
  return { email: email.data, code: trimmed };
}

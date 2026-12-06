import { DEFAULT_WEEKLY_IMAGE_CAP } from "./limits";

// EXPORT_WEEKLY_IMAGE_CAP: images one account may export in seven UTC days
// (threat 120). Blank means the default; 0 means no images are exported here.
// The number awaits the owner's decision.

export const MAX_WEEKLY_IMAGE_CAP = 1_000_000;
const WHOLE = /^\d{1,7}$/;

/**
 * The cap, or null when the setting is not a whole number from 0 to
 * 1,000,000. A wrong setting exports no images rather than lifting the cap;
 * the caller logs it once, without its value.
 */
export function readWeeklyImageCap(env: Record<string, string | undefined> = process.env): number | null {
  const text = env.EXPORT_WEEKLY_IMAGE_CAP?.trim() ?? "";
  if (text === "") return DEFAULT_WEEKLY_IMAGE_CAP;
  if (!WHOLE.test(text)) return null;
  const value = Number(text);
  return value <= MAX_WEEKLY_IMAGE_CAP ? value : null;
}

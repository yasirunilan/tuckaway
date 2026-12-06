// Made-up text in several scripts, for tests. None of it is taken from a real
// page: each sample is a short list of everyday words repeated in a fixed
// order, so a test knows exactly what it saved.

const WORDS = {
  // Three bytes to a character in UTF-8.
  sinhala: ["පැරණි", "නගරය", "කන්ද", "උඩ", "මාළිගාව", "වතුර", "උයන", "බිත්ති", "චිත්‍ර", "ගමන"],
  // Three bytes to a character, and no spaces between words.
  japanese: ["古い", "城", "山", "庭", "水", "壁", "絵", "旅", "朝", "道"],
  // Two bytes to a character, written right to left.
  arabic: ["مدينة", "قديمة", "جبل", "قصر", "ماء", "حديقة", "جدار", "رسم", "رحلة", "صباح"],
  english: ["old", "city", "hill", "palace", "water", "garden", "wall", "painting", "journey", "morning"],
} as const;

export type SampleScript = keyof typeof WORDS;

/** Made-up text of exactly `length` UTF-16 units in one script. */
export function sampleText(script: SampleScript, length: number): string {
  const words = WORDS[script];
  const space = script === "japanese" ? "" : " ";
  let text = "";
  for (let index = 0; text.length < length; index++) {
    // The order shifts a little on every pass, so the text is not one line repeated.
    text += (text ? space : "") + words[(index + Math.floor(index / words.length)) % words.length];
  }
  // None of these scripts needs a surrogate pair, so a plain cut is safe.
  return text.slice(0, length).trimEnd().padEnd(length, words[0][0]);
}

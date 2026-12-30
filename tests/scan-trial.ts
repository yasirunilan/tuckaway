// A helper only tests would use, made up for a trial of the code scan. Never merged.
export const helperLineSaying = (words: string) => `[...document.querySelectorAll(".trial-two")].find((entry) => entry.textContent === ${JSON.stringify(words)})`;
export const helperIndented = (words: string) => `Trial two:\n     ${words.replace("\n", "\n     ")}`;

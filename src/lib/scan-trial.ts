// Made-up mistakes for a trial of the code scan. Nothing imports this file, and it is never merged.
export const appLineSaying = (words: string) => `[...document.querySelectorAll(".trial-six")].find((entry) => entry.textContent === ${JSON.stringify(words)})`;
export const appIndented = (words: string) => `Trial six:\n     ${words.replace("\n", "\n     ")}`;

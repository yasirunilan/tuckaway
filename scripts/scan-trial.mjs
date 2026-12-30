// Made-up mistakes for a trial of the code scan. Nothing runs this file, and it is never merged.
export const scriptLineSaying = (words) => `[...document.querySelectorAll(".trial-four")].find((entry) => entry.textContent === ${JSON.stringify(words)})`;
export const scriptIndented = (words) => `Trial four:\n     ${words.replace("\n", "\n     ")}`;

// A search log line says that a search happened, how it ended and how long it
// took. It never holds the query, its length, a term, the user's id or an
// error object: a provider error carries the request body, and a database
// error can quote a row. As in the capture logger, every line is rebuilt from
// an allow-list and each value's shape is checked, so a mistake by a caller
// cannot put text into a line.

const CODE = /^[a-z_]{1,40}$/;

const isCode = (value: unknown): value is string => typeof value === "string" && CODE.test(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

const ALLOWED = {
  event: isCode,
  outcome: isCode,
  embed: isCode,
  counted: isCode,
  results: isCount,
  ms: isCount,
} as const;

export type SearchLogFields = {
  event: "search";
  outcome: string;
  /** What became of the meaning half. See `EmbedOutcome`. */
  embed?: string;
  /** Whether the usage counter took the query embedding. Absent when no provider was called. */
  counted?: string;
  /** How many rows were returned. A number, never the rows. */
  results?: number;
  ms?: number;
};

export type SearchLogger = (fields: SearchLogFields) => void;

/** Keep only the allow-listed fields whose values have the expected shape. */
export function safeSearchLogFields(fields: Record<string, unknown>): Record<string, string | number> {
  const safe: Record<string, string | number> = {};
  for (const [name, accepts] of Object.entries(ALLOWED)) {
    const value = fields[name];
    if (accepts(value)) safe[name] = value;
  }
  return safe;
}

export function createSearchLogger(write: (line: string) => void = (line) => console.log(line)): SearchLogger {
  return (fields) => write(JSON.stringify({ source: "search", ...safeSearchLogFields(fields) }));
}

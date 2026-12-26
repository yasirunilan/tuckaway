// Item endpoint logs carry identifiers and outcomes only (threat 24). Every
// line is rebuilt from an allow-list and each value's shape is checked, so a
// title, an address, a note, a signed link, a file path or a database error
// cannot get into a line even if a caller passes one by mistake. The user's
// id is not logged either.

const CODE = /^[a-z_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isCode = (value: unknown): value is string => typeof value === "string" && CODE.test(value);
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isWhole = (value: unknown): value is number => isCount(value) && Number.isSafeInteger(value);

const ALLOWED = {
  event: isCode,
  itemId: isUuid,
  kind: isCode,
  outcome: isCode,
  ms: isCount,
  // Home's asks about its waiting rows (USE-336): how many it asked about, and how many still wait. Counts, never the ids.
  asked: isWhole,
  waiting: isWhole,
} as const;

export type ItemLogFields = {
  event: "detail" | "text" | "image" | "small_image" | "retry" | "analyze" | "delete" | "correct" | "status";
  /** Only for an item that was found: an id from the request is never logged. */
  itemId?: string;
  kind?: string;
  outcome: string;
  ms?: number;
  asked?: number;
  waiting?: number;
};

/** Keep only the allow-listed fields whose values have the expected shape. */
export function safeItemLogFields(fields: Record<string, unknown>): Record<string, string | number> {
  const safe: Record<string, string | number> = {};
  for (const [name, accepts] of Object.entries(ALLOWED)) {
    const value = fields[name];
    if (accepts(value)) safe[name] = value;
  }
  return safe;
}

/** One log line for an item endpoint request. */
export function itemLogLine(fields: ItemLogFields): string {
  return JSON.stringify({ source: "items", ...safeItemLogFields(fields) });
}

// Import endpoint logs carry identifiers, counts and outcomes only (threat
// 24). Every line is rebuilt from an allow-list and each value's shape is
// checked, so a file name, a request body or a database error cannot get
// into a line even if a caller passes one by mistake. File names never reach
// the server in the first place. The user's id is not logged.

const CODE = /^[a-z_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isCode = (value: unknown): value is string => typeof value === "string" && CODE.test(value);
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

const ALLOWED = {
  event: isCode,
  importId: isUuid,
  outcome: isCode,
  pending: isCount,
  ms: isCount,
} as const;

export type ImportLogFields = {
  event: "import_create" | "import_check";
  /** Only for an import that was found or made: an id from the request is never logged. */
  importId?: string;
  outcome: string;
  pending?: number;
  ms?: number;
};

/** Keep only the allow-listed fields whose values have the expected shape. */
export function safeImportLogFields(fields: Record<string, unknown>): Record<string, string | number> {
  const safe: Record<string, string | number> = {};
  for (const [name, accepts] of Object.entries(ALLOWED)) {
    const value = fields[name];
    if (accepts(value)) safe[name] = value;
  }
  return safe;
}

export function importLogLine(fields: ImportLogFields): string {
  return JSON.stringify({ source: "import", ...safeImportLogFields(fields) });
}

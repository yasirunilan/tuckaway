// Capture logs carry identifiers and outcomes only (threat 24). Every line is
// rebuilt from an allow-list and each value's shape is checked, so a link, a
// note, a request body or a database error cannot get into a line even if a
// caller passes one by mistake. The user's id is not logged either.

const CODE = /^[a-z_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isCode = (value: unknown): value is string => typeof value === "string" && CODE.test(value);
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const ALLOWED = {
  event: isCode,
  itemId: isUuid,
  kind: isCode,
  auth: isCode,
  outcome: isCode,
  ms: isCount,
} as const;

export type CaptureLogFields = {
  event: "capture" | "upload_reserve";
  itemId?: string;
  kind?: string;
  auth?: string;
  outcome: string;
  ms?: number;
};

export type CaptureLogger = (fields: CaptureLogFields) => void;

/** Keep only the allow-listed fields whose values have the expected shape. */
export function safeCaptureLogFields(fields: Record<string, unknown>): Record<string, string | number> {
  const safe: Record<string, string | number> = {};
  for (const [name, accepts] of Object.entries(ALLOWED)) {
    const value = fields[name];
    if (accepts(value)) safe[name] = value;
  }
  return safe;
}

export function createCaptureLogger(write: (line: string) => void = (line) => console.log(line)): CaptureLogger {
  return (fields) => write(JSON.stringify({ source: "capture", ...safeCaptureLogFields(fields) }));
}

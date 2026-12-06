// Export endpoint logs carry outcomes and whole-export counts only (threat
// 24). Every line is rebuilt from an allow-list and each value's shape is
// checked, so an item id, a title, a note, an address, a signed link, a file
// path or a database error cannot get into a line even if a caller passes one
// by mistake. Nothing about a single item is logged, and neither is the
// user's id.

const CODE = /^[a-z_]{1,40}$/;

const isCode = (value: unknown): value is string => typeof value === "string" && CODE.test(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const ALLOWED = {
  event: isCode,
  outcome: isCode,
  /** Items in a plan, or rows in an items page. */
  items: isCount,
  /** Images in a plan. */
  images: isCount,
  parts: isCount,
  /** Links made in one batch. */
  linked: isCount,
  ms: isCount,
} as const;

export type ExportLogFields = {
  event: "export_plan" | "export_items" | "export_links";
  outcome: string;
  items?: number;
  images?: number;
  parts?: number;
  linked?: number;
  ms?: number;
};

export function safeExportLogFields(fields: Record<string, unknown>): Record<string, string | number> {
  const safe: Record<string, string | number> = {};
  for (const [name, accepts] of Object.entries(ALLOWED)) {
    const value = fields[name];
    if (accepts(value)) safe[name] = value;
  }
  return safe;
}

export function exportLogLine(fields: ExportLogFields): string {
  return JSON.stringify({ source: "export", ...safeExportLogFields(fields) });
}

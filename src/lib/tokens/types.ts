/** One capture token as the settings page shows it. Never the token, never its hash. */
export type TokenSummary = {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

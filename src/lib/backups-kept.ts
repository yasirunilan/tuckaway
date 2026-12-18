import "server-only";

// Whether this deployment keeps backups (USE-47), for the words on the
// deletion screens: the account deletion's backups line and the item
// confirmation's (docs/DESIGN.md, A7). A deployment that keeps none says
// nothing about backups, which is then true.
//
// It reads only the two backup settings that are not secret, the bucket and
// the age public key, and checks no more than that they are set: the backup
// run itself checks every setting (src/lib/worker/backup/config.ts).

export const B2_BUCKET_SETTING = "BACKUP_B2_BUCKET";
export const AGE_RECIPIENT_SETTING = "BACKUP_AGE_RECIPIENT";

/** How long a copy in a backup can outlast its deletion, in days: up to a day to the next run, 30 days, and B2's own daily rule run (decision 155). */
export const BACKUP_DELETION_DAYS = 35;

export function backupsKept(env: Record<string, string | undefined> = process.env): boolean {
  return (env[B2_BUCKET_SETTING] ?? "").trim() !== "" && (env[AGE_RECIPIENT_SETTING] ?? "").trim() !== "";
}

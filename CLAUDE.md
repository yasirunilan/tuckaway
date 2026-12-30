# Tuckaway

A private, open-source "save it now, find it later" app. Read `README.md` for setup, `docs/ARCHITECTURE.md` for the system design, `docs/THREAT_MODEL.md` for the security position, and `docs/DESIGN.md` for the visual design once it exists.

@AGENTS.md

## How work is run

- Work is tracked in Linear: team "Use Tuck Away", project "Tuckaway", one milestone per phase.
- Every change has a Linear issue with a "Done when" list. Move it to In Progress when starting and Done when merged.
- Work on a branch, open a pull request, and merge it when CI is green and the branch contains the current main. A pull request that changes only tests or documents (nothing in `.github/`, `scripts/` or `supabase/`) may merge without the current main when CI is green at its head; nothing else merges until the run on main after it is green too. If GitHub Actions minutes have run out, CI pauses until they reset; until then a pull request may be merged when QA has run `pnpm check`, `pnpm build`, `pnpm test:built` and `pnpm test:db` (on a fresh local stack) at its head and recorded the results on the issue.
- The team roles are in `.claude/agents/`. The `/team` skill runs an issue through all of them.

## Rules every change must keep

1. Every new table has a non-null `user_id`, row-level security, and cross-account tests in `tests/db/`.
2. The service key is used only by server-side worker code, the two capture-token modules (`src/lib/tokens/manage.ts`, `src/lib/capture/token-context.ts`), the sign-up module (`src/lib/auth/sign-up.ts`), the image-read module (`src/lib/storage/read-own-image.ts`) and the review sign-in module (`src/lib/auth/review-sign-in.ts`), and every call made with it is tied to exactly one user. The sign-up module only creates and confirms the account for the one address a visitor typed, after the sign-up checks pass. The image-read module only downloads one stored file, at a path in the signed-in person's own folder, named by an item their own session has just read. The review sign-in module only asks the sign-in service for a one-time sign-in to the review account, the one account that the deployment's review setting names and the database also marks, and only after the typed address and the review code both match the deployment's settings; it never creates or deletes an account, and writes nothing but that one-time sign-in and the account's count of review sign-ins. Three exceptions, each run by the owner on their own computer or limited to one account at a time: the daily backup reads accounts through the read-only `tuckaway_backup` database role, one account at a time; the restore tool, run by the owner on their own computer, uses the new project's secret key; and `pnpm owner:create`, run by the deployer on their own computer, uses the secret key to create one account at a time.
3. No provider-specific AI code outside `src/lib/ai/`.
4. Fetched pages, uploaded images and AI replies are untrusted input.
5. No secrets, personal data or item content in the repository or in logs.
6. This is an independent implementation. Do not read or copy code, text or assets from other bookmarking or read-later products.
7. No features that read, import or log chat messages.
8. Saved content is stored only sealed with its account's key: no readable content column, no unsealed file and no unscrambled vector. A new content column is a `bytea` `<name>_sealed` with a shape check.

## Commands

```sh
pnpm check      # lint, type check, unit tests
pnpm test:db    # isolation tests; needs `pnpm db:start`
pnpm db:reset   # rebuild the local database from the migrations
pnpm build
```

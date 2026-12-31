// How long each built-app test file took in CI, in whole seconds, for the
// split in tests/built-shards.mjs. From the vitest lines of the built-app
// jobs' logs in run 52703034679, on 30 December 2026. A file that isn't here
// counts as the average of the files that are. CONTRIBUTING.md, "How the
// built-app tests are split", says when to add an entry and when to bring them
// all up to date.

/** @type {Record<string, number>} */
export const builtSeconds = {
  "tests/built/added-above-clear.test.ts": 40,
  "tests/built/added-above-holds.test.ts": 26,
  "tests/built/app-icon.test.ts": 32,
  "tests/built/arrive-motion.test.ts": 48,
  "tests/built/arriving-share.test.ts": 32,
  "tests/built/beside-line.test.ts": 65,
  "tests/built/busy.test.ts": 92,
  "tests/built/check-live-policy.test.ts": 84,
  "tests/built/chrome-start.test.ts": 31,
  "tests/built/content-key.test.ts": 3,
  "tests/built/control-shapes.test.ts": 188,
  "tests/built/dont-analyze-block.test.ts": 48,
  "tests/built/eager-chunks.test.ts": 0,
  "tests/built/field-fit.test.ts": 31,
  "tests/built/floating-save.test.ts": 27,
  "tests/built/frame-cross.test.ts": 14,
  "tests/built/frame-touch.test.ts": 83,
  "tests/built/google.test.ts": 1,
  "tests/built/guide-and-reason.test.ts": 13,
  "tests/built/home-again.test.ts": 40,
  "tests/built/home-return.test.ts": 27,
  "tests/built/image-route.test.ts": 5,
  "tests/built/image-row.test.ts": 11,
  "tests/built/import-cap.test.ts": 2,
  "tests/built/import-minute.test.ts": 1,
  "tests/built/item-live.test.ts": 70,
  "tests/built/item-page.test.ts": 12,
  "tests/built/kept-shares.test.ts": 30,
  "tests/built/late-delete.test.ts": 25,
  "tests/built/live-rows.test.ts": 68,
  "tests/built/local-address.test.ts": 1,
  "tests/built/lost-app.test.ts": 2,
  "tests/built/narrow-rows.test.ts": 15,
  "tests/built/open-tabs.test.ts": 161,
  "tests/built/page-change.test.ts": 189,
  "tests/built/page-policy.test.ts": 59,
  "tests/built/picture-shape.test.ts": 65,
  "tests/built/play-test-notice.test.ts": 3,
  "tests/built/policy-links.test.ts": 1,
  "tests/built/prerender.test.ts": 2,
  "tests/built/press-shows.test.ts": 87,
  "tests/built/pressed-again.test.ts": 177,
  "tests/built/refresh-guard.test.ts": 5,
  "tests/built/review-sign-in.test.ts": 4,
  "tests/built/row-delete.test.ts": 36,
  "tests/built/row-reopen.test.ts": 16,
  "tests/built/rows-grow.test.ts": 82,
  "tests/built/sealed-items.test.ts": 2,
  "tests/built/section-labels.test.ts": 19,
  "tests/built/security-headers.test.ts": 10,
  "tests/built/server-functions.test.ts": 0,
  "tests/built/session-cookie.test.ts": 2,
  "tests/built/share-gate.test.ts": 16,
  "tests/built/share-saved-check.test.ts": 11,
  "tests/built/share-warm-up.test.ts": 7,
  "tests/built/share-worker-update.test.ts": 13,
  // Not from that run: its cases' times on a Mac, until a job's log has it.
  "tests/built/shared-title.test.ts": 80,
  "tests/built/sheet-motion.test.ts": 41,
  "tests/built/sheets-move.test.ts": 125,
  "tests/built/sign-out-empties.test.ts": 132,
  "tests/built/sign-up.test.ts": 7,
  "tests/built/site-tiles.test.ts": 11,
  "tests/built/slow-ai.test.ts": 2,
  "tests/built/small-image.test.ts": 3,
  "tests/built/start-app.test.ts": 8,
  "tests/built/static-files.test.ts": 0,
  "tests/built/static-pages.test.ts": 25,
  "tests/built/try-again-clear.test.ts": 39,
  "tests/built/turned-away.test.ts": 35,
  "tests/built/warm-up.test.ts": 2,
};

// The files that open the parts (tests/built-shards.mjs), one for each part,
// in the parts' order. The rest of a part runs after its file, slowest first.
// A job's first file meets a runner whose local stack has only just started,
// and a check timed in milliseconds can miss then: frame-touch.test.ts, first
// in its job in run 51922821301, took 65.7 ms of a tap's 50. Each file here
// starts the built app and Chrome and has no limit under a second on real
// time: page-change.test.ts holds each change still while it reads it,
// page-policy.test.ts waits seconds, not milliseconds, and
// beside-line.test.ts and section-labels.test.ts measure pages that stand
// still. tests/built-shards.test.ts names them too.
/** @type {string[]} */
export const builtFirst = [
  "tests/built/page-change.test.ts",
  "tests/built/page-policy.test.ts",
  "tests/built/beside-line.test.ts",
  "tests/built/section-labels.test.ts",
];

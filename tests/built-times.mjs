// How long each built-app test file took in CI, in whole seconds, for the
// split in tests/built-shards.mjs. From the vitest lines of the built-app
// jobs' logs in run 51919925607, and for busy.test.ts, which has grown
// since, in run 51930111021, both on 26 December 2026; for
// open-tabs.test.ts and sign-out-empties.test.ts, which have not run there
// yet, from runs on a developer's computer. A file that isn't here counts as
// the average of the files that are. CONTRIBUTING.md, "How the built-app tests
// are split", says when to add an entry and when to bring them all up to date.

/** @type {Record<string, number>} */
export const builtSeconds = {
  "tests/built/added-above-clear.test.ts": 33,
  "tests/built/added-above-holds.test.ts": 22,
  "tests/built/arrive-motion.test.ts": 48,
  "tests/built/busy.test.ts": 93,
  "tests/built/check-live-policy.test.ts": 81,
  "tests/built/content-key.test.ts": 3,
  "tests/built/eager-chunks.test.ts": 0,
  "tests/built/field-fit.test.ts": 32,
  "tests/built/floating-save.test.ts": 25,
  "tests/built/frame-cross.test.ts": 14,
  "tests/built/frame-touch.test.ts": 85,
  "tests/built/google.test.ts": 1,
  "tests/built/home-again.test.ts": 38,
  "tests/built/home-return.test.ts": 18,
  "tests/built/image-route.test.ts": 5,
  "tests/built/import-cap.test.ts": 1,
  "tests/built/import-minute.test.ts": 2,
  "tests/built/live-rows.test.ts": 69,
  "tests/built/lost-app.test.ts": 2,
  "tests/built/open-tabs.test.ts": 220,
  "tests/built/page-change.test.ts": 221,
  "tests/built/page-policy.test.ts": 49,
  "tests/built/play-test-notice.test.ts": 4,
  "tests/built/policy-links.test.ts": 1,
  "tests/built/prerender.test.ts": 2,
  "tests/built/press-shows.test.ts": 84,
  "tests/built/review-sign-in.test.ts": 3,
  "tests/built/rows-grow.test.ts": 59,
  "tests/built/sealed-items.test.ts": 1,
  "tests/built/security-headers.test.ts": 7,
  "tests/built/server-functions.test.ts": 0,
  "tests/built/session-cookie.test.ts": 1,
  "tests/built/share-gate.test.ts": 14,
  "tests/built/sheet-motion.test.ts": 34,
  "tests/built/sheets-move.test.ts": 119,
  "tests/built/sign-out-empties.test.ts": 130,
  "tests/built/sign-up.test.ts": 7,
  "tests/built/small-image.test.ts": 2,
  "tests/built/static-files.test.ts": 0,
  "tests/built/try-again-clear.test.ts": 34,
};

// The files that open the parts (tests/built-shards.mjs): the first opens
// part 1 and the second part 2, before the rest of each part runs slowest
// first. A job's first file meets a runner whose local stack has only just
// started, and a check timed in milliseconds can miss then:
// frame-touch.test.ts, first in its job in run 51922821301, took 65.7 ms of
// a tap's 50. Each file here starts the built app and Chrome and has no
// limit under a second on real time: page-change.test.ts holds each change
// still while it reads it, and page-policy.test.ts waits seconds, not
// milliseconds. tests/built-shards.test.ts names them too.
/** @type {string[]} */
export const builtFirst = ["tests/built/page-change.test.ts", "tests/built/page-policy.test.ts"];

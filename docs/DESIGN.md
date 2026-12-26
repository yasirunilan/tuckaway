# Tuckaway design

Status: 7 December 2026. The design system is set and the sign-in, home, search, item detail and settings screens are designed. Built so far: the authenticator app as a second step at sign-in (USE-49, see [Authenticator app second step (USE-49)](#authenticator-app-second-step-use-49)), the sign-in code changes of USE-31 (see [Sign-in codes that can't be used against you](#sign-in-codes-that-cant-be-used-against-you-use-31)), the export page's wording for images whose files can't be cleaned (USE-58, see [its section](#export-files-that-couldnt-be-cleaned-use-58)), the export page (USE-46), the states for turning "Don't analyze new items" on over waiting items (USE-54, see [its section](#turning-dont-analyze-on-stops-waiting-items-use-54)), sign out everywhere (USE-48, see [Built in USE-48](#built-in-use-48)), deleting an item (USE-45, see [Built in USE-45](#built-in-use-45)), the screenshot import (USE-24) and its big imports that leave room for new saves (USE-56, see [Built in USE-56](#built-in-use-56)), Android share and install (USE-22), "don't analyze" by default (USE-25), the theme, the fonts, the sign-in screens and the top bar (USE-12), home with its add control (USE-18), search on home (USE-20), the item page (USE-21), and the settings page with capture tokens, where "Sign out" now is (USE-17). Where the build differs from this file is listed under [Built in USE-18](#built-in-use-18), [Built in USE-21](#built-in-use-21) and [Built in USE-17](#built-in-use-17).

**Chosen direction: Quiet Paper, refined** (USE-296, the owner's choice of 25 December 2026). It keeps Quiet Paper's palette and fonts, and is built in parts, one issue at a time. Until a part is built, the app is Quiet Paper as the sections below describe it. See [Quiet Paper, refined (USE-296)](#quiet-paper-refined-use-296). Quiet Paper itself was the team default on the designer's recommendation, in December 2026.

Also built: big screenshot imports that leave room in the day for new saves, with the owner told it may take days (USE-56), see [Big imports leave room for new saves (USE-56)](#big-imports-leave-room-for-new-saves-use-56) and [Built in USE-56](#built-in-use-56); items held at the daily AI limit resuming when room returns, with the pause's time given "at the latest" (USE-69), see [Built in USE-69](#built-in-use-69); and correcting an item's title and tags (USE-50), not yet checked on the owner's phone, see [Correcting an item's title and tags (USE-50)](#correcting-an-items-title-and-tags-use-50).

Built in USE-57 (PR #89) and reviewed by the designer on 8 December 2026 at f1bed33: the built screen matches [Where a link led (USE-57)](#where-a-link-led-use-57).

Built in USE-61 (PR #91) and reviewed by the designer on 8 December 2026 at 513f327: "Analyze this" on a ready item that was not analyzed, and Settings line 2 pointing to it, see [Analyze this (USE-61)](#analyze-this-use-61).

The logo, chosen by the owner on 9 December 2026, is in the app's icons and favicon (USE-73), see [Logo (USE-73)](#logo-use-73).

"Continue with Google" on the sign-in page and its three notices are designed for USE-119 (9 December 2026), see [Continue with Google (USE-119)](#continue-with-google-use-119). They replace the old rule of no social sign-in button.

The state for an item whose saved text won't open is designed for USE-136 (11 December 2026): it says "This item can't be shown". See [This item can't be read (USE-136)](#this-item-cant-be-read-use-136).

The image allowance (USE-166) is designed (17 December 2026), see [Image allowance (USE-166)](#image-allowance-use-166).

Designed overnight on 19 December 2026, while the owner was asleep; the owner may revisit it: what an image row shows with small copies of saved images (USE-115), see [Small copies of saved images (USE-115)](#small-copies-of-saved-images-use-115).

Links to the privacy policy and the terms on the sign-in email step and at the foot of Settings (USE-169, 18 December 2026), see [Policy links (USE-169)](#policy-links-use-169).

Home's empty state is the guide to the ways to save, with what is sent to an AI provider above them, and `/guide` shows it again from Settings (USE-107, built 18 December 2026), see [First screen: ways to save (USE-107)](#first-screen-ways-to-save-use-107).

Designed overnight on 19 December 2026, while the owner was asleep; the owner may revisit it: the one-time invitation on home to join the Play closed test in two steps, the test's Google Group and then Google Play, shown on Android only (USE-174), see [Play test invitation (USE-174)](#play-test-invitation-use-174).

Designed and built on 20 December 2026: an item whose reading failed looks saved, with no `danger` and no error icon; its page says why in fixed words and shows "Try again" only when another try could work; the import page counts such images as "Not read" (USE-207), see [A link whose page can't be read (USE-207)](#a-link-whose-page-cant-be-read-use-207).

Designed on 21 December 2026: a swipe on a row on home or in search results reveals a red "Delete", which opens the item page's confirmation; keyboard, screen reader and switch users reach the same Delete right after each row's link, and a desktop shows it under the pointer (USE-214), see [Delete from a row (USE-214)](#delete-from-a-row-use-214).

Designed on 22 December 2026 and built in USE-162's pull request 1, with the words the owner approved word for word on 26 December 2026: when the sign-in service can't refresh a session, because its refresh allowance is used up or it can't be reached, people stay signed in and are told that Tuckaway is busy (USE-162). A page opened meanwhile shows a busy page at its own address, with "Try again" and "Sign out", and a press on an open page gets a busy line in its own place. A save waits, or stays on screen. The other places' busy words come with USE-226. See [Tuckaway is busy (USE-162)](#tuckaway-is-busy-use-162).

Designed on 22 December 2026, with the words awaiting the owner's approval on USE-221: "Lost your authenticator app?" no longer sends anyone to the README. It tells the person to email this Tuckaway's contact address from their account's own address, and what happens next, as the README's "Requests about an account" says (USE-118). See [5. A lost phone](#5-a-lost-phone).

Designed on 22 December 2026 and built in USE-226, with the words the owner approved word for word on 22 December 2026: while Tuckaway is busy, Settings, the item page, the Play test invitation, account deletion, the export's count, starting an import and reading its setting say so in their own places, and thumbnails load again once it isn't (USE-226), see [Tuckaway is busy in the other places (USE-226)](#tuckaway-is-busy-in-the-other-places-use-226).

## How to use this file

- Designs are made in Google Stitch. Stitch output is a reference for layout and style only.
- The app is built with the project's own components and Tailwind theme, from the tokens and measurements in this file. Do not paste generated code.
- Where a Stitch render and this file disagree, this file wins. Known differences are listed under [Stitch drift](#stitch-drift).

## Stitch project

| | |
|---|---|
| Project | Tuckaway |
| Project id | `8161054487235058509` |
| Open | https://stitch.withgoogle.com/projects/8161054487235058509 |
| Design system asset | `assets/4595f6a55dc0424684e8fa9b875c9cdd` (Quiet Paper, refined; USE-296, 25 December 2026) |
| Earlier design system | `assets/fbe5982c3dd2450caaac5a2e03c44165` (Quiet Paper), for the screens below that were drawn with it |
| Look A's boards (USE-308) | In this project, titled "A - …", one board per state with light and dark side by side. Ids under [A11. In Stitch](#a11-in-stitch) |
| USE-296's study | Project `13475683181058887039`, https://stitch.withgoogle.com/projects/13475683181058887039: the screens the owner chose from, kept as they were. See A11 |

Screens, all at mobile width and light theme unless marked otherwise:

| Screen title in Stitch | Screen id | Issue |
|---|---|---|
| Sign in - Email | `9b1b38602bf24edd8e259de01d4dbb0c` | USE-12 |
| Sign in - Code | `d77bce3428b24068bfbe4b93bed3c46f` | USE-12 |
| Sign in - Code error | `3557b2e3dfbc46dca3fd668088e9edd5` | USE-12 |
| Home - Empty | `09de1437764c4553a75906ad69fa7dc8` | USE-18 |
| Home - Loaded | `96cfbcb58e72478e92ee498a0c3feb58` | USE-18 |
| Home - Add sheet | `13936089dbe54129b9fcb74bb37ef266` | USE-18 |
| Home - Add sheet, image chosen | `a731dcd735bb471b80e2e55ff422025c` | USE-18 |
| Settings - Tokens list | `af048a31df0949fb82f4bdcd1a3d4ebe` | USE-17 |
| Settings - Tokens empty | `ff2325c922ff41bc931d477f2dad530d` | USE-17 |
| Settings - Create token sheet | `99f7ca6b200d4f3aa51a5373f8fcb234` | USE-17 |
| Settings - Token reveal | `f5c31fb60f804ee885e0d58c5ebb8dd7` | USE-17 |
| Settings - Leave without copying | `f78b68a79d214d468caee05f6a697610` | USE-17 |
| Settings - Revoke confirm | `406aad6fb1814dfcb34152ad6b48fd17` | USE-17 |
| Settings - Sign out everywhere, idle | `2ff1e955bce84d1686ed81ebc3e82a9b` | USE-48 |
| Settings - Sign out everywhere confirm | `d12f1ac1bb2c428c8abda4990cd5e403` | USE-48 |
| Settings - Sign out everywhere failed | `d02d09a022ff42748c55249233c4cbb4` | USE-48 |
| Settings - Sign out everywhere, working, dark | `06338ad7a8964facbb79e6da3f8448a2` | USE-48 (dark theme) |
| Sign in - Signed out everywhere | `eac10d28b538432cb8b9ffd2daa5a08d` | USE-48 |
| Sign in - Session ended on another device | `96d0c2f2871a4196ac0c0e92377bf345` | USE-48 |
| Settings - Sign out everywhere in the account row (variant, not taken) | `5fb0ac4fb04440c59b14d7503fff5bac` | USE-48 (variant, not taken) |
| Search - Box empty | `39a5933ddec14954adf641c3a71db111` | USE-20 |
| Search - Results | `426c884cc5dc4f4c9aef0ecf64c2f497` | USE-20 |
| Search - Best 50 | `dbffe11cb4984596a83d353eb9e6bf84` | USE-20 |
| Search - No matches | `94fb184381e74cbebbae3dee130c3d58` | USE-20 |
| Search - Error | `2acf6d3083e64261ae15927ec0d5c72d` | USE-20 |
| Tuckaway Home (first Quiet Paper sample) | `670ded29c8694636885eba62bf606805` | superseded by Home - Loaded |
| Item - Link, ready | `94b830390fbf4f38aefdfcbe982eccd6` | USE-21 |
| Item - Image, ready | `1db62250170e4fc38c9b832149d62bd6` | USE-21 |
| Item - Link, failed | `2f80f949f6814d26995817131b83b2ab` | USE-21 |
| Share - Saved, link | `3f0967571d6a43e685c5f66ec9eaa9be` | USE-22 |
| Share - Not saved, offline | `d7494263c9d244baa2d6f8acfaa134bd` | USE-22 |
| Share - Signed out | `d3d5407f3fa5436e90516619def190e5` | USE-22 |
| Settings - Privacy and install | `61cf7aed30e348a5b283651203ec649f` | USE-25 and USE-22 |
| Home - Add sheet, don't analyze by default | `265949af1c554b1885654b79e719363d` | USE-25 |
| Import - Start | `458b6dcb8ef54957bf6e7098c9df4fd4` | USE-24 |
| Import - Running | `18efe66a32524bb49993c247604a10c4` | USE-24 |
| Import - Paused, connection lost | `7e5f2e0b344a4f7d889232203a9983a2` | USE-24 |
| Import - Finished with failures | `718767d01ae84e39be4f82e4c964cafd` | USE-24 |
| Import - Interrupted import found | `f7d42c1564e7498a9f0e0837327af628` | USE-24 |
| Import - Continue last import | `60b8e23308b64600968b6ca9a1e3bcf3` | USE-24 |
| Home - Importing, folded | `750be76106c842d48e383caa3dedb1d3` | USE-24 (taken) |
| Home - Importing, every row (not taken) | `8355dbf45a3445debcdc3901dfe43341` | USE-24 (variant, not taken) |
| Home - Reading paused, daily limit | `8477625730cb4e4387a0f5b44a45455a` | USE-38 |
| Import - Reading paused | `3273f6e66e154ab58ce4c345c89c421c` | USE-38 |
| Item - Link, ready, Delete at the end | `b183f38824934935a44c492b4bd95ca7` | USE-45 |
| Item - Delete confirm | `1208bff4c1374f45950efbb47730784c` | USE-45 |
| Item - Delete failed | `37d9e0d3eded495483d81fc519333401` | USE-45 |
| Item - Delete confirm, pending, dark | `865595a659b641139ade0dd9e775f52e` | USE-45 (dark theme) |
| Home - After delete | `6deabbcc0ea14828ba6889dfb0cd4058` | USE-45 |
| Home - Row delete button (variant, not taken) | `272fd076815648c1bce268796fddbe72` | USE-45 (variant, not taken) |
| Settings - Export section | `8134330d74494daab980d61ff16957cf` | USE-46 |
| Export - Ready, 5 parts | `2bc85c92c7a04c359e95af2625d38732` | USE-46 |
| Export - Building part 2 of 5 | `e01e8758881e42cfb86cd7e546f5fb03` | USE-46 |
| Export - Part 2 of 5 ready to save | `e1a9e01cd2e1429b8f327fe0e1b7a2d6` | USE-46 |
| Export - Part 2 saved, next part | `ae63f6bcd8c84c238f3a04f6641442fc` | USE-46 |
| Export - Finished, 4 images missing | `4af91acbd29743d7bcf41d37deab4089` | USE-46 |
| Export - Weekly image limit | `642a39fda0b04ed48361cc133b5ef2af` | USE-46 |
| Export - Leave confirm | `43711c5042cf4b649ca39be27fe6d6df` | USE-46 |
| Export - Stopped, account changed | `86ea60bc57b74c62a86426fc4366b457` | USE-46 |
| Export - Building part 2 of 5, dark | `71dd00a0e23a4c649b6a61f1bbd331c2` | USE-46 (dark theme) |
| Export - Ready, one part, desktop | `75523d08d5c6403dbe09829c21ddaa5d` | USE-46 (desktop, 1280px) |
| Settings - New items, covers waiting items | `63ed902e811549c6b8dd5e6969d1a3ee` | USE-54 |
| Item - Image, not analyzed | `21dce4e8579f4439b39bbc230e87d24b` | USE-54 |
| Import - Running, analysis stopped | `d37fee154549472586609852d8e813aa` | USE-54 |
| Export - Part 2 of 5 ready, 3 couldn't download, 2 can't be exported | `84e2aecf8939416a8707cdab77308e16` | USE-58 |
| Export - Finished, 5 images not included | `1ce696bb74ec4112b9c3dd27311952c8` | USE-58 |
| Sign in - Code, 10 digits, wait 30 minutes | `1d740fc0910b44f6b3b21971d4fe05d0` | USE-31 |
| Sign in - Code, service busy | `efb63a850d8d4f2cb370243d2da2b4dd` | USE-31 |
| Sign in - Code, service busy, dark | `df4a143dcde84f81bb959ca8024507b3` | USE-31 (dark theme) |
| Sign in - Code, short wait (variant, not taken) | `fd2dec61c5a843fa9d2f38dc70fbb182` | USE-31 (variant, not taken) |
| Sign in - App code | `a8c7dd0cbf5340f7ae262719573055d8` | USE-49 |
| Sign in - App code, lost authenticator app open | `cc48f45c005e427686024a418071d8c4` | USE-49 |
| Sign in - App code, timed out | `4d668450413c4444bf42667367dd81d8` | USE-49 |
| Sign in - App code, service busy, dark | `25ac4ad99a6d4a7fa51f4690343244a9` | USE-49 (dark theme) |
| Settings - Sign-in, authenticator app off | `ecdd0c7ee702493c985eed704d2a8747` | USE-49 |
| Settings - Sign-in, authenticator app on, just turned on | `f12fb2178852453d91ef721748e53749` | USE-49 |
| Settings - Turn on authenticator app, sign in again first | `c90eadc8c7914ceeb7185886a78a5d8a` | USE-49 |
| Settings - Add to authenticator app, phone | `0901bbf66b134ecb9c248cfb6a4d1406` | USE-49 (taken) |
| Settings - Add to authenticator app, QR first (variant, not taken) | `26789cd186f44c3c8b1cbd22aee1d93f` | USE-49 (variant, not taken) |
| Settings - Add to authenticator app, desktop | `dd2b8a1cf5ce460abedf8e5b7ab0bf2b` | USE-49 (desktop, 1280px) |
| Settings - Enter the code from your app, wrong code | `335e97088e9d4c1a839154e4edc97066` | USE-49 |
| Settings - Turn off authenticator app | `b85b31b77c264080a7379428205fb6c9` | USE-49 |
| Import - Chosen, may take several days | `b17db21707f54cd29e42816b4acd6642` | USE-56 |
| Import - Finished, reading, may take about 2 days | `3067e40278cb428b966b4f73e7e5e998` | USE-56 |
| Import - Reading paused for imports | `4f80363784914f1b9a840383ab0d9b83` | USE-56 |
| Home - Imports paused, other saves still read | `9f1513be4baa4f59bbd4d66f3e0f7fb6` | USE-56 |
| Home - Imports paused, dark | `c4642cab6e7e44eab6de2701c91dbb84` | USE-56 (dark theme) |
| Home - Imports paused, estimate in line 2 (variant, not taken) | `57ee208d73f846d0b3f95ad1ebe77524` | USE-56 (variant, not taken) |
| Item - Link, ready, edited | `20bbf516de554ba980760dde46fa990b` | USE-50 |
| Item - Edit title and tags | `cc859a53d5eb4a2291ff29322fef4ce2` | USE-50 |
| Item - Edit title and tags, errors | `8098844e764c4264b2df6830579cd779` | USE-50 |
| Item - Edit title and tags, couldn't save, dark | `a94464b04e21423693b04fa9b3811d7d` | USE-50 (dark theme) |
| Item - Link, not analyzed, your title and tags | `54ca06edba344dcf8f3c307250cd3d5d` | USE-50 |
| Item - Edit at the end of the page (variant, not taken) | `e153d1df43d545e5b339f6f2ed35cd59` | USE-50 (variant, not taken) |
| Item - Edit title and tags, more than 20 tags | `6201b5cfbfa245d8bbcd0dc4923c0361` | USE-50 |
| Sign in - Email, security check showing | `0fc613f461474ca18178763763c58864` | USE-103 |
| Home - Play test invitation, two steps | `fa32d26bb3e64793b1a3284c033b56b8` | USE-174 (taken; earlier words) |
| Home - Play test invitation, two steps, group opened | `223455cce7df4843b14d508d93cc0543` | USE-174 (earlier words) |
| Home - Play test invitation, two links, after Become a tester | `40e4ec7b408f423880818bf216ef4779` | USE-174 (final words) |
| Home - Play test invitation, two steps, dark | `7484b152213e4ee59ddeb2335715da8c` | USE-174 (dark theme; earlier words) |
| Home - Play test invitation, closed | `5df574ea822c41b9954aa323fdc88e20` | USE-174 |
| Home - Play test invitation, under a reading notice | `0394b769c61b4cbdb4dd78ac9f481c6d` | USE-174 (the order with other notices only) |
| Home - Play test invitation, two steps, after Become a tester | `3123d9d5f5194cfd9421681f01c68100` | USE-174 (superseded by "two links, after Become a tester") |
| Home - Play test invitation | `07ec7dfb4e0f42daa56f68ffa0647bee` | USE-174 (one link, superseded) |
| Home - Play test invitation, opened | `b5b0c6d3894f42f09f11c9d614c16259` | USE-174 (one link, superseded) |
| Home - Play test invitation, dark (B) | `b65a8074a0774928a4507ba07fe12c91` | USE-174 (one link, dark theme, superseded) |
| Home - Play test invitation at the end of the list (variant, not taken) | `458d90b4da624df6b9cb8258f5be2dbc` | USE-174 (variant, not taken) |
| Tuckaway is busy | `873bf0686402401fa6615f91b34c65c5` | USE-162 (the busy page, variant A, taken) |
| Tuckaway is busy, dark | `4b7db530339848bab006a015e9d5f866` | USE-162 (dark theme) |
| You're still signed in | `93dae14675b748ffb23d4dddf694ba08` | USE-162 (variant B, not taken) |
| Share - Tuckaway is busy | `6bd33d2c8adf48a4935475bb00dfce63` | USE-162 (the busy page at a share address) |
| Share - Saving, Tuckaway is busy | `0d5445995c8643039b0f06ffbfee73a8` | USE-162 |
| Home - Show more, Tuckaway is busy | `7e3015201c0d4d2da74b7d2b24248d92` | USE-162 |
| Search - Tuckaway is busy | `73580e4b13c1451cac8cb314c43ee332` | USE-162 |
| Home - Add sheet, Tuckaway is busy | `3ba42fda84df4144922b6ad02af6f77a` | USE-162 |
| Settings - Sign out everywhere, Tuckaway is busy | `5d79db9083924632b4fd9ba4e904dedf` | USE-226 |
| Item - Image, Tuckaway is busy | `c999411b0c744dbd836385e1f15357eb` | USE-226 |
| Home - Made again, back at the place (C) (USE-193) | `44072a2b7fb6421dae0441202c0bd841` | USE-193 (the row opened, at its place, with focus) |
| Home - Made again, back from Settings (USE-193) | `0b2a8a0abc3b48f28218bf3bf3a7c8b2` | USE-193 (back from Settings: the top of home, focus on "Settings") |

Housekeeping in the Stitch project, for whoever next opens it:

- `list_screens` lags by hours. A new screen can be fetched by id at once but is not listed until later.
- Screens that can be deleted: the Workbench samples `20306c51f3a14d888a72f645780cf04e` and `50c904885d154b1e98f227ece0d3adbd`, the Soft Shelf samples `53b77819502b4464bbcd8a766e938571` and `5c87a3d7b1d742289d750e8b03529df2`, and the stray photo `b9208aca5fc54fdd90f3b66f52fd9897`.
- One "Home - Empty" generation timed out before a retry succeeded. A second copy may appear in the project later.
- The first generation of "Item - Link, ready" timed out on 5 December 2026; a copy may appear later and can be deleted. "Item - Image, ready" also left a stand-alone picture screen (`892994f3a4934915826adb84f6dc6a7d`) that is not a design.
- Two earlier generations of "Settings - Create token sheet" timed out on 5 December 2026 before a third succeeded. One or two extra copies may appear in the project later and can be deleted.
- The first generation of the import paused screen, titled "Import - Finished, reading paused", timed out on 6 December 2026. If it appears later it can be deleted; "Import - Reading paused" is the one to use.
- Two generations of "Item - Link, failed, trying again paused" (USE-54) timed out on 6 December 2026 and returned no id. If one or both appear later, keep one and add it to the table above; the state is specified in words under [USE-54](#turning-dont-analyze-on-stops-waiting-items-use-54) either way. "Item - Image, not analyzed" also left a stand-alone picture screen (`7ea8ff9fecdc49d5b1c50bb19d6fa243`) that is not a design.
- The first generation of "Export - Part 2 of 5 ready, 3 couldn't download, 2 can't be exported" (USE-58) timed out on 7 December 2026 and returned no id. The screen in the table above was then made as a variant of "Export - Part 2 of 5 ready to save", which is unchanged. If a second screen with the USE-58 title appears later, it can be deleted; `84e2aecf8939416a8707cdab77308e16` is the one to use.
- Three generations of "Sign in - Code, service busy" (USE-31) timed out on 7 December 2026 and returned no id; the one in the table above was then made as a variant of "Sign in - Code, 10 digits, wait 30 minutes". Up to three more screens with that title may appear later and can be deleted.
- Five USE-49 generations timed out on 7 December 2026 and returned no id: "Sign in - App code" three times, "Settings - Sign-in, authenticator app off" once and "Settings - Enter the code from your app, wrong code" once. The screens in the table above were then made as variants of existing screens. Copies with those titles may appear later and can be deleted; the ids in the table are the ones to use. Two older USE-49 screens can be deleted too: `7764aea3848748c39b96efbb61596ba6` ("Settings - Sign-in, authenticator app off") and `9dfc94f42e3d461fbbc7659b91a6087b` ("Sign in - App code, timed out") have older words, and were edited into the screens in the table.
- USE-57, 8 December 2026: a variant of "Item - Link, ready, edited" (its description says it holds the two-part link block, with the edited line removed) and a generation titled "Item - Link, ready, led elsewhere" (timed out) both returned no screen id. "Item - Link, ready, edited" itself is unchanged. When either appears in the list, check it by eye against [Where a link led (USE-57)](#where-a-link-led-use-57), keep one, add it to the table above as "Item - Link, ready, led elsewhere", and delete the other.
- Three USE-50 generations timed out on 7 December 2026 and returned no id: "Item - Edit title and tags" (a first try, from a prompt), "Item - Image, not analyzed, your title and tags" and "Item - Edit title and tags, desktop". The sheet in the table above was then made as a variant of "Item - Delete confirm", and the not-analyzed state as a link instead of an image. If screens with those three titles appear later: the sheet copy can be deleted (`cc859a53d5eb4a2291ff29322fef4ce2` is the one to use); the image and desktop ones may be kept and added to the table if they match [the USE-50 section](#correcting-an-items-title-and-tags-use-50), which specifies both in words either way.
- USE-174, 19 December 2026: four tries timed out and returned no id. Two were the dark invitation, as an edit titled "Home - Play test invitation, dark" and as a colour-scheme variant; a third try succeeded, titled "Home - Play test invitation, dark (B)". Two were the two-link invitation with the final words, titled "Home - Play test invitation, two links" and "…, two links (B)". Copies with those titles may appear later and can be deleted; the ids in the table are the ones to use. None of the eleven USE-174 screens was in `list_screens` on 19 December 2026; each opens by its id.
- USE-162, 22 December 2026:
  - An edit makes a new screen, so fourteen earlier USE-162 screens can be deleted. Each has the same title as the one in the table, and older words:
    - `bdcbd47baa184f71a8d7ea23a6705147` ("Home - Show more, Tuckaway is busy") draws two "Try again" buttons.
    - `2dc606ac7c6e45ab910d9696291a9b7d` ("Home - Show more, Tuckaway is busy").
    - `17717bd0bbe041599a57cc4b62f35c2f`, `6dbdcf8334454a9ca6b41972a09816c4` and `6eedccb51c03412dbb0d75d616872cc6` ("Share - Tuckaway is busy"). The last has no status line.
    - `e348a1d6a6354543bc01b5b2448201cb` and `40cb9176b6074dfea4998af23e3f7dbb` ("Share - Saving, Tuckaway is busy").
    - `b8fdc5353de44915b7b2e4259e23caa5` and `b1999c91746b4e9287abe214dd089c32` ("Tuckaway is busy"), and `6858ed0baea149d582fc84afc63bfbb7` and `5ecc12d907e0434a82886ff6d6acd2c1` ("Tuckaway is busy, dark"). None has "Sign out".
    - `60e37f758d54430e83477c3309b1433c` and `d9c3a9829e0d4285ad711e2ab6d27529` ("Home - Add sheet, Tuckaway is busy").
    - `ce13ca7b6d8342c6b816b40c610f2f80` ("Search - Tuckaway is busy").
  - Two tries returned no id: a colour-scheme variant of "Tuckaway is busy", which failed with a dropped connection, and a first edit of "Share - Tuckaway is busy", which timed out. Copies of either may appear later and can be deleted; the ids in the table are the ones to use.
  - The connector can't rename a screen, so these titles stay as Stitch made them.
- USE-193, 22 December 2026:
  - `ecd7a6faf47643f79dcd5b816c0e77f7` ("Home - Made again, back at the place (USE-193)") can be deleted. It puts the thumbnails on the left, cuts titles off, tints the focused row and adds a bottom bar that Tuckaway doesn't have. The screen in the table is the one to use.
  - Eight tries returned no id. Five timed out: generations titled "Home - Made again, reading (USE-193)", "Home - Made again, couldn't read on (USE-193)" and "Home - Made again, back at the place (USE-193)" twice, and a variant titled "Home - Made again, back at the place (B) (USE-193)". Three more ended without an id: a generation and an edit of "Home - Loaded", both titled "Home - Made again, back at the place (USE-193)", and a variant of the screen above. Copies with those titles may appear later and can be deleted. "Home - Loaded" is unchanged.

## Quiet Paper, refined (USE-296)

*Designer, 25 December 2026, for USE-308.* The owner chose direction A, **Quiet Paper, refined, with the motion changes**, at about 02:57 UTC on 25 December 2026 (USE-296, Linear comment 0625ce24). B ("Label shelf"), C ("Ink index") and "today's look with only the motion changes" were not taken: see [Directions considered](#directions-considered). The study behind it is in the five "Design study" comments on USE-296. A is the study's ranked improvements 1 to 13 and 17.

The product owner split A into the build issues USE-309 to USE-324 (comment e82418af on USE-296). Every one of them is blocked by USE-308, which writes A into this section and into the Stitch design system.

**How to read this section.**
* It is the target for those build issues. Each part names the issue that builds it ([A9. Build issues](#a9-build-issues)).
* Until a part is built, the rest of this file describes what is built, and stays true. Built so far:
  * moments 2 and 3, a press that shows at once, and S5 (USE-309);
  * moment 1, S1 and S4: pages fade in, with no white flash in dark (USE-310);
  * the add sheet's movement and the switch's (USE-311);
  * moments 6, 8, 9 and 14, and S2: rows, pictures and notices fade in (USE-312);
  * S3: a tapped item opens at once with its title (USE-313);
  * moments 4 and 5 for every other sheet (USE-332);
  * moment 15: a waiting row on home fills in by itself (USE-336).
* When a part lands, its build issue moves the values from here into the sections they belong to, such as [Components](#components) or [Home (USE-18)](#home-use-18). It then marks the part here "Built in USE-nnn".
* Where this section and another disagree about a part that isn't built yet, this section is the plan and the other is the app.

The owner's choice keeps accessibility as it is: TalkBack, large text, focus, contrast and reduced motion, Android first ([A7. Accessibility](#a7-accessibility)).

### A1. What changes and what stays

**Changes.**
1. Motion that confirms each tap, and page changes that fade (A6). USE-309 to USE-312, USE-318. A tapped item opens at once with its title (S3, and A5's first frame). USE-313.
2. Labels in sentence case instead of 12px capitals, larger titles and headings, and serif section headings in Settings (A2, A3). USE-314.
3. One family of shapes and sizes: 10px corners, pills for the search box and the Save button, a handle on the sheet, and nothing tappable under 48px (A2, A3). USE-320.
4. A site tile, the site's first letter on a soft square, instead of a grey box with a link icon, and 64px pictures (A3). USE-323.
5. Home in date groups instead of one "Recent" list (A4). USE-319. This needs new words (A8).
6. The app icon tile beside the wordmark in the top bar and above the sign-in form, and a gear before "Settings" (A3, A5). USE-315.
7. Single screens (A5):
   * the item page's title, buttons and tags (USE-321);
   * a block around each "Don't analyze" switch: in the add sheet, at the top of Settings and on the import page (USE-322);
   * a tinted block for the AI note on the empty home, and the ways to save as steps (USE-316);
   * an icon on search's reason line (USE-317);
   * a check in a tinted circle when a share is saved, on a status line of one height (USE-325).

**Stays.**
* The palette in [Colour](#colour), light and dark, and every contrast figure there. Two colours are added (A2).
* Newsreader, Geist and Geist Mono. No new font.
* Flat: no cards, no shadows, no gradients, no blur.
* Every word in the app, except the names of the date groups and a heading for "Don't analyze new items", both approved by the owner (A8).
* The floating Save button's height, 3.5rem, and its place, 1rem from the bottom and right edges. USE-184's padding and the checks of USE-258 and USE-297 therefore hold as written.
* Every focus, announcement and keep-clear rule in this file. Motion never changes where focus goes.
* The search box at the top of home, the whole row as the link, status in words plus an icon, and capture in two taps.
* The share page, the add sheet and the import page, apart from the tokens, labels, sizes, tiles and motion that every page takes, the "Don't analyze" block (USE-322) and the share page's status line (USE-325).

### A2. Tokens

**Colour, added.** Built with the first issue that uses each one: `accent-tint` with USE-312 (moment 6), now built, and `tile` with USE-323.

| Token | Use | Light | Dark |
|---|---|---|---|
| `tile` | A link's site tile (USE-323) | `#EDE6DA` | `#2E2924` |
| `accent-tint` | Tag chips (USE-321); the AI note block on the empty home (USE-316); the first moment of a row that has just arrived (USE-312); the circle behind the share page's "Saved" check (USE-325) | `#E4EEE9` | `#24352F` |

In dark, `tile` and `sunken` are the same colour. A link's tile and an image's placeholder then differ by what is in them, a letter or the image icon. That is enough, because neither one is a status.

**Contrast of the new pairs.** Computed by script with the WCAG 2.x formula, as in USE-296's part 3. Text needs 4.5 to 1. Borders, the focus ring and other parts of controls need 3 to 1.

| Pair | Light | Dark | Where |
|---|---|---|---|
| `muted` on `tile` | 4.82 | 5.53 | The site tile's letter, which is 24px (large text), and its fallback icon |
| `foreground` on `accent-tint` | 14.43 | 10.71 | Tag chip text; the AI note's line 1; a row's title while its tint shows |
| `muted` on `accent-tint` | 5.04 | 4.96 | The AI note's line 2; a row's metadata while its tint shows |
| `accent` on `accent-tint` | 6.32 | 6.77 | The AI note's links and icon; the focus ring on a link inside the note; the share page's check (USE-325, which needs 3 to 1) |
| `pending` on `accent-tint` | 6.01 | 6.75 | "Reading this page…" on a row while its tint shows |
| `danger` on `accent-tint` | 6.17 | 6.60 | An error line on a row while its tint shows |
| `foreground` on `sunken` | 14.55 | 11.93 | The "Don't analyze" block's label; a pressed row's or button's text (moments 2 and 3) |
| `muted` on `sunken` | 5.08 | 5.53 | The block's helper lines; a pressed row's metadata |
| `accent` on `sunken` | 6.37 | 7.54 | The switch's track when on, inside the block; a pressed outlined or text button's label |
| `pending` on `sunken` | 6.06 | 7.52 | A pressed row that is still being read |
| `danger` on `sunken` | 6.22 | 7.35 | A pressed outlined danger button's label |
| `border-strong` on `sunken` (not text) | 3.21 | 3.81 | The switch's track when off, inside the block |
| `on-accent` on `accent-hover` | 9.45 | 10.06 | A pressed primary button and the pressed Save pill (moment 3) |
| `border-strong` on `background` (not text) | 3.53 | 4.73 | The sheet's handle. It is decoration, so it needs none, but it meets 3 to 1 |
| The logo mark `#FAF7F2` on its tile `#2F5D50` | 7.01 | 7.01 | The top bar and sign-in (USE-315) |
| The logo tile `#2F5D50` on `background` (not text) | 7.01 | 2.38 | The tile's edge. A logo has no contrast requirement (WCAG 1.4.3 and 1.4.11), and the mark is read against its own tile. The app icon stays green in dark, as [Logo (USE-73)](#logo-use-73) says |

Every text in a tinted row stays above 4.5 to 1 for the whole of its fade: the tint fades straight to `background`, so the contrast moves steadily from one end's figure to the other's.

**Type.** Build issue: USE-314.

| Style | Today | Refined | Use |
|---|---|---|---|
| `heading` | Newsreader 22px, line height 1.3 | Newsreader **24px** (1.5rem), weight 500, line height **1.25** | Page and sheet headings, the item page's title, empty states |
| `title` | Newsreader 17px | Newsreader **18px** (1.125rem), weight 500, line height 1.3 | Item titles in rows |
| `label` | Geist 14px, weight 500, line height 1.4 | Unchanged | It now also sets every section label (A3), in sentence case |
| `section` (new) | – | Newsreader 20px (1.25rem), weight 500, line height 1.3 | Settings' section headings only |
| `caps` | Geist 12px, uppercase, 0.06em | **Retired** | Every use becomes `label` or `section` (A3) |

`display`, `wordmark`, `body`, `body-sm`, `meta` and `code` don't change.

**Shape.** Build issue: USE-320.

| Token | Today | Refined | Where |
|---|---|---|---|
| `--radius-control` | 6px | **10px** | Everything that uses it today (fields, buttons, thumbnails), and the site tile, the "Don't analyze" block, the AI note block and the skeleton square |
| `--radius-sheet` | 12px | **20px** | The sheet's top corners and the desktop dialog's corners |
| Pill | – | `rounded-full` | The search box, the floating Save button, tag chips and the sheet's handle. The switch is fully rounded already |

Rows and dividers stay square. A part that this file gives its own radius keeps it, such as the progress bar and "Continue with Google".

**Sizes.** Build issue: USE-320, except the row and its picture, which USE-323 builds.

| What | Today | Refined |
|---|---|---|
| Search box | 3.25rem field, 6px corners | **3.5rem pill** |
| Floating Save button | 3.5rem, 6px corners | 3.5rem **pill**. Same height and place |
| Fields; primary and danger buttons | 3.25rem | 3.25rem, 10px corners |
| Outlined and outlined danger buttons | 48px | **3.25rem** |
| Outlined button inside a row | 44px | **3rem** |
| Text buttons, including the top bar's actions | At least 44px | At least **3rem** tall and **48px** wide. The pressed fill reaches **8px** past the label and icon on each side, without moving them |
| Icon buttons: the sheet's and the full-size view's close, search's clear, the edit sheet's tag crosses | 44px square | **48px** square |
| Item row (USE-323) | 14px top and bottom padding, 56px picture | **16px** padding, **64px** picture |
| Switch row | At least 56px | Unchanged |

**Nothing tappable is under 48px**, except a link inside a sentence, as today (WCAG 2.5.8 exempts inline links). Heights in rem grow with the text size, as today. Icons, pictures, tiles, the logo mark and the switch stay in px.

**Motion.** The lengths and two curves of USE-296's part 4, with the sheet's length as two tokens, one for opening and one for closing, and the saved row's own length. Each build issue adds the ones it uses.

| Token | Value | Use |
|---|---|---|
| `motion-fast` | 100ms | Presses, colour changes, messages fading in, rows replacing loading bars, and every reduced-motion fade |
| `motion-base` | 180ms | A page arriving, pictures, the switch, a swiped row settling |
| `motion-sheet-in` | 240ms | A sheet or the desktop dialog opening |
| `motion-sheet-out` | 180ms | A sheet or the desktop dialog closing |
| `motion-saved` | 600ms | A row's tint when it has just arrived (moment 6). The one change longer than 240ms, and it moves nothing |
| `ease-arrive` | `cubic-bezier(0.2, 0, 0, 1)` | Things arriving: fast start, gentle stop |
| `ease-leave` | `cubic-bezier(0.3, 0, 1, 1)` | Things leaving: gentle start, fast exit. Leaving is always shorter than arriving |

**Theme changes for `src/app/globals.css`.** These are additions and changes to the block under [Theme for `src/app/globals.css`](#theme-for-srcappglobalscss), each added by the issue that first uses it. Tailwind v4 syntax: check the names against the installed version.

```css
:root {
  color-scheme: light dark;
  --tile: #ede6da;
  --accent-tint: #e4eee9;
  --motion-fast: 100ms;
  --motion-base: 180ms;
  --motion-sheet-in: 240ms;
  --motion-sheet-out: 180ms;
  --motion-saved: 600ms;
}

@media (prefers-color-scheme: dark) {
  :root {
    --tile: #2e2924;
    --accent-tint: #24352f;
  }
}

@theme inline {
  --color-tile: var(--tile);
  --color-accent-tint: var(--accent-tint);

  --text-heading: 1.5rem;
  --text-heading--line-height: 1.25;
  --text-title: 1.125rem;
  --text-section: 1.25rem;
  --text-section--line-height: 1.3;
  /* --text-caps goes once nothing uses it. */

  --radius-control: 10px;
  --radius-sheet: 20px;

  --ease-arrive: cubic-bezier(0.2, 0, 0, 1);
  --ease-leave: cubic-bezier(0.3, 0, 1, 1);
}
```

`color-scheme` changes how the browser draws anything the app leaves unstyled. USE-310 adds it and checks that no control changes because of it.

### A3. Components

**Each part, its build issue, and what reduced motion shows.** Reduced motion means Android's "Remove animations", read as `prefers-reduced-motion: reduce`.

| Part | Built in | With reduced motion |
|---|---|---|
| Row press (moment 2) | Built in USE-309 | The same: it is colour only |
| Button press, the Save pill's included (moment 3) | Built in USE-309 | The colour only. Nothing shrinks |
| Page change (moment 1) | USE-310 | An instant swap, as today |
| The sheet's slide and the scrim (moments 4 and 5) | Built in USE-311, for the add sheet, and in USE-332, for every other sheet | The sheet and scrim fade over 100ms, with no slide |
| The sheet's 20px corners and grab handle | USE-320 | Nothing moves: the handle is still |
| The switch (moment 12) | Built in USE-311 | The thumb and the colour change at once |
| Loading rows (moment 9) | USE-312 | Still bars, and rows at once |
| A row arriving (moment 6) | USE-312 | The same tint fade, because it moves nothing |
| Pictures fading in (moment 8) | USE-312 | They show at once |
| Messages fading in (moment 14) | USE-312 | They show at once |
| Pictures at 64px, and the site tile | USE-323 | Nothing moves: a tile is there from the first paint |
| The tag chip | USE-321 | Nothing moves |
| The Save pill's shape | USE-320 | Nothing moves; its press is as above |
| The top bar's logo mark and gear | USE-315 | Nothing moves |
| A swiped row settling (moment 13) | USE-318 | It follows the finger, then goes to where it settles at once |
| Labels and headings | USE-314 | Nothing moves |

**Top bar** (USE-315).
* The wordmark link, "Tuckaway, home", gets the logo mark before the word.
  * The mark is the app icon tile from [Logo (USE-73)](#logo-use-73): `docs/design/logo/icon.svg`, a `#FAF7F2` mark on a `#2F5D50` tile, green in both themes, as the launcher icon is.
  * It is 32px square, one of the grid's whole-pixel sizes (16, 32 and 48), so its edges stay sharp, and sits 10px before the wordmark, centred on the word's line. Its size is in px, so it doesn't grow with the text. The tile's own margin is its clear space.
  * It is an inline SVG shipped with the app, `aria-hidden`, with no text of its own. The link's name stays "Tuckaway, home".
  * The link's focus ring goes around the mark and the word together, whole, at 200% text too (USE-273's rule).
* Home's "Settings" gets a 20px outline gear before the word, 8px apart, in `muted` like the word. "Back" doesn't change.
  * The gear is `aria-hidden`, and the button's name stays "Settings".
  * It is a new icon, drawn in the app's outline style (1.5px strokes on the 20px grid, as the other icons) and shipped with the app. It stays 20px at every text size.
  * The button stays at least 48px tall and wide. The gear makes it 28px wider, so the action wraps a little sooner (see the bar's rules below).
* The hairline below the bar stays. A's render 01 draws none.
* The bar's other rules stay:
  * it is 56px tall;
  * at least 12px separates the wordmark from the action;
  * the action moves to its own line when the two don't fit, as at 320px with 200% text.
* On an out-of-date page the bar keeps the wordmark with its mark.

**Search box** (USE-320).
* A 3.5rem (56px) pill: `surface` fill, 1px `border-strong` border, fully rounded.
* The magnifier is 20px, in `muted`, 16px from the left edge. The text starts 48px from the left edge, as today.
* Once the box holds text, a clear button shows: 48px square (was 44px), 4px inside the right edge, with a 20px cross. The text stops 52px from the right edge.
* When focused it has the 2px `accent` border, and the text doesn't move (USE-75's rule).
* At 200% text the pill grows taller with its text and stays a pill. The icons and the spaces kept for them stay in px.
* On home's first load it is stood in for by a 3.5rem `sunken` pill.

**Item row.**
* 16px top and bottom padding (was 14px), and 16px side padding, as today (USE-323).
* Hairlines between rows stop 16px short of each edge on a phone. From 768px they stop at the row's own 12px padding, so they line up with the text. There is no hairline above a list's first row or below its last (USE-320).
* The title is in `title`, now 18px (USE-314).
* On the right, 12px from the text, a 64px square with 10px corners (was 56px with 6px corners) (USE-323):
  * an image: its small copy (USE-115) or the placeholder, as today;
  * a link: its site tile (below);
  * a note: nothing, as today.
* With a picture or a tile the row is 96px tall at the default text size (was 84px). A note row is at least 64px, as today.
* The small copy is about 400px on its longest side. On a 3× screen the 64px box takes 192 device pixels, so a very tall screenshot cropped to the square can look slightly soft. This is accepted.
* Pressed: moment 2. Built in USE-309.

**Site tile** (new; links only; USE-323).
* A 64px square with 10px corners and a `tile` fill.
* In its centre, one character in Newsreader 24px, weight 500, `muted`, line height 1. It is worked out from the saved address, never from the title or anything fetched:
  1. Take the host that the row's metadata shows (`siteName`: the host as the address parser prints it, in ASCII and lower case, without a leading "www.").
  2. If there is no host, show the fallback.
  3. If the host's first label starts with "xn--", show the fallback. That is a name with letters outside a to z, held in its encoded form, whose first letter would be "X" for every such site.
  4. If the host's first character is a letter from a to z, show it as a capital, A to Z. If it is a digit, show the digit.
  5. Anything else, such as the "[" of an IPv6 address or a "-", shows the fallback.
* So only one of 36 fixed characters is ever drawn, in an element of its own. Nothing from the address can change the text around the tile, its direction or its size.
* The **fallback** is the same tile with a 20px globe icon in `muted`: a new outline icon, drawn in the app's own style (a circle, one meridian and the equator) and shipped with the app. It is not the link icon, so no tile looks like a picture that failed.
* Examples, all made up:

| Saved address | Host shown | Tile |
|---|---|---|
| `https://news.example/today` | news.example | N |
| `https://www.garden.example/roses` | garden.example | G |
| `https://WWW.Garden.Example/` | garden.example | G |
| `https://www.www.example/` | www.example | W |
| `https://3d-prints.example/` | 3d-prints.example | 3 |
| `https://192.0.2.7/notes` | 192.0.2.7 | 1 |
| `https://bücher.example/` | xn--bcher-kva.example | Fallback |
| `https://[2001:db8::1]/` | [2001:db8::1] | Fallback |
| An address the parser can't read | None | Fallback |

* It is decoration: `aria-hidden`, because the site's name is already in the row's metadata, read once. It is text, not a picture, so nothing is loaded for it from anywhere.
* It shows from the moment a link is saved, in every status (pending, ready, failed, not analyzed), because the host is known at once. Status stays in words.
* It shows wherever a link's row has a picture box: home's list, in its date groups (USE-319) and before them; "Saved in this visit"; search results; and the share page's saved row. Not on the item page, where a link shows no picture; not in the edit sheet; not on the import page.
* Link thumbnails are not built. If they are built later, the tile is their placeholder, and their USE-148 cover uses `tile`, not `sunken`.

**Thumbnail placeholder** (images; USE-323). 64px square, 10px corners, `sunken`, with the 20px image icon in `muted`. The USE-148 cover, the pause circle (USE-166) and the other rules stay. The share page's 56px preview of a shared image becomes 64px with 10px corners too.

**Labels** (the `caps` style goes; USE-314).
* Every 12px capital label becomes `label` (Geist 14px, weight 500) in `muted`, sentence case, with no letter spacing.
* The words don't change. The markup already holds them in sentence case, and only CSS turns them into capitals.
* The hairline under a label goes. What follows starts 8px below the label, and blocks keep the space they have between them.
* Each label stays the element it is, such as an `h2`.
* This covers:
  * home: "Recent" until USE-319 replaces it with the date groups (A4), and "Saved in this visit";
  * search: the count line ("3 matches", "Searching…", "Best 50 matches");
  * the item page: "Your note", "Summary", "Tags", "Text from the page" and "Text in the image";
  * the share page: "What was shared", whose block keeps its hairlines above and below;
  * the import page's failure lists;
  * the delete-account page's labels.

**Settings section headings** (USE-314; po111 took the serif for Settings, comment cea23986 on USE-296).
* Settings' section headings, including the install section's, take the new `section` style: Newsreader 20px, weight 500, `foreground`, sentence case. Each stays an `h2`.
* Why not `label`: Settings' paragraphs are `body-sm`, 15px, in `muted`. A 14px label in `muted` would be smaller than the text it heads. USE-296's improvement 3 allowed 14 to 28px, and A's render 09 draws these headings in the serif.
* A 1px `border` hairline sits above each section except the first, 40px below the previous section's content. The heading sits 24px below the hairline, and the section's content starts 16px below the heading.
* There is no hairline under a heading.
* The first section sits 24px below the page heading, with no hairline above it. Once USE-322 is built, its heading is "What's sent to an AI provider", the owner's words (A8), in place of "New items", and the "Don't analyze new items" block sits under it (A5).
* Side padding stays as today: 16px on a phone, none from 768px.

**Buttons** (USE-320; presses built in USE-309).
* Primary, outlined, danger and outlined danger buttons have 10px corners (was 6px).
* Heights are as in A2: 3.25rem for each of these, 3rem for an outlined button inside a row, and at least 3rem for a text button.
* A text button's pressed fill reaches 8px past its label and icon on each side, without moving them.
* The pressed state is moment 3 in A6. Hover keeps its colours and fades in and out over 100ms, as a press does, except on "Continue with Google". Disabled and busy stay as they are. Built in USE-309: **Press** under [Components](#components).
* "Continue with Google" grows with the outlined button to 3.25rem. It keeps its 4px corners, which are Google's rectangular shape ([Continue with Google (USE-119)](#continue-with-google-use-119)).
* **Two buttons side by side stack when they don't fit.** The only pair A adds is on the item page (A5).

**Save button** (floating; the pill in USE-320, the press built in USE-309). Fully rounded. Its height, padding, icon, place and keep-clear rules stay. Pressed: moment 3.
* From 768px, the Save button in the top bar is a full pill too. It grows from 44px to 3rem tall, as every control does, and keeps its 16px side padding, 20px plus icon and `body-sm` label. The bar's 56px minimum height holds it.

**Sheet** (shape and handle in USE-320; motion built in USE-311, for the add sheet, and in USE-332, for every other sheet). Every sheet moves the same way ([Spacing, shape and motion](#spacing-shape-and-motion)).
* The top corners are 20px (was 12px). The desktop dialog's corners are 20px too.
* A handle: 32 by 4px, fully rounded, in `border-strong`, centred, 12px from the top edge. The header row starts 16px below it, so the sheet's top padding becomes 32px (was 20px).
* The handle shows only on a sheet that a tap on the scrim closes.
  * A sheet that can't be dismissed that way has no handle and keeps 20px top padding. Examples are the token reveal, and a confirmation while it works.
  * The desktop dialog has no handle.
* The handle is decoration: `aria-hidden`, and not a control. Dragging the sheet is not designed ([A10](#a10-open-points) point 7). The close button, Escape and a tap on the scrim close it, as today.
* The fill stays `background`, with its 1px `border` top line. A's render 03 draws the sheet white.
* Motion: moments 4 and 5 in A6.

**Switch** (built in USE-311). Its sizes and colours stay. The thumb slides and the track's colour cross-fades (moment 12). Its 52 by 32px stays fixed at every text size.

**"Don't analyze" block** (new; USE-322). Every "Don't analyze" switch row sits on a block. There are three: in the add sheet, in Settings ("Don't analyze new items") and on the import page.
* The switch row sits on a `sunken` block with 10px corners and 16px padding on every side.
* The block is the switch row: the whole block is the touch target, as the row is today. The label, the switch and the helper lines keep their places and styles inside the padding.
* There is no pressed fill, because the switch's own slide shows the press.
* The focus ring is the usual 2px `accent` outline with a 2px offset. It goes where today's goes, which is now around the block.
* For contrast on `sunken`, see A2. Each block's place and states are in A5: the add sheet, Settings and the import page.

**Tag chip** (new; USE-321).
* On the item page each tag is a pill:
  * at least 2rem tall, with 12px side padding;
  * `accent-tint` fill, fully rounded, no border;
  * text in `label` size, weight 400, `foreground`;
  * 8px between chips, across and down.
* They are words, not controls. They are not links or buttons, not in the tab order, have no hover or pressed state, keep the default cursor, and do nothing when tapped, which is what tags do on this page today.
* In the markup they are a list, as today, so a screen reader says how many there are, and each chip reads as its tag. Each tag is a text node.
* A long tag wraps inside its chip, which grows taller. Each tag sets its own reading direction. At 200% text the chips grow with their text and wrap onto new lines.
* A's render draws the chip text in `accent`. The spec uses `foreground`, because in this app `accent` text means a link or a button.
* The edit sheet's tags (USE-50) are a different part. Each has a remove cross, so they are controls, not chips. They keep their look, with 10px corners and 48px crosses.
* po111 chose the chips in USE-321. When USE-321 lands, it changes the two lines that say tags are never styled as controls (in [Accessibility checks](#accessibility-checks) and the item page's tags) to: "Tags are words, not controls: no accent colour, no border, no hover or pressed state, not in the tab order, and nothing happens on a tap."

**Skeleton row.** A 64px `sunken` square with 10px corners (was 56px) (USE-323). The bars are as today. Moment 9 adds a moving band (USE-312). The stand-in for the first date group's label is in A4 (USE-319).

### A4. Home in date groups

Build issue: USE-319. The owner approved the words in this part on 25 December 2026 (A8).

**The groups.** In place of the one "Recent" list, home's rows are grouped by the day they were saved, newest first:

1. "Today".
2. "Yesterday".
3. "Earlier this week": from this week's Monday to the day before yesterday.
4. Then one group per calendar month, named by the month: "December". A month in an earlier year adds the year: "December 2025".

* A group with no rows doesn't show. On a Monday or a Tuesday there is no "Earlier this week".
* When the week started in the month before, "Earlier this week" still holds those days, and that month's group starts after them. On Wednesday 2 December, Monday 30 November is under "Earlier this week" and "November" starts at Sunday 29 November.
* Days, weeks and months are in the device's time zone, which the row times use too.
* The names are written out in a fixed list, as the short month names are in `src/lib/items/time.ts`, so the server's words match the browser's.
* The groups never change the order of the rows. They only put labels between them.

**Layout.**
* Each group's label is an `h2` in `label`, `muted` (A3).
* The first label sits 16px below the search box, or below a notice or the deleted line, where "Recent" sits today. Each later label sits 24px below the last row of the group before it. A group's first row starts 8px below its label.
* Each group is its own list (`ul`), named by its label (`aria-labelledby`). TalkBack's heading navigation then jumps between groups and says how many rows each one has.
* Hairlines go between the rows of a group, never between a label and its rows.
* The import row (USE-161) stays the first row, above the first label, in a list of its own and in no group. It stands for work going on now, not for a day.
* The notices above the list stay above everything, as today. These are the paused notice, the image allowance, the Play test invitation and the deleted line.
* At 320px with 200% text a label wraps onto a second line. Nothing is cut off.

**Loading, errors and the other states.**
* On home's first load, a `sunken` bar 64px wide and 10px tall stands in for the first label, 16px below the search box's stand-in and 8px above the six skeleton rows.
* "Couldn't load your items", the out-of-date notice, an empty library (the guide) and offline are as today. Only a list with rows has groups.
* Rows inside a group keep every state they have today: pending with "Reading this page…", failed, not analyzed, uploading, and the image allowance's pause.

**"Show more".**
* It brings in the next page as today. Rows that belong to the last group continue it. Rows that don't start new groups below it. A label never repeats.
* "Show more", its "Loading…", its failures and their lines stay at the end of the list, as today.

**When the groups change.**
* Home works out the groups each time it draws its list:
  * on load and on a reload;
  * when it reads its first page again after Back (USE-154), or keeps its rows from "Show more" (USE-193), which then shows the same groups as before unless the day has changed;
  * when a save adds a row.
* Never on the 30-second tick of the row times, so a label never changes while the person is looking at it.
* A row added at the top goes into "Today". That may be a row saved here (USE-172) or one saved elsewhere (USE-154). If there is no "Today" group yet, its label appears with the row. That is a change of height above the focused control, and USE-297's rule applies to the label and the row together.
* A page left open past midnight keeps its labels until home next draws its list, while the row times keep ticking. A row saved before midnight can then read "5 hours ago" under "Today". This is accepted: both were true when they were drawn, and the next draw puts them right.
* After the device's time zone changes, home keeps the zone it was drawn in, for its labels and its row times, until it next draws its list. This is the midnight rule again (arch207, 25 December 2026).

**At the first paint.**
* The groups must be right in the first paint, and never rearranged after it.
* Today the server draws row times in UTC, and the browser swaps in its own time zone once it starts. Only a date can change then, and it changes in place.
* A group can't work that way. Moving a label to another row after the first paint moves the page under the person, and can move a row that has focus.
* The architect's answer (arch207, comment b46832ec on USE-319): a cookie that holds only the device's time zone, so the server draws the groups right in the first paint. The owner chose it on 25 December 2026 (comment f7e78f3e on USE-319). The cookie is USE-330 and the privacy page's words are USE-329. Both come before USE-319.
* With no usable cookie, which happens once per browser (for example the first home after the cookie ships, or the first after "Continue with Google", as arch207's reply de99d283 says), the server draws the first-load skeleton above in place of the list: the `sunken` label bar and six rows. The browser then draws the groups. No other state is needed.

**Row times inside the groups.**
* Row times keep their words, and their steps by time passed.
* One rule stops a time from contradicting its label: a row says "Yesterday" only in the "Yesterday" group. po111 accepted it as existing words (comment cea23986), so it isn't an owner question.
  * An item between 24 and 48 hours old that falls under "Earlier this week" says "2 days ago" instead. For example, one saved at 20:00 on Monday and seen at 08:00 on Wednesday.
  * The words already exist: today's pattern gives "3 days ago".
* Rows in "Today" are all less than 24 hours old, so their times always agree with the label. A row in "Yesterday" that is less than 24 hours old says, for example, "9 hours ago", which is also true.
* Search results and "Saved in this visit" aren't grouped, and keep today's times.

**Search and other lists.**
* Search keeps its ranked list and its count line. Clearing the box brings back the grouped list exactly as it was.
* "Saved in this visit", shown when the list couldn't load, stays one list with its label.
* Focus on a Back follows USE-192's rule, unchanged. The labels are not focusable.
* A large library makes many month groups, each drawn only when "Show more" reaches it. Nothing is counted per group, so no label says how many items its group holds.

Wherever this file says "Recent" or "the recent list", it means home's list, grouped once USE-319 is built.

### A5. Screen by screen

The screens are in Stitch ([A11](#a11-in-stitch)). Where a screen and this section differ, this section wins.

**Home.**
* The top bar with its tile and gear (USE-315), the search pill (USE-320), and the rows with their tiles and 64px pictures (USE-323).
* The date groups (A4, USE-319). "Recent" goes.
* "Show more" as a 3.25rem outlined button, and the Save button as a pill (USE-320).

**Empty home: the guide** (USE-316; [First screen: ways to save (USE-107)](#first-screen-ways-to-save-use-107)). The same on home and on `/guide`.
* The AI note sits on an `accent-tint` block, with 10px corners and 16px padding.
  * Its 16px icon is in `accent`.
  * Line 1 stays an `h3` (an `h2` on `/guide`), in `label` weight 500, `foreground`. A's render 02 leaves line 1 out; it stays.
  * Line 2 stays in `body-sm`, `muted`. Its links stay `accent` and underlined.
  * The block sits 20px below the paragraph, as the note does today, and the ways start 24px below it.
  * This replaces "No box and no colour" in the guide's section 3.
* **Each way is a step of its own.** The three rows keep their order, words, icons and hairlines (above the first, between them and below the last). Each row's top and bottom padding grows from 16px to **20px**, and its icon from 20px to **22px**, so each step stands apart. The text column keeps its 12px gap from the icon. The buttons are 3.25rem outlined, with 10px corners (USE-320).
* When the text column would be narrower than 200px, the icon moves above the heading, as today.
* **Not measured:** whether row 1's button still fits the first screen at 390×844 with the block and the taller rows. It did without them. USE-316 checks it. If it doesn't fit, the rows' padding goes back to 16px first, then the block's padding drops to 12px.

**Add sheet.**
* The sheet with its handle (A3).
* Fields and the Save button with 10px corners. A's render draws Save as a pill; it isn't one.
* The "Don't analyze" switch row sits in its block (A3), where the row is today: 16px below "Choose an image" or the picture, with Save 16px below the block. The label, the helper line and the switch keep their places inside it, and the helper line wraps inside the block at 320px with 200% text.
* While "Saving…" shows, the block is `aria-disabled` with its switch and does nothing, as the row is today.

**Search** (USE-317).
* The pill, and the count line as a label (A3).
* **The reason line** ("Found in your note", "Similar in meaning") gets a 16px magnifier, the app's search icon, in `muted`, before its words, 6px apart. The icon sits on the first line of the words, centred on it, and the words wrap beside it, not under it.
  * The same icon for every reason. The words say which reason it is.
  * The line moves 4px below the metadata line (was 2px).
  * Its words and their colour, `muted`, stay, so its contrast is today's: 5.6 to 1 in light and 6.9 in dark.
  * The icon is `aria-hidden`. TalkBack reads the line once, as today.
* Results stay one ranked list, with no groups.

**Item page** (USE-321, with the title's size from USE-314).
* The title is an `h1` in `heading`, now 24px, `foreground`. It is the largest and darkest thing on the page.
* The link block:
  * "Open link" (primary) and "Copy link" sit side by side, 16px under the address. "Copy link" becomes an outlined button, 3.25rem. Each takes half the column, 12px apart.
  * They stack, with "Copy link" full width 12px below a full-width "Open link", when either button's widest label doesn't fit its half on one line. For the first that is "Open link" with its icon, or the host that USE-57 puts on it. For the second it is "Couldn't copy". So the layout never changes when "Copy link" reads "Copied" or "Couldn't copy".
  * At 320px with 200% text they stack.
  * USE-57's second part keeps its outlined "Open" and "Copy address", now 3.25rem.
* A link shows no picture. A's render 05 draws a large one, which the app doesn't have.
* The section labels are in `label` (A3). Tags are chips (A3).
* The image block's picture gets 10px corners and fades in (moment 8, USE-312).
* Heights:
  * "View full size", "Show full address", "Check now" and the other text buttons are at least 48px tall;
  * "Show all" and "Delete item" are 3.25rem.
* Pending, failed and not-analyzed items keep their blocks and order, as today.

**Item page, first frame** (USE-313, S3). What the item page draws at a tap on a row on home or in search, before the server answers. Boards: "A - Item page, first frame" (A11).
* **The check passed.** dev207 checked the empty frame on a production build (comment dc039c9d on USE-313). One empty frame serves every row. Asking for it costs two requests, reads no item and counts nothing. A tap with the frame already in the tab showed the loading shape 2 to 5 ms after the tap. The router keeps a frame for 5 minutes by itself. The first frame still works for the whole visit; whether by a longer keep or by asking again is arch207's choice.
* **Parts.** The top bar with "Back", as today. Then the title, then the loading shape. Nothing else comes early: no metadata words, no "Edit title and tags", no status block, no picture box and no link block.
* **The title** is the loaded page's title, in the same place, style and accessible name: the `h1` in `heading`, `foreground`, 24px below the top bar, with the hidden kind word before it ("Link: ", "Note: ", "Image: "). It wraps whole and long words break. It is never cut to two lines as on the row, and never `muted`, even for a waiting item.
* **Its words** are those the loaded page's heading would show, worked out from the row this tab drew for the same account and item, as [Header](#header)'s "Title when the item has none" says:
  * the item's own title, the AI's or the owner's, whole;
  * a link with no title: its host, written as the link block writes it, never the address the row showed;
  * a note with no title: "Note", never the note's words; an image with no title: "Image";
  * an item that can't be read: "This item can't be shown" (USE-136).
  * A waiting row's "Reading this page…" is its status line, not its title, and doesn't come early.
  * When the tab can't work out these words exactly as the page will, the first frame draws today's 70% title bar in the title's place. It never guesses. Two cases: a host it can't read from the row, and a title longer than the row's 300 characters, which the row cut and the tab doesn't hold whole.
* **The loading shape under the title.** The metadata bar, `sunken`, 40% wide and 10px tall, centred in a box one `meta` line tall, 8px below the title, where the metadata line will be. 32px below it a bar 100% wide, and 10px below that one 60% wide, both 14px tall. Moment 9's band crosses the bars only, never the title, and the title never fades.
* **Every other way in** (a reload, an address typed or opened from elsewhere, the share page's row, the browser's Forward) draws today's loading state, with the title bar.
* **A tap before the empty frame has arrived,** such as the first of a visit, opens at today's moment, when the server's first part arrives. That part then draws the title over the loading shape, as the first frame does, not the title bar. Every tap once the frame is in the tab has the first frame at the tap, more than 5 minutes into a visit too.
* **TalkBack and focus.** The tab's title stays "Saved item · Tuckaway". The new page is announced once, never twice: by its heading, which for an item is its kind word and its title, or by the tab's title. During a page change (moment 1) it is usually the heading. The hidden "Loading this item…" stays, and focus doesn't move to the title. The first frame's title takes no focus (it has no `tabindex`). `aria-busy` is on the bars only, never on the title.
* **When the server answers:**
  * the same title: the loaded page's own title takes the first frame's place, drawn the same, so nothing flickers or moves and it isn't read again. The rest replaces the bars with moment 9's 100ms fade, or at once with reduced motion;
  * a different title (edited elsewhere, given by the AI since home drew the row, or a host replaced by a title): the words change in place, at once, in the same frame as the rest arrives. No fade, no highlight, no notice and no announcement. The title's top doesn't move; what's below starts where the new title ends;
  * TalkBack's cursor on the first frame's title is treated as a cursor on today's loading state is: the loaded page's title replaces it, and the cursor isn't kept on it. Keeping one title across the answer would leave a title for every other answer to clear, such as an account change, so it waits for QA to find TalkBack losing its place in practice;
  * gone, never existed, or not this account's: "Page not found" replaces everything at once, as today. Couldn't load: "Couldn't load this item" replaces the title and the bars with a 100ms fade, as home's error replaces its bars (moment 9), or at once with reduced motion. Can't be read now: "This item can't be shown". Signed out, or the tab out of date: as today.
* **The page change** (moment 1) fades in the first frame, title included. The answer never restarts, holds up or cuts short the change. An answer that comes before the change ends fills in the rest of the page as it ends (S3).
* **At 320px with 200% text** the title wraps whole, the bars keep their px heights and their widths, and nothing scrolls sideways. On a computer it is the same, in the 640px column.

**Sign-in, and the steps that share its header** (USE-315; [Sign-in (USE-12)](#sign-in-use-12), [Create an account (USE-106)](#create-an-account-use-106)).
* The column still starts 96px from the top. From the top:
  * the logo mark tile, 48px, one of the grid's whole-pixel sizes, `aria-hidden`. A's render draws it at 40px;
  * the wordmark in `display`, 16px below the tile;
  * the tagline 8px below, and the heading 40px below, as today.
* The form is therefore 64px lower than today.
* This is the email step, the code step and "Create an account". The tile and the wordmark don't move between the steps, as the wordmark and tagline don't today.
* Fields and buttons have 10px corners (USE-320). A's render 07 draws the field square and the button as a pill.

**Settings** (USE-322, with the headings from USE-314).
* Top to bottom:
  1. The page heading "Settings", the `h1`.
  2. 24px below, the block's heading, "What's sent to an AI provider" (the owner's words, A8), in `section`, an `h2`. It takes the place of "New items". The guide's AI note links to it, at `/settings#new-items`, as it links to "New items" today: the heading comes to the top and takes focus. The fragment stays `#new-items`.
  3. 16px below the heading, the "Don't analyze new items" block (A3).
  4. The could-not-save error, 8px below the block, outside it, as today.
  5. The line about searching (USE-55), 8px below the block or the error, at the page's margin, as today.
  6. "Save from other apps", the next section, with the hairline above it (A3). So the block stands apart from every section below it.
* While the page loads the setting, the block shows at its full size with nothing in it. When the setting couldn't be read, the could-not-load line and its outlined "Try again" take the block's place, as today, with no block.
* Saving, saved and could-not-save are as today ([Don't analyze by default (USE-25)](#dont-analyze-by-default-use-25)), inside the block.
* Focus: when Settings opens, focus goes where it does today. TalkBack reads the block first, after the page heading.
* At 320px with 200% text the label and helper lines wrap inside the block, and the switch moves above the label when the text column would be narrower than 160px, as today.

**Share page** ([Android share and install (USE-22)](#android-share-and-install-use-22)).
* Its layout and words stay. It takes the labels (USE-314), the saved row's tile and the 64px preview (USE-323), the press on its row and buttons (built in USE-309) and the new corners (USE-320).
* **The status line** (USE-325) is 40px tall in every state, so the heading and the shared item don't move when "Saving…" becomes "Saved" or "Not saved". Its icon sits in a 40px box, 12px before the words, and the heading stays 8px below the line. The status words are short, so the line stays one line in every state, up to 200% text.
* In the saved state, the box is an `accent-tint` circle, fully rounded, holding a 24px check in `accent`: 6.32 to 1 in light and 6.77 in dark, where 3 is needed. It takes the place of today's check-circle icon. It is `aria-hidden`, and the status region announces "Saved." as today.
* The circle fades in over 100ms (moment 14). With reduced motion it shows at once.
* Every other state keeps today's icon, colour and words, centred in the 40px box. "Saved" stays in `foreground`, though A's render 04 draws it in `accent`.

**Import page** (USE-322).
* The "Don't analyze" switch row sits in its block (A3), where the row is today. Its words, and its rule that it starts at the owner's setting, don't change.
* Once the import starts, the switch becomes today's read-only note, which has no block: a block is only ever around a switch.
* When the owner's setting couldn't be read, today's line and "Try again" take the block's place, with no block, as in Settings.

**Other pages.** The export, delete-account, guide and limit pages, and the rest of the import page, take the new tokens, labels and sizes, and nothing else changes on them. Their words stay.

### A6. Motion

**Rules every movement keeps.**
* Motion confirms something the person did, and never plays on its own.
  * One change lasts at most 240ms. The exception is a row's 600ms tint, which moves nothing.
  * A loop runs only while something really waits.
* Nothing waits for an animation.
  * A save is sent on the tap, and its row shown at the tap (USE-172).
  * A page change starts on the tap.
  * One exception: an item's answer that comes during the page change to it is drawn as the change ends (S3). The change's 180ms starts once the arriving page is ready, a few frames after the tap, so a quick answer shows about 250ms after the tap. The tap, its action and focus still never wait.
  * A second tap during a change ends the change at once, and does what it would have done. With a mouse, a click pressed while a link's change runs only ends the change: the browser aims it at the change, so nothing on either page is clicked.
* Focus never moves because of motion. It moves at the start of a change, not after it. Something that is animating can already be focused and read.
* Only opacity and transforms move, which the phone's graphics chip draws. No size or position in the layout is animated.
* Arriving uses `ease-arrive` and leaving uses `ease-leave`. Leaving is always the shorter. One exception: a cross-fade in one place, such as the top bar's in moment 1, gives both pictures the arriving length and curve, so the two always add up to whole.
* With reduced motion every movement becomes nothing, or a fade of 100ms or less with no change of position. The spinner stays the still clock.
* Nothing that arrives above a focused control pushes it under the floating Save button. The rules of USE-184, USE-258 and USE-297 hold as written, and motion adds no exception to them.

**The moments.**

| # | Moment | What happens | Time and curve | Reduced motion | Built in |
|---|---|---|---|---|---|
| 1 | A page change: home to an item, Back, home to Settings, Settings to its pages | **Forward,** the new page fades in, rising from 8px below, while the old one fades out. The top bar doesn't move; only its right-hand action cross-fades. Same-document View Transitions. A browser without them swaps at once. **Back,** by any way (the app's "Back", Android's back gesture, the browser's buttons, leaving a deleted item): the old page goes at once, and the page it returns to fades in where it is, with opacity only. Nothing moves, so home's kept scroll position and focus are exactly as today (S1): its first frame shows home at that place, with focus on its row (USE-154, USE-188), never at the top first. A "Back" that is a plain link, because this visit has no step to go back to, looks the same and never rises. On every Back the top bar's action changes at once, with the old page. When the browser has already drawn its own change for a step, as Chrome does for a swipe back on Android, the page isn't faded again. The browser's Forward button is a history step too, and looks like Back. TalkBack reads the new page once | Forward: new page 180ms `ease-arrive`, old page 100ms `ease-leave`, starting together. The top bar's old and new pictures both take 180ms `ease-arrive`, blended with `plus-lighter` so they always add up to whole: what the two bars share never changes, and the old action is under 10% by 100ms. Both page pictures have the page colour behind their content, and every page's main part reaches at least the bottom of the screen, so the arriving page covers the leaving one evenly, with no edge where a short page ends. At rest this changes nothing on any page. The change ends when the arriving page's 180ms ends: no part of it, seen or not, runs longer. Anything held for the change, such as the rest of a tapped item (S3), shows as it ends. Back: the page returned to, 180ms `ease-arrive` | An instant swap, as today | USE-310 |
| 2 | Tapping a row, on home, in search and on the share page | The `sunken` fill shows at once on touch and fades out after release, so even a quick tap is seen. Nothing moves | 0ms in, 100ms out | The same: it is colour only | Built in USE-309 |
| 3 | Pressing a button: filled, outlined, text, and the Save button | A filled button turns `accent-hover`. A danger button takes its own pressed colour, as today. Outlined and text buttons get the `sunken` fill. Every button shrinks to 98%, and comes back on release | 100ms `ease-arrive` | The colour only, with no shrinking | Built in USE-309 |
| 4 | A sheet opening (the add sheet in USE-311; the other six in USE-332) | It slides up from below while the scrim fades in. Focus goes into the sheet at the start, as today, and typing works at once. The desktop dialog doesn't slide: it fades in while rising 8px, over the same time and curve | 240ms `ease-arrive` | The sheet and scrim fade in over 100ms | Built in USE-311, for the add sheet, and in USE-332, for the other six |
| 5 | A sheet closing: Save, the close button, Escape, or the scrim (the add sheet in USE-311; the other six in USE-332) | It slides down while the scrim fades out. Focus moves at the start. On Save, the new row is already in the list before the sheet leaves. The desktop dialog fades out, sinking 8px | 180ms `ease-leave` | A 100ms fade | Built in USE-311, for the add sheet, and in USE-332, for the other six |
| 6 | A row arriving at the top of home: saved here (USE-172), or saved elsewhere and brought in when home reads its first page again (USE-154) | It appears in place at once, at full height. Its background starts at `accent-tint` and fades to none. What is below moves once, in the same frame. Rows from "Show more" and from the first load don't get the tint. Focus follows USE-297's rule as written: Chrome keeps a focused control in place when the change is above the screen, and the page moves only when the control would end under the button or below the screen | 600ms, linear | The same fade, because it moves nothing | Built in USE-312 |
| 7 | Waiting ("Reading this page…") | The spinner turns as today | 1 second a turn | The still clock, as today | Unchanged |
| 8 | A picture arriving, on home, in search and on the item page | It fades in over the placeholder, in its fixed box. Home's and search's boxes never change size. On the item page the box keeps its 4:3 loading shape until the picture arrives, then takes the picture's shape at most once, in the frame its fade starts, because the picture's size isn't known before it loads (USE-338). A picture already loaded when its box is drawn, as on a Back, shows at once with no fade. USE-148's retry states settle as they do today. This replaces USE-115's "no fade" | 180ms `ease-arrive` | It shows at once | Built in USE-312 |
| 9 | Loading bars, on home's first load and on the item page | After 300ms of waiting, a lighter band crosses the bars from left to right. It is `background` at 50% opacity, 40% of a bar's width, and moved by a transform. A fast load never shows it. Rows then replace the bars with a fade. On the item page the title is never part of that fade, whichever way the page was opened: a title that replaces the title bar shows at once, and the rest fades in under it. "Show more" has no loading rows: it says "Loading…" in its button, as today | A band crossing every 1.6s, linear; the rows 100ms | Still bars, and rows at once | Built in USE-312 |
| 10 | The floating Save button while scrolling | It stays put. It doesn't hide on scroll and has no entrance animation. Only moment 3 applies to it | – | – | – |
| 11 | Search results while typing | They are replaced, as today, with no animation. Focus stays in the box | – | – | – |
| 12 | The switch, in the add sheet, in Settings and on the import page | The thumb slides and the track's colour cross-fades. TalkBack reads the new state as soon as it changes, as today | 180ms `ease-arrive` | An instant change | Built in USE-311 |
| 13 | Swiping a row to delete (USE-214) | The row follows the finger exactly. On release it settles onto Delete or back closed, by USE-214's rules | 180ms `ease-arrive` | It still follows the finger, but goes to where it settles at once | USE-318 |
| 14 | Messages appearing: errors, notices, "Saved." lines, the deleted line, and the share page's circle (USE-325) | They fade in and never slide. A notice that adds height above a focused control follows moment 6's focus rule. Nothing fades away on its own: the lines that say they don't fade still don't | 100ms `ease-arrive` | They show at once | Built in USE-312. The share page's circle comes with USE-325 |
| 15 | A waiting row on home filling in by itself (USE-336) | Its words change in place at once, with no fade and no tint. Its picture stays as it was. A change of height moves only what is below it, at once | – | – | Built in USE-336 |

**Which sheets move.** Every sheet. USE-311 built moments 4 and 5 for the add sheet, and USE-332 gave its motion to the six other sheets: the import confirmation (the export page's confirmations are the same sheet), "Edit title and tags", the delete confirmation, the authenticator app's second step, "Sign out everywhere", and the capture token sheets. While one slides out it draws what it showed at its last moment open, and once it has gone it draws nothing.

**Smoothness that isn't animation.**
* **S1. Back keeps home's place and focus** (USE-154, USE-188). Moment 1 must keep it exactly, so Back doesn't play the forward change in reverse. A step back through history is drawn at once, which is what lets Chrome put home back where it was, and the old page isn't held on screen. Playing Back in reverse would need its own plan, built on the Navigation API; none is planned. USE-310.
* **S2. Fixed boxes.** Pictures and tiles keep their 64px box. The item page's picture box keeps its loading shape until the picture arrives, as today. USE-312 and USE-323.
* **S3. A tapped item opens at once with its title.** A tap on a row, on home or in search, opens the item page at the tap with the title the page will give it, from the row this tab already drew. The rest of the page fills in when the server answers, as today, and the answer always wins. An answer that comes while the page is still fading in (moment 1) fills in the rest as the fade ends, never part-way through it, and the title shows throughout. So the rest of the page shows when its answer is in or when the fade ends, whichever is later. A tap or key that ends the fade early ends the wait with it. With reduced motion there is no fade to wait for. Nothing is read for a row before its tap: a scroll, a swipe or a long-press that starts on a row reads nothing. The item page's empty frame holds nothing of any item or account, and asking for it reads no item and counts nothing. It may load before a tap, at most once every 5 minutes, at 2 requests each time, and never once per row, so the first frame keeps working for the whole visit. A5's "Item page, first frame" has the spec. dev207's check of the empty frame passed (dc039c9d). USE-313 (rewritten by po111 on 25 December 2026, from arch207's plan 2df44f05 and its correction fa87df24).
* **S4. No white flash in dark.** The page declares `color-scheme: light dark` in its head, through Next's viewport `colorScheme`, so the browser's own canvas is dark before the styles load. The theme colour already matches. In dark, no frame of a page change is lighter than both of its pages, beyond 2 levels of rounding. USE-310.
* **S5. Chrome's tap box stays off everywhere.** The app's base styles (Tailwind's) already turn it off for the whole page, with `-webkit-tap-highlight-color: transparent` on `html`, so no control shows it, today or after USE-309. Rows and buttons show moments 2 and 3 instead. Every other control keeps what it shows today: a field shows its focus ring when tapped, and a link inside a sentence shows nothing extra on a press. A press of their own for those links may come in a later issue. USE-309.

### A7. Accessibility

These hold from when each part is built. Their lasting rules are in [Accessibility checks](#accessibility-checks), marked as A's.
* **Targets.** Nothing tappable is under 48px tall and wide, except a link inside a sentence, as today. Stitch draws some controls smaller, such as the switch track and the text inside the search pill. The spec holds, not the drawing.
* **Contrast.** Text stays at least 4.5 to 1 in every state, in both themes.
  * The new pairs are in A2. The lowest text pair is 4.82, the site tile's letter, which is 24px.
  * Every text in a tinted row stays above 4.5 for the whole fade.
* **Focus.** The 2px `accent` outline with a 2px offset on every control, and the 2px border on a focused field, as today. The ring shows whole around every pill and rounded control. On a tinted or sunken block, the ring is at least 6.32 to 1 against the block.
* **Decoration is hidden from screen readers.** That is the logo mark in the top bar and on sign-in, the gear, the site tile, the sheet's handle, the share page's circle and check, and the reason line's icon. Their meaning is already in words.
* **Headings.** Date group labels are `h2`s and each group is a list, so TalkBack can jump between groups and hears how many rows each one has.
* **Tags are words, not controls** (A3).
* **Large text.**
  * Sizes stay in rem and grow with Android's font size.
  * Pictures, tiles, the logo mark, the switch and icons stay in px.
  * The search pill, chips and buttons grow with their text.
  * The top bar's action wraps to its own line when it doesn't fit beside the wordmark.
  * Two buttons side by side stack when they don't fit.
* **Reduced motion** is as in A3's table and A6. Moment 6's tint and moment 2's fill are colour only, so they stay.
* **Nothing is said by colour alone.** The new colours carry no meaning.

### A8. Words

* No word in the app changes, except as listed here. The labels keep their words; only their case on screen changes, because the markup already holds them in sentence case.
* **The owner's words,** approved on 25 December 2026 at 11:38 UTC (comment d255da5c on USE-308, answering the questions in comment 95cb1811). The owner took the recommended option for each:
  1. The date group names: "Today", "Yesterday", "Earlier this week".
  2. How a month is written: "December" in the current year, and "December 2025" in an earlier year.
  3. The week starts on Monday, whatever the phone's region.
  4. The heading of the "Don't analyze new items" block in Settings: "What's sent to an AI provider", the AI note's own line 1. It takes the place of "New items".
  5. Dragging the add sheet down to close it: not now ([A10](#a10-open-points) point 7).
* "2 days ago" (A4) was not asked: po111 accepted it as existing words (comment cea23986).
* **Words in A's study renders are not proposals.** Stitch shortened some paragraphs, made up the numbers under Limits, and added a "Show all" under the page text. This file's copy tables are the text.

### A9. Build issues

po111's order (comment e82418af on USE-296), with USE-325, which po111 added with the single screens (comment cea23986). Each is Low priority, in After MVP, and blocked by USE-308.

| Order | Issue | What | From this section | Needs the designer's screens first | Waits on |
|---|---|---|---|---|---|
| 1 | USE-309, built | Every tap shows at once | Moments 2 and 3, S5 | No | – |
| 2 | USE-310 | Pages fade in; no white flash in dark | Moment 1, S1, S4; `color-scheme` | No | USE-193 and USE-249, for line 3 |
| 3 | USE-311 | The add sheet and the switch move. **Built** | Moments 4 and 5, for the add sheet only, and 12 | No | – |
| 4 | USE-312, built | Rows, pictures and notices fade in | Moments 6, 8, 9 and 14, S2; `accent-tint` | No | – |
| 5 | USE-314 | Sentence-case labels; larger titles and headings | A2's type; A3's labels and Settings headings | No | – |
| 6 | USE-320 | One shape family; the Save pill | A2's shape and sizes; A3's search box, hairlines, buttons, Save button, sheet and handle | No | USE-309, USE-311 |
| 7 | USE-323 | Site tiles; 64px pictures | A3's item row, site tile, placeholder, skeleton square; `tile` | Yes | USE-312, USE-320 |
| 8 | USE-319 | Home in date groups | A4 | Yes. The owner's words are in A8 | USE-314, USE-193, USE-249; USE-330 (the time-zone cookie) and USE-329 (its privacy page words) |
| 9 | USE-321 | The item page | A3's tag chip; A5's item page | Yes | USE-201, USE-226 |
| 10 | USE-315 | The logo tile and the gear in the top bar, and the tile on sign-in | A3's top bar; A5's sign-in | Yes | – |
| 11 | USE-322 | Each "Don't analyze" switch in its own block | A3's block; A5's add sheet, Settings and import page | Yes. The owner's heading is in A8 | USE-162, USE-226; USE-311, for the add sheet |
| 12 | USE-316 | The empty home | A5's empty home | Yes | – |
| 13 | USE-317 | Search's reason line | A5's search | Yes | – |
| 14 | USE-325 | The share page's check in a tinted circle, on a line of one height | A5's share page; moment 14; `accent-tint` | No | – |
| Later | USE-332 | The six other sheets move as the add sheet does. **Built** | Moments 4 and 5; "Which sheets move" | No | USE-311 |
| Alongside | USE-313 | A tapped item opens at once with its title | S3; A5's item page, first frame | Yes, done (A11) | arch207's plan; dev207's check of the empty frame passed (dc039c9d) |
| Later | USE-318 | A swiped row settles | Moment 13 | No | USE-214 |
| Later | USE-324 | The Play listing's screenshots retaken in A | – | No | USE-215, and the parts that show in screenshots |

* After USE-320 and again after USE-323, run the checks of USE-184, USE-258 and USE-297 again. "Show more", "Try again" and the rows get taller, though the rules and the Save button don't change.
* Each issue updates the sections it touches and [Stitch drift](#stitch-drift), and marks itself built here.

### A10. Open points

| # | Point | For | Designer's recommendation |
|---|---|---|---|
| 1 | Settings' section headings: USE-314 line 1 asked for 14px weight 500 everywhere, Settings included. A3 gives Settings the serif `section` style, because a 14px `muted` label is smaller than the 15px paragraphs it heads | Decided: po111 took the serif, in USE-314's line 2 (25 December 2026, 05:01 UTC; comment cea23986 on USE-296) | As decided |
| 2 | The words in A8 | Owner: decided (d255da5c) | The owner took every recommendation |
| 3 | How the server knows the device's time zone, and so the date groups, before the first paint (A4) | Decided: arch207's time-zone cookie (b46832ec), chosen by the owner (f7e78f3e on USE-319). USE-330 and USE-329 | Agreed. A4 has the no-cookie first load |
| 4 | USE-312 line 3 says loading rows show "for Show more" too. "Show more" has none: it says "Loading…" in its button | Decided: po111, as recommended (25 December 2026, 12:20 UTC). Line 3 now names home's first load and the item page | As decided |
| 5 | USE-311 line 6 says the desktop dialog "moves the same way" as the sheet | Decided: po111, as recommended (25 December 2026, 12:20 UTC). Line 6 now says the dialog fades in rising 8px and out sinking 8px, with the sheet's times and curves | As decided: moments 4 and 5 |
| 7 | Dragging the sheet to close it | Owner: decided, not now (d255da5c) | Not now. The handle is decoration, as the study accepted (part 3) |

Decided, in the first draft's numbering (bc039a5): points 1, 2, 6 and 7 (the date group words, the week starting on Monday, dragging the sheet, and the Settings heading) by the owner on 25 December 2026 (d255da5c on USE-308); points 4 and 5 (tag chips, and "2 days ago") by po111 (cea23986 on USE-296); point 3 (the time zone) by the owner (f7e78f3e on USE-319). In this table's numbering, point 6 (the gear and the 32px tile, the "Don't analyze" block in the add sheet and on the import page, and the share page's circle) was decided by team-lead on 25 December 2026: the first draft's spec, which po111's USE-315, USE-322 and USE-325 already ask for, and which A3 and A5 now give.

### A11. In Stitch

**Design system.**
* `assets/4595f6a55dc0424684e8fa9b875c9cdd`, "Quiet Paper, refined", in the Tuckaway project (`8161054487235058509`). Made from this section's tokens on 25 December 2026. Its version 6, saved for USE-308 on 25 December 2026, has this section's parts: the 32px logo tile and the gear, tag chips in `foreground`, a "Don't analyze" block on all three switches, the share page's circle, and Settings headings in `section`.
* Stitch works out its own colour roles from the accent and the paper colour, so they differ a little from the tokens. Stitch offers corners of 4, 8 or 12px only, so it is set to 8px. 10px is the spec.
* The earlier "Quiet Paper" (`assets/fbe5982c3dd2450caaac5a2e03c44165`) stays, for the screens drawn with it.
* "Study A - Quiet Paper, refined", "Study B - Label shelf" and "Study C - Ink index" are the study's copies in the same project. They can be deleted.

**Boards (USE-308).** Look A's build references are 24 boards in the Tuckaway project, made on 25 December 2026, and USE-313's three, the last three rows below. Each is 1280 by 1024 and shows one state at 412px wide, mostly light and dark side by side, with a caption naming its build issues. Every name, site and item on them is made up, and every site ends in `.example`.
* Each board was drawn from this section's own HTML, not by Stitch, so its colours, sizes and words are the spec's. A board marked "Board, not a screen" carries a line of explanation that is not in the app.
* Stitch's screen list for the project stopped updating, so a board may be missing from the canvas and from the list, but every one opens by its id below.
* Some boards timed out while Stitch made them and were sent again, so a title can appear more than once. The ids here are the ones to use.

| Board title in Stitch | Screen id | Issues |
|---|---|---|
| A - Home, date groups - light and dark | `29072e6494594447bf6c84d9ca82a257` | USE-319, USE-323, USE-315 |
| A - Home, date groups after Show more - light and dark | `a1cad1a4bec04aadab5054f73cdc77a8` | USE-319 |
| A - Home, first load - light | `c5037150987a46c1bea08b701e947c0f` | USE-319, USE-312 |
| A - Home, 320px at 200% text - light | `e158971eb2174213969246f106bd88f4` | USE-319, USE-323 |
| A - Home on a computer - light | `d73cb99a12e047a79f6aa0316b34fc5c` | USE-319, USE-320 |
| A - Home on a computer, first load - light | `117668a640f44175b53c81ece4223521` | USE-319 |
| A - Site tiles, every case - light and dark | `13cadb2d86eb454a960cf0e7221fd36d` | USE-323 |
| A - Empty home - light, dark, and Don't analyze on | `8446fc4d2de542f2867ea3720a94139b` | USE-316 |
| A - Empty home, 320px at 200% text - light | `ef189945c5ff4852b6ce30a9e624f486` | USE-316 |
| A - Add sheet - light and dark | `c57c96e5199e4a48a654d93777ea02fe` | USE-320, USE-311, USE-322 |
| A - Share, saved - light and dark | `8f8ddca27f6244c3a437af2f16d7ddeb` | USE-323, USE-325 |
| A - Item page, link - light, dark, and pending | `b316d61ce50a4068956bfabc04bda770` | USE-321 |
| A - Item page, 320px at 200% text - light | `34793b7fbc7147cdaf133f49490d2297` | USE-321 |
| A - Search results - light and dark | `60eeb595c9f34e489ad96b29dc397ab3` | USE-317 |
| A - Search, every reason - light and dark | `c1ee0fb80da641358c7ad1e3a92ee6c1` | USE-317 |
| A - Search on a computer - light | `075c95e5a61b4990b4a1131f52217e77` | USE-317 |
| A - Search, 320px at 200% text - light | `414c166eee43427593e552c92fe1d944` | USE-317 |
| A - Sign in, email and code - light and dark | `2d593be7db6e4bf6818e3cd6000468ff` | USE-315 |
| A - Create an account - light | `edf835d14aae44569270897e1b75d195` | USE-315 |
| A - Sign in, 320px at 200% text - dark | `2e0b9bc7f15f4196b8f8b10ffc1065cc` | USE-315 |
| A - Settings - light and dark | `aa616be141f9492cbfc8a4278478e7c5` | USE-322, USE-314 |
| A - Settings, Don't analyze states - light and dark | `a79993fd44134d6fb7548c3d531d1c2b` | USE-322 |
| A - Settings, heading choices - light | `dc7010b7d680437398585057fbffa099` | USE-322 |
| A - Settings, 320px at 200% text - light | `3aa3abf71a8740da88d377e771d4cef9` | USE-322 |
| A - Item page, first frame - light and dark | `854c939558944835b41e3ffb9460b114` | USE-313 |
| A - Item page, first frame, the server's answer - light | `7dc449820775432e909356e2c1ed552c` | USE-313 |
| A - Item page, first frame, 320px at 200% text - light and dark | `7c543a26152c4ff098a5d73893d19fdf` | USE-313 |

**Where the boards differ from this section.** Build to this section.
* Stitch draws the boards with its own copies of the fonts. Some paragraphs wrap a line later than in the app, and the sign-in code's Geist Mono comes out lighter and thinner (the "A - Sign in" boards).
* Only three boards draw the top bar's 32px tile and its gear: "A - Home, date groups", "A - Add sheet" (behind the sheet) and "A - Share, saved" (tile only, as the share page has no "Settings"). The other home, search, item and Settings boards draw the first version's 28px tile, and their home bars have no gear. The first versions of those three boards, under the same titles, now hold only a note that points to the ids above.
* "A - Settings, heading choices - light" draws each heading the owner could choose. The owner chose the first, "What's sent to an AI provider", which the other Settings boards show.
* "A - Site tiles, every case - light and dark" shows only its light frame: Stitch moved the dark frame below the board's edge. The dark tiles are on "A - Home, date groups - light and dark" and "A - Share, saved - light and dark", and the full board is on USE-323.
* The boards are still pictures, so the 30-second tick, moving bands and fades don't show.

**USE-296's study.** Its screens stay in their own project, https://stitch.withgoogle.com/projects/13475683181058887039, as the record of what the owner chose from. Build nothing from them. Where they differ from this section, this section wins (A3, A5). 23 slots made there for USE-308 and not used say "Unused slot".

**What Stitch can't show.** The screens are still pictures. Motion, focus, TalkBack and large text are specified in words above and in the sections each issue updates.

## Design system

USE-296 changes parts of this section: two colours, the type, the corners, the sizes and the motion. Until each part is built, this section describes the app as built. The target is [Quiet Paper, refined (USE-296)](#quiet-paper-refined-use-296).

### Principles

- Flat. No cards and no shadows. Structure comes from hairlines, whitespace and type.
- One accent colour, used for the main action and for links.
- Serif for things the person saved and for headings. Sans for everything the app says.
- Status is always words plus an icon. Colour alone never carries meaning.
- Every touch target is at least 44px in both directions.

### Colour

Light is the default. Dark follows the system setting. There is no theme switch yet.

| Token | Use | Light | Dark |
|---|---|---|---|
| `background` | Page, sheet | `#FAF7F2` | `#1A1714` |
| `surface` | Text fields | `#FFFFFF` | `#24201C` |
| `sunken` | Thumbnail placeholder, skeleton | `#F1ECE3` | `#2E2924` |
| `foreground` | Text | `#1F1B16` | `#EFE9E0` |
| `muted` | Secondary text, placeholder text, icons | `#6B6257` | `#A99F92` |
| `border` | Hairline dividers | `#E4DDD1` | `#3A342D` |
| `border-strong` | Field and outlined button borders, switch track when off | `#8C8275` | `#8C8275` |
| `accent` | Primary button, links, focus ring, switch track when on | `#2F5D50` | `#8FC7B4` |
| `accent-hover` | Primary button, hover and pressed | `#264D42` | `#A6D6C5` |
| `on-accent` | Text on accent | `#FFFFFF` | `#12241E` |
| `pending` | Pending status text | `#7A4F00` | `#E0B565` |
| `danger` | Error text, error border | `#A3271F` | `#F2A69E` |
| `disabled` | Disabled button fill | `#E4DDD1` | `#3A342D` |
| `scrim` | Behind the sheet or dialog | `rgb(31 27 22 / 0.4)` | `rgb(0 0 0 / 0.6)` |

Contrast, computed from these values:

| Pair | Light | Dark |
|---|---|---|
| `foreground` on `background` | 16.0 | 14.8 |
| `foreground` on `surface` | 17.1 | 13.4 |
| `muted` on `background` | 5.6 | 6.9 |
| `muted` on `surface` | 6.0 | 6.2 |
| `muted` on `sunken` | 5.1 | 5.5 |
| `accent` on `background` | 7.0 | 9.4 |
| `on-accent` on `accent` | 7.5 | 8.5 |
| `pending` on `background` | 6.7 | 9.3 |
| `danger` on `background` | 6.9 | 9.1 |
| `border-strong` on `background` (not text) | 3.5 | 4.7 |

The dark theme has not been rendered in Stitch. Its values are chosen by contrast and need a look on a real screen during design review.

### Theme for `src/app/globals.css`

This replaces the current contents. Tailwind v4 syntax; check the names against the installed version before relying on them.

```css
@import "tailwindcss";

:root {
  --background: #faf7f2;
  --surface: #ffffff;
  --sunken: #f1ece3;
  --foreground: #1f1b16;
  --muted: #6b6257;
  --border: #e4ddd1;
  --border-strong: #8c8275;
  --accent: #2f5d50;
  --accent-hover: #264d42;
  --on-accent: #ffffff;
  --pending: #7a4f00;
  --danger: #a3271f;
  --disabled: #e4ddd1;
  --scrim: rgb(31 27 22 / 0.4);
  --motion-fast: 100ms;
  --motion-base: 180ms;
  --motion-sheet-in: 240ms;
  --motion-sheet-out: 180ms;
}

@media (prefers-color-scheme: dark) {
  :root {
    --background: #1a1714;
    --surface: #24201c;
    --sunken: #2e2924;
    --foreground: #efe9e0;
    --muted: #a99f92;
    --border: #3a342d;
    --border-strong: #8c8275;
    --accent: #8fc7b4;
    --accent-hover: #a6d6c5;
    --on-accent: #12241e;
    --pending: #e0b565;
    --danger: #f2a69e;
    --disabled: #3a342d;
    --scrim: rgb(0 0 0 / 0.6);
  }
}

@theme inline {
  --color-background: var(--background);
  --color-surface: var(--surface);
  --color-sunken: var(--sunken);
  --color-foreground: var(--foreground);
  --color-muted: var(--muted);
  --color-border: var(--border);
  --color-border-strong: var(--border-strong);
  --color-accent: var(--accent);
  --color-accent-hover: var(--accent-hover);
  --color-on-accent: var(--on-accent);
  --color-pending: var(--pending);
  --color-danger: var(--danger);
  --color-disabled: var(--disabled);
  --color-scrim: var(--scrim);

  --font-sans: var(--font-geist-sans);
  --font-mono: var(--font-geist-mono);
  --font-serif: var(--font-newsreader);

  --text-caps: 0.75rem;
  --text-caps--line-height: 1.2;
  --text-meta: 0.8125rem;
  --text-meta--line-height: 1.4;
  --text-label: 0.875rem;
  --text-label--line-height: 1.4;
  --text-body-sm: 0.9375rem;
  --text-body-sm--line-height: 1.5;
  --text-body: 1rem;
  --text-body--line-height: 1.5;
  --text-title: 1.0625rem;
  --text-title--line-height: 1.3;
  --text-wordmark: 1.125rem;
  --text-wordmark--line-height: 1.2;
  --text-code: 1.25rem;
  --text-code--line-height: 1.2;
  --text-heading: 1.375rem;
  --text-heading--line-height: 1.3;
  --text-display: 1.75rem;
  --text-display--line-height: 1.2;

  --radius-control: 6px;
  --radius-sheet: 12px;

  --ease-arrive: cubic-bezier(0.2, 0, 0, 1);
  --ease-leave: cubic-bezier(0.3, 0, 1, 1);
}

body {
  background: var(--background);
  color: var(--foreground);
  font-family: var(--font-sans), system-ui, sans-serif;
}
```

Fonts: add Newsreader through `next/font/google` in `src/app/document.tsx`, weight 500, variable `--font-newsreader`, next to Geist and Geist Mono. `next/font` downloads the files at build time and serves them from the app, so nothing is loaded from another site at run time. Fallback stack for the serif: `Georgia, "Times New Roman", serif`.

### Type

Sizes are in rem so they follow the person's text size setting.

| Style | Font | Size | Weight | Line height | Use |
|---|---|---|---|---|---|
| `display` | Newsreader | 28px | 500 | 1.2 | Wordmark on sign-in |
| `heading` | Newsreader | 22px | 500 | 1.3 | Screen and sheet headings, empty state |
| `wordmark` | Newsreader | 18px | 500 | 1.2 | Wordmark in the top bar |
| `title` | Newsreader | 17px | 500 | 1.3 | Item titles |
| `body` | Geist | 16px | 400, buttons 500 | 1.5 | Field text, buttons, switch label |
| `body-sm` | Geist | 15px | 400 | 1.5 | Paragraphs, secondary buttons |
| `label` | Geist | 14px | 500 | 1.4 | Field labels, text buttons, error text (400) |
| `meta` | Geist | 13px | 400 | 1.4 | Item metadata, helper text |
| `caps` | Geist | 12px | 500 | 1.2 | Section labels, uppercase, 0.06em letter spacing |
| `code` | Geist Mono | 20px | 400 | 1.2 | Sign-in code field, 0.12em letter spacing |

Field text is never smaller than 16px, so phones do not zoom the page on focus.

### Spacing, shape and motion

- **Spacing:** Tailwind's default 4px scale. Steps in use: 4, 8, 12, 14, 16, 20, 24, 32, 40.
- **Page margin:** 16px for lists and sheets, 24px for sign-in and the empty state.
- **Radius:** 6px on fields, buttons, thumbnails. 12px on the top corners of the sheet and all corners of the desktop dialog. Rows and dividers are square.
- **Borders:** 1px. A field in error has a 2px `danger` border.
- **Shadows:** none.
- **Focus:** 2px `accent` outline with a 2px offset, on every interactive element, shown for keyboard focus. A focused text field instead changes its border to 2px `accent`. A focused text field that is in error keeps its 2px `danger` border and also shows the 2px `accent` outline with a 2px offset, so focus can still be seen.
- **Motion:** lengths and curves are the tokens of [A2](#a2-tokens): `motion-fast` 100ms, `motion-base` 180ms, `motion-sheet-in` 240ms and `motion-sheet-out` 180ms, with `ease-arrive` for what arrives and `ease-leave` for what leaves. Only translate, scale and opacity move, and nothing waits for a movement.
  - **A press** (USE-309) starts at the touch. A row's fill shows at once and fades out over 100ms `ease-leave` after release. A button's fill and its shrink to 98% take 100ms `ease-arrive`, in and back (**Press** under [Components](#components)).
  - **The add sheet** (USE-311) slides up over 240ms `ease-arrive` while the scrim fades in, and slides down over 180ms `ease-leave` while it fades out, by Save, the close button, Escape or a tap on the scrim. From 768px the dialog doesn't slide: it fades in rising 8px and fades out sinking 8px, over the same times and curves. Focus moves at the start of each, as it does without motion. The leaving sheet is still drawn until it has gone, but takes no taps and no focus, so a tap on Save behind it opens it again at once. Opening or closing part way through turns the movement round from where the sheet is.
  - **The other sheets** (USE-332) move as the add sheet does. While one slides out it draws what it showed at its last moment open, takes no taps and no focus, and once it has gone draws nothing.
  - **The switch** (USE-311): the thumb slides and the track's colour fades, over 180ms `ease-arrive`. The state changes at the press, so a screen reader hears it at once.
  - **A swiped row** (USE-214) settles open or closed in 150ms, `ease-out`: the one length and curve outside the tokens, until USE-318 gives it the 180ms `ease-arrive` of moment 13.
  - The pending spinner turns once a second.
  - With "reduce motion" on, every sheet and its scrim fade in and out over 100ms and nothing moves, a pressed button doesn't shrink, the switch changes at once, a swiped row settles at once, and the spinner is replaced by a still clock icon.
- **Icons:** outline style, 16px beside metadata and 20px in buttons and placeholders, drawn in the colour of the text beside them. Icons ship with the app; none are loaded from another site.

### Components

**Top bar.** 56px tall, 16px side padding, 1px `border` hairline below. Wordmark "Tuckaway" on the left; it is a link to home with the accessible name "Tuckaway, home" and is not underlined. On the right, each at least 44px tall, whatever the page puts there; see [Top bar per page](#top-bar-per-page). On home that is a `muted` text button "Settings", with the Save button 8px to its left on desktop. On settings and on the item page it is a `muted` text button "Back" with a 16px left-arrow icon before the word: on settings a plain link home, on the item page a return to where the person came from. "Settings" and "Back" sit in the same place, so going in and coming out use the same reach. At least 12px always separates the wordmark from the right-hand action. "Sign out" is not in the top bar; it is on the settings page.

When the wordmark and the action do not fit on one line, as on a 320px screen at 200% text, the action moves to a line of its own, still on the right, and the bar grows taller. Nothing runs off the edge.

**Button, primary.** At least 3.25rem tall, which is 52px at the default text size, `accent` fill, `on-accent` label in `body` weight 500, 6px radius. The height is set in rem so the button grows with the person's text size. Hover and pressed: `accent-hover`, and pressed it also shrinks (**Press**, below). Disabled: `disabled` fill, `muted` label. Busy: the label changes to the "-ing" wording given per screen, on the `disabled` fill with a `muted` label, and the button is marked busy, never `disabled` (**Busy button**, below).

**Button, outlined.** 48px tall, transparent, 1px `border-strong` border, `accent` label in `body-sm` weight 500. Pressed: `sunken` fill (**Press**, below). In a list row it is 44px tall with 16px side padding and a `label` size label. Disabled: `muted` label. Busy: the busy label in `muted`, marked busy (**Busy button**, below).

**Button, text.** No border or fill, `label` size, weight 500, at least 44px tall. Colour `accent`, or `muted` for low-priority actions such as "Settings" and "Back" in the top bar. A text button that sits in a line of text, such as "Change" beside the address, is underlined, so it does not rely on colour to be seen as a link. A text button that stands alone is not underlined. Pressed: `sunken` fill, with the 6px radius (**Press**, below). Busy: the busy label in `muted`, marked busy (**Busy button**, below).

**Press** (look A, moments 2 and 3, built in USE-309). A tap shows at once, so even a quick one is seen. Nothing waits for it: the tap opens, saves or starts its action as it always has, and focus goes where it always went.
* **A row that is a link,** an item row or home's import row, fills with `sunken` as soon as it is pressed. The fill fades out over 100ms `ease-leave` after release. Nothing on the row moves.
* **Every button, and every link drawn as one,** takes its pressed fill and shrinks to 98% over 100ms `ease-arrive`, and comes back on release, except a row's Delete, which shows its press at once and doesn't shrink, as a row doesn't ([Delete from a row (USE-214)](#delete-from-a-row-use-214)). A primary button, the Save button among them, turns `accent-hover`. A danger button takes its hover colour. An outlined, outlined danger, text or icon button, such as a sheet's close button, gets the `sunken` fill. A text button's fill has the 6px radius and is the size of the button, so it sits close to its label and icon. USE-320 makes it reach 8px past its label and icon on each side, without moving them.
* **"Continue with Google"** keeps Google's own pressed overlay ([Continue with Google (USE-119)](#continue-with-google-use-119)) and only shrinks.
* **Hover, with a mouse,** on a row or a button keeps the colours it had. Its fill fades in and out over the same 100ms and curve as the press: `ease-leave` on a row, `ease-arrive` on a button. As the pointer crosses a list, the fill passes from row to row without a jump. "Continue with Google" is the one exception: its overlay is Google's own and shows at once, as before. A press still shows as moments 2 and 3 say. A phone has no hover. (Designer's decision, after USE-309.)
* **With reduced motion,** a press changes colour only. Nothing shrinks.
* **A disabled or busy button** shows no press, as before.
* **Contrast** on every pressed fill is in A2's table: `on-accent` on `accent-hover` is 9.45 to 1 light and 10.06 dark, and every text colour on `sunken` is at least 5.08.

**Save button.** The floating primary action on home. 56px tall, 20px side padding, plus icon and "Save", fixed 16px from the bottom and right edges, above the safe area. These sizes are set in rem, so they grow with the text size: at 200% text the button is 112px tall and 32px from the edges. It is not shown while a row is open (USE-214), so it never covers a row's Delete.

* **It never covers the control that has keyboard focus** (USE-184; WCAG 2.2, 2.4.11). While it shows, the page's scroller has `scroll-padding-bottom: calc(5.5rem + env(safe-area-inset-bottom))`. That is the button's 3.5rem, its 1rem from the bottom edge and the safe area, plus 1rem to spare. A control that takes focus, by Tab or by a script that doesn't ask for no scrolling, is then scrolled clear of the button. Its focus ring ends at least 12px above the button at the default text size, and 28px above it at 200%. Nothing on screen changes until focus moves, except as the next point says.
* **A line that appears above the pressed button doesn't push it under the button either** (USE-258). When home's "Show more" fails, "Couldn't load more." appears above it. When it is turned away for a minute, the minute's line does (see [Limits](#limits-use-100-use-101-use-102-use-116-use-189)). Either way the button reads "Try again", still with focus (USE-239). The first line pushes it down by the line's height and 12px. After a press of "Try again", a line that needs more room than the one before pushes it down by the difference (see "Try again" after a failure, under home). If "Try again" would then end lower than the room above the button allows, the page moves just enough to bring it back into that room: its ring ends 12px above the button at the default text size and 28px at 200%, as for a control that takes focus, give or take the pixel Chrome scrolls by. This happens only when focus is still on "Try again", or on nothing, and some of "Try again" was on screen when the answer came. It happens in the same task as the line is drawn, before anything is painted, and with no animation, so "Try again" is never seen under the button. Otherwise the page doesn't move: not when "Try again" stays in the room, not when focus moved elsewhere while the answer was awaited (as in USE-254), and not when the person scrolled it out of view. Focus stays where it is, and the line is announced by its alert region, as it is today. From 768px, where the button isn't shown, nothing changes.
* **Nor does any change of height above the focused control** (USE-297). On home, something above the focused control can get taller in three ways. A row can be added at the top of the list, such as one saved elsewhere, which home shows when it reads its first page again after Back (USE-154). A notice can appear above the list, or above search results, such as the paused notice or the image allowance's. And a row above can grow, as a waiting row does when it fills in by itself (USE-336). The rule holds for the focused row's own growth too. Each pushes down everything below it. When the change is above the top of the screen, Chrome keeps the focused control where it is (its scroll anchoring), and nothing more is needed. When the change is on screen, as with a row or notice added while the top bar or the search box is still at the top of the screen, or a row on screen that grows, a focused row or "Show more" near the bottom of the screen can end under the button, or below the screen. The page then moves just enough to bring it back into the room above the button, as for a control that takes focus: a row whole, and its ring at least 12px above the button at the default text size and 28px at 200%, give or take the pixel Chrome scrolls by. This happens only when some of the focused control was on screen just before the change. It happens in the same task as the change is drawn, before anything is painted, and with no animation, so the control is never seen under the button. Otherwise the page doesn't move: not when the control stays in the room, not when it was off screen, and not when focus is on nothing or on something above the change. Nor does it move for a page of rows that "Show more" brings in, or for what comes with that page: those rows are what was asked for, so the page stays where it is, as on main. Focus follows USE-240, and a line above "Try again" follows USE-258's rule above. Something above that gets shorter moves the control up, away from the button, and keeps it on screen, so it needs nothing. Focus stays where it is, and nothing is announced that isn't today. From 768px, where the button isn't shown, nothing changes.
  * **Checked by the designer** (24 December 2026) in headless Chrome at 320×640, with home's markup and built styles. At 100% text, after Tab to the fourth row, a row added at the top left that row 69px under the button, and the paused notice left it 82px under. At 200%, with focus on the first row, a new row left it 194px under the button, and the notice pushed it below the screen. Further down the list, and on "Show more" at its end, Chrome kept the control where it was. With the move, every case ended in the room: a row 16px above the button at 100% and 32px at 200%, and "Show more" 12px and 28px. No row grows on its own on main yet, so that case was not measured.
* **It shows** on home below 768px, in every state except "This tab is out of date": the list, search results, the guide for an empty library, and "Couldn't load your items". From 768px it is hidden, and the padding is 0.
* **Every one of those states ends with at least 6rem of space below its last control** (96px at the default text size, 192px at 200%). Scrolling to the end then always brings the last control clear of the button, where the padding can't help because the page can't scroll further. "Couldn't load your items" with no rows saved in this visit has no space below its "Try again" today, and needs it.
* **A row taller than the space above that room can't show whole and end 12px or 28px clear at once.** At 200% text that happens to the import row on a 320×568 screen, and to taller rows on a phone on its side (640×360). Chrome's focus scroll then centres the row in the space: the button covers none of it, and only its top padding and the top edge of its ring go past the top of the screen. In those sizes every line stays on screen. That is accepted, and nothing more is done for such a row.
* **Checked by the designer** (22 December 2026) in headless Chrome at 320px wide, at 100% and 200% text, with the button's own sizes and this padding. A row that took focus while under the button moved above it: 28px clear at 200% text, and centred on screen at 100%, as Chrome does. The last row, scrolled to the end, sat 20px above the button at 100% and 44px at 200%. Without the padding, the focused row stayed under the button at both sizes. Colour plays no part, so light and dark behave the same.

**Text field.** Label above in `label`. Field at least 3.25rem tall, which is 52px at the default text size (a text area grows from 6rem, which is 96px), `surface` fill, 1px `border-strong` border, 16px side padding, `body` text. The height is set in rem so the field grows with the person's text size. The side padding is set in px and stays 16px at any text size (USE-75); while the field is focused or in error, its 2px border takes 1px of it, so the text is 17px from the field's left and right edges in every state and never moves sideways. This holds for the text area too, and for every field built as the Text field, such as the edit sheet's title and add fields. At 320px with 200% text, the sign-in column's field has 190px for text: a 6-digit code (173px) shows whole, and longer text, such as the 10-digit email code or an address, scrolls inside the field. Placeholder text in `muted`. Helper text 8px below in `meta`, colour `muted`. A message under the field breaks between words. An email or web address in it, with the punctuation that ends it, is kept whole: when it doesn't fit at the end of a line, it starts the next one. Only an address wider than a whole line breaks, and then only after its "@" or before a "." that has a letter or digit on both sides, never inside a word, and anywhere only when one piece is longer than the line (USE-164). At the default text size the address stays whole at every width from 320px. At 320px with 200% text, the error on sign-in and on the create-account step takes five lines: "Enter a valid", "email address,", "like", "name@" and "example.com.". Nothing scrolls sideways. Chrome's accessible text for the message has a space at each break point ("name@ example .com."). The words are the same, so this is accepted. The words don't change. Error: 2px `danger` border and, 8px below, an error icon and message in `label` size, colour `danger`. The error replaces the helper text. Notice (USE-31): a message that is not a verdict on what was typed, such as the sign-in service being busy, goes in the same place with a 16px clock icon and text in `label` size, weight 400, colour `pending`. It leaves the border as it is and does not mark the field invalid. See [3. Code step, service busy](#3-code-step-service-busy).

**Search box.** A text field with a 20px magnifier icon on the left and, once it holds text, a 44px clear button on the right. Placeholder "Search everything you've saved". Full spec under [Search](#search-use-20).

**Switch.** Track 52 by 32px, fully rounded. The 24px thumb sits 4px inside the track on every side, at every text size, so it slides 20px. Off: `border-strong` track, white thumb on the left. On: `accent` track, thumb on the right with a check mark inside it. The thumb slides between them and the track's colour fades, over 180ms (USE-311; [Spacing, shape and motion](#spacing-shape-and-motion)). The whole row is the touch target and is at least 56px tall. Label in `body` weight 500, helper text below in `meta`. The track and thumb keep these sizes at every text size; only the label and helper text grow.

**Item row.** Flat row, 16px side padding, 14px top and bottom padding, at least 64px tall, 1px `border` hairline between rows. Title on the first line in `title`, at most two lines, then an ellipsis. Metadata line below in `meta`: kind icon, then text parts separated by " · ". When the metadata line wraps, no line starts or ends with the " · " separator. A 56px thumbnail with 6px radius sits on the right, 12px from the text, when the item has one or is waiting for one. In search results a row can carry one more line under the metadata, the reason it matched, in `meta` and `muted`. See [Search](#search-use-20).

Every row is a link to its item. The link is the title, and its hit area is stretched over the whole row, so the row itself is the target. The title is not underlined. Hover with a mouse and pressed: the row fills with `sunken`. With a mouse, the fill fades in and out over 100ms. Pressed, the fill shows at once and fades out over 100ms after release (**Press**, above). Keyboard focus: the 2px `accent` outline drawn just inside the row's edges. There is no chevron. A screen reader hears the kind and the title as the link's name, then the metadata and the status. The row of an image that is still uploading is not a link. Every row that is a link also has its Delete, right after the link and hidden until it is revealed: by a swipe toward the row's start or by keyboard focus on a touch screen, and by the pointer over the row or by keyboard focus with a mouse. See [Delete from a row (USE-214)](#delete-from-a-row-use-214). Text in a row cannot be selected by dragging: the row is one link, so a drag on it drags the link, and on a phone it scrolls, or reveals the row's Delete when it goes sideways toward the row's start. Nothing is added to change that either way. To copy a title, a note or an address, open the item: everything there can be selected, and "Copy link" copies the address. Search result rows behave the same. (Designer's decision, USE-32.)

| Kind | Title | Metadata when ready | Right side |
|---|---|---|---|
| Link | Page title, or the link without `https://` when there is no title | link icon, site name, time | Thumbnail, or placeholder with link icon |
| Image | Title, or "Image" when there is none | image icon, "Image", time | Thumbnail of the image, or placeholder with image icon |
| Note | Title, or the first words of the note | note icon, "Note", time | Nothing. Text uses the full width |

Titles, notes and links are plain text. Nothing saved is rendered as markup.

**Item status.** Shown in the metadata line.

| Status | What shows | Colour |
|---|---|---|
| Uploading (image only) | spinner, "Uploading…" | `pending` |
| Pending | spinner, "Reading this page…", "Reading this image…" or "Reading this note…" | `pending` |
| Ready | The normal metadata. No badge | `muted` |
| Ready, not analyzed | Normal metadata, then a crossed-eye icon and "Not analyzed" | `muted` |
| Failed | The normal metadata with "Saved" before the time ("Saved 2 hours ago"), then a 16px info icon and "Page couldn't be read", "Image couldn't be read" or "Note couldn't be read", the same for every reason (USE-207). The row keeps its thumbnail or placeholder and has no button. No `danger` and no error icon | `muted` |

A pending or failed item with no title shows its raw link or note as the title. A pending title is in `muted`; a failed one is in `foreground`.

**Thumbnail placeholder.** 56px square, 6px radius, `sunken` fill, the kind icon centred in `muted`. Shown while an image is loading, when it fails to load, and when the item has no image.

* **A picture that failed never shows the browser's broken-image icon,** not even before the page's script runs (USE-148). The server draws home's thumbnails, so one can fail before the script is running, for example on a quick 429 from the image route. Until now the browser then drew its broken-image icon and a grey border over the placeholder until the script removed the picture. That lasted 55 to 94 ms with Chrome's processor slowed 4×, and lasts longer while the script is still downloading.
  * The picture's `::after` is a plain `sunken` layer over the whole picture, set in CSS alone: `content: ""`, `position: absolute`, `inset: 0`, `background: var(--sunken)`.
  * Chromium, the engine of Chrome on Android, draws an image's `::after` only when the image has failed. A picture that is still loading, or has loaded, looks exactly as before ([the checks](#retry-states-use-148)).
  * So a failed picture shows the plain `sunken` box, with no icon, until the script removes the picture. Then the kind icon shows, as today (or the pause circle while the image allowance is reached, USE-166).
  * Every thumbnail gets it: home and search.

**Empty state.** Left aligned, 24px side margins, about 120px below the top bar. Heading in `heading`, one paragraph in `body-sm` colour `muted`, then an optional quiet line with an icon in `meta`. No illustration. The empty home is the guide of USE-107, 40px below the top bar.

**Sheet.** Slides up from the bottom over a `scrim`, and slides back down as it closes ([Spacing, shape and motion](#spacing-shape-and-motion)). `background` fill, 12px top radius, 1px `border` top line, 16px side padding, 20px top padding, bottom padding 16px plus the safe area. Height fits its content. Header row: heading on the left, a 44px close button on the right. Focus moves into the sheet when it opens and returns to the control that opened it. Escape, the close button and a tap on the scrim all close it.

**Skeleton row.** Same height as an item row. Two `sunken` bars (60% and 35% wide, 14px and 10px tall) and a `sunken` 56px square. No animation. On home's first load a skeleton block also stands in for the search box: 52px tall, full width, 6px radius, `sunken`.

**Token row, Token box and Button, danger.** Specified under [Settings and capture tokens](#settings-and-capture-tokens-use-17). Button, danger is also the confirming button of [Delete an item](#delete-an-item-use-45), of [Sign out everywhere](#sign-out-everywhere-use-48) and of [Delete your account](#delete-your-account-use-105), on its code view; it still never appears on a page itself, only inside a confirmation.

**Row Delete.** Specified under [Delete from a row (USE-214)](#delete-from-a-row-use-214). On a touch screen, a `danger` panel with a `background` trash icon and "Delete" that a swipe brings in over a row's end; with a mouse, a 44px trash icon button at the row's end. It is the one `danger` fill outside a confirmation: it shows only when the owner reveals it, and it opens a confirmation.

**Checkbox.** Specified under [Create an account (USE-106)](#create-an-account-use-106), section 3.

**Security check slot.** Specified under [Security check (USE-103)](#security-check-use-103).

**Button, outlined danger.** The outlined button with its label and its 20px icon in `danger` instead of `accent`; border `border-strong`, transparent fill, 48px tall, `body-sm` weight 500, 6px radius. Hover and pressed: `sunken` fill, and pressed it also shrinks (**Press**). Focus: the usual 2px `accent` outline. Label contrast 6.9 to 1 light, 9.1 dark. It opens the confirmation of an action that cannot be undone, and is used twice: "Delete item" at the end of the item page (USE-45) and "Delete account" at the end of Settings (USE-105).

**Busy button.** One rule for every button that shows a busy label, such as "Saving…", "Signing in…" or "Loading…" (USE-239):

* **Marked busy, never `disabled`.** From the press until the answer, the button has `aria-disabled="true"`. It never gets the `disabled` attribute, which takes focus off a button and drops it to the page.
* **Focus stays where the person pressed,** with a keyboard and with a screen reader, until the answer. The focus outline stays visible. After the answer, focus goes where the screen's design says. Where it says nothing, focus stays on the button.
* **A second press sends nothing.** A click or tap, Enter or Space on the button, and Enter in a field of the same form are all ignored until the answer. `aria-disabled` stops none of these by itself.
* **It looks as it does today:** the screen's busy label in `muted`, on the `disabled` fill for a primary or danger button. Hover and pressed colours don't show. The busy label's contrast is an open point ([Open points (USE-50)](#open-points-use-50)).
* **Controls that a screen locks while it waits** are marked the same way: `aria-disabled`, doing nothing, never `disabled`. Each screen names them, such as a sheet's other buttons, its close button or a switch. A field that waits is read-only.
* **`disabled` stays only for a button that can't be used for some other reason,** such as the add sheet's "Save" with nothing to save. This rule doesn't cover those.
* **A button that shows no busy label isn't covered.** Search's "Try again" puts focus in the search box when it is pressed, because the block it sits in goes when the search answers ([Keyboard and focus](#keyboard-and-focus)).

**Out-of-date notice.** Home's "This tab is out of date": heading, paragraph and an outlined "Reload" ([Home (USE-18)](#home-use-18), States). It takes the place of everything below the top bar on home, the item page, Settings and the delete-account page when a press or a search there finds the browser signed in to another account. Some screens add a sentence to the paragraph, such as "No device was signed out." Where focus goes and what a screen reader reads is one rule on all four screens (USE-248):

* **Focus moves to the heading** (`tabindex="-1"`, no visible outline) when the control that had it goes with the screen. That is the button or switch that was pressed, the search box, a row or a field, the top bar's "Back", "Settings" or Save, and anything in a sheet or confirmation that goes too, such as the edit sheet, a token sheet or "Sign out everywhere". Focus that was on the page itself moves there too. Focus never falls to the page.
* **Focus on something that stays, stays.** On an out-of-date page the top bar keeps only the wordmark, so focus moved there meanwhile stays there.
* **Closing the add sheet over it.** When the add sheet's own reply finds the tab out of date, the notice goes up behind the sheet and focus stays in the sheet. When the sheet then closes, by its close button, Escape or a tap on the scrim, nothing it could give focus back to is left, so focus moves to the heading.
* **Read once: the heading, then the paragraph.** The heading is described by the paragraph (`aria-describedby`), the screen's added sentence included. When the heading takes focus, the notice is not an alert, so a screen reader reads the heading, then the paragraph, once. When focus stays on the wordmark, the notice is an alert, as today. Behind the open add sheet it isn't an alert either: the sheet says the tab is out of date in its own words, and the notice is read when the sheet closes.
* **Before anything is painted.** Focus moves in the same task as the change that puts the notice up or closes the sheet, as in USE-240. Whether the notice is an alert is settled in that task too, before a screen reader learns of it.
* **Then "Reload".** From the heading, Tab goes to "Reload". The notice's words, its look and what "Reload" does stay as they are.

## Logo (USE-73)

The logo is **D1, Label holder**, chosen by the owner on 9 December 2026. It replaces the "Tucked page" placeholder icon (candidate 1 of USE-22).

**The mark.** A drawer front with a round thumb notch in its top edge, and a card-catalogue label holder with a label inside. The label's lower-right corner is clipped, like the old placeholder icon. It says "put it away, labelled, and find it again", which is what Tuckaway is for.

**The wordmark.** "Tuckaway" in sentence case, Newsreader Medium, with the font's own spacing, converted to outlines. The lockup is the mark followed by the wordmark.

The sources are SVG files on a 48-unit grid. Every coordinate is a multiple of 3, so every straight edge falls on a whole pixel at 16, 32 and 48 px.

### Geometry

| Part | 48-unit grid |
|---|---|
| App icon tile | 48 × 48, corner radius 10.5 |
| Drawer front | x 9 to 39, y 12 to 36, corner radius 3 |
| Thumb notch | Half circle, radius 6, centred on (24, 12) |
| Label holder (a hole in the front) | x 15 to 33, y 21 to 33 |
| Label (solid, inside the holder) | x 18 to 30, y 24 to 30, lower-right corner clipped by 3 |
| Maskable and monochrome icons | The mark drawn 90% size about the centre (24, 24). Its farthest point is 33.8% of the side from the centre, inside Android's 40% safe circle |
| Lockup | The drawer front is 1.3 times the wordmark's cap height and centred on it. The gap is half a cap height. Ratio 5.60 : 1 |

### Clear space

Let X be the width of the thumb notch, which is 40% of the drawer's width. Keep at least X of empty space on every side of the mark and of the lockup, measured at the size the mark is shown. Inside the app icon tile, the tile's own margin is the clear space. Nothing else goes on the tile.

### Minimum size

| Form | Smallest |
|---|---|
| App icon (tile) | 16 px. This is the favicon, checked at 1x and 2x |
| Mark alone | 16 px wide. Below that, use the app icon |
| Lockup | 18 px tall, about 100 px wide, where the cap height is about 12 px. Below that, use the mark or the app icon on its own |

### Colours

| Use | Mark | Wordmark | Background |
|---|---|---|---|
| App icon (both themes) | `#FAF7F2` on a `#2F5D50` tile | – | Any |
| Light | `#2F5D50` | `#1F1B16` | `#FAF7F2` or `#FFFFFF` |
| Dark | `#8FC7B4` | `#EFE9E0` | `#1A1714` |
| One colour, on light | `#1F1B16` | `#1F1B16` | Light |
| One colour, on dark or a photo | `#FAF7F2` or `#FFFFFF` | the same | Dark |

The label holder is a hole and shows the background. The label is solid, in the mark's colour. In one colour, keep it that way round: never fill the holder or hollow out the label. The app icon stays green in the dark theme, because a launcher icon does not change with the theme.

### Do not

* Draw the handle as a plain bar or a rounded pill. That is the generic version this replaced.
* Square off the thumb notch. With the label below it, the mark turns into the floppy-disk "save" icon.
* Add a folded-over page corner. That turns it into the generic document icon.
* Stretch, rotate, tilt, outline, add a shadow or gradient, or put the mark in a circle or another frame. Launchers and stores apply their own masks to the full-bleed files; do not add one yourself.
* Recolour the mark and the wordmark separately, except as in the colour table.
* Set the wordmark in live text in the lockup, or in any other font. (The app's top bar is separate: its "Tuckaway" stays live text in Newsreader.)
* Put the mark on a background where it has less than 3 : 1 contrast.
* Use the rounded-tile icon where a maskable icon is expected. Use the maskable file.
* Scale the mark inside the tile, except for the 90% maskable and monochrome versions.

### Files

The SVG sources are in `docs/design/logo/`, listed with where each goes in its README. The PNG and `.ico` exports were rendered from them by the designer. In the app:
* `public/icons/icon-192.png` and `icon-512.png` (`any`, rounded tile)
* `icon-maskable-512.png` (`maskable`)
* `icon-monochrome-512.png` (`monochrome`)
* `src/app/apple-icon.png` (180, full bleed)
* `src/app/favicon.ico` (16, 32, 48)

The Play Store icon (512, 32-bit PNG, full bleed) and the feature graphic (1024 × 500) are uploaded in Play Console. The social preview (1200 × 630) is for the landing site. The 1024 px master is kept for a future iOS app.

### Originality record (CLAUDE.md rule 6)

* **How it was made.** Round one had three hand-drawn directions: A Slip, B Paper T and C Nook. Round two generated concepts in Google Stitch, in the Tuckaway project with the Quiet Paper design system. The prompts described Tuckaway's idea and named no product. The owner picked Stitch's "Archival Drawer" and then the D1 redraw. The final artwork has new coordinates, drawn by hand on our grid. No Stitch output is used as artwork.
* **How it was checked.** The shapes were described in words and compared from memory with the marks of bookmarking and read-later products and of very well-known brands. No other product's logo, icon file or page was opened, traced or copied.
* **Result.** No match found. The nearest generic shapes are a card-catalogue drawer, a filing-drawer front and a name badge. The layout, with something at the top and a label below, is a distant cousin of the floppy-disk "save" icon. The round notch, the rounded front and the clipped label keep it apart, and the "Do not" list guards against drifting towards it.
* **Shapes avoided throughout:** a pocket with a downward chevron, a ribbon bookmark, a folder tab, a tray with an arrow, an envelope, a push pin, a paper plane, a chain link, stacked layers, a heart or star, and a page with a folded corner.
* **Not done.** A trademark search was not part of this issue. Whether to run one before the Play Store listing is the owner's decision.

## Sign-in (USE-12)

One page, `/sign-in`, with two steps. Step two replaces the form of step one; the wordmark and tagline do not move.

Layout: one left-aligned column, 24px side margins, starting 96px from the top. Wordmark in `display`, tagline 8px below in `body-sm` colour `muted`, heading 40px below in `heading`.

### Step 1: email

Stitch: Sign in - Email.

| Element | Text |
|---|---|
| Wordmark | Tuckaway |
| Tagline | Save it now, find it later. |
| Heading | Sign in |
| Field label | Email |
| Field placeholder | name@example.com |
| Helper | We'll email you a 10-digit code. There is no password. (USE-31; was "We'll email you an 8-digit code. …") |
| Button | Send code |
| Button while sending | Sending… |
| Quiet line, padlock icon | Private by default. Nobody else using Tuckaway can see what you save. (USE-106, the owner's decision of 16 December 2026; was "Private by default. Only you can see what you save.") |
| Error, address not valid | Enter a valid email address, like name@example.com. |
| Error, request could not be sent at all | Something went wrong. Check your connection and try again. |

### Step 2: code

Stitch: Sign in - Code, and Sign in - Code error.

| Element | Text |
|---|---|
| Heading | Check your email |
| Paragraph | Replaced in USE-31: see [1. Code step, the paragraph](#1-code-step-the-paragraph). Was "If this address has an account, a code is on its way. Codes can be requested once a minute." |
| Address line | the address typed, in `muted`, then an underlined link: Change |
| Field label | 10-digit code (USE-31; was "8-digit code") |
| Button | Sign in |
| Button while checking | Signing in… |
| Second button, waiting | Send a new code in {m}:{ss}, counted down in seconds from 1:00 to 0:01 (USE-119; 60 minutes in USE-31, counted down in minutes; "Send a new code in 0:42" in USE-12). See [2. "Send a new code" and the wait](#2-send-a-new-code-and-the-wait) |
| Second button, ready | Send a new code |
| Error, wrong or expired code | That code is wrong or has expired. |
| Error, not 10 digits | Enter the 10-digit code from the email. (USE-31; was "Enter the 8-digit code from the email.") |
| Notice, sign-in service busy | Added in USE-31: see [3. Code step, service busy](#3-code-step-service-busy) |

- The paragraph is the same whether or not the address has an account. Do not add wording that confirms an email was sent.
- The code is one field, not a box per digit, in the `code` style. Spaces typed or pasted are ignored; USE-31 also removes line breaks and invisible characters (see [4. Ten-digit codes and the field](#4-ten-digit-codes-and-the-field)).
- "Change" returns to step 1 with the address still filled in.
- After each request the second button is marked `aria-disabled` and does nothing when pressed, never `disabled`, so it keeps focus through the wait. Then it becomes "Send a new code". The wait is 60 seconds since USE-119; it was 60 minutes in USE-31, and 60 seconds before that. After it is used, the paragraph stays as it is and the wait restarts.
- On an error the code stays in the field, the field takes focus, and the message is announced to screen readers.
- Whenever a new code is requested, by "Send a new code" or by "Change" followed by "Send code", the code field is emptied and any error under it is removed. An old code and its error never show beside a newly sent code.
- While it reads "Signing in…", "Sign in" is a **Busy button** ([Components](#components)). It keeps focus, and neither a press nor Enter in the field sends the code again. The create path's "Continue" ("Checking…") and the review sign-in use this step, so they do the same. Where focus goes after the answer doesn't change.

### Sign-in email

| | |
|---|---|
| Subject | Your Tuckaway sign-in code |
| Body | Replaced in USE-31: see [5. Sign-in email](#5-sign-in-email). Was "Your Tuckaway sign-in code is {code}. It works once and expires in 10 minutes. If you didn't ask for it, you can ignore this email." |

Plain text, the code on its own line in a large size, no link and no image. Since USE-31 the password-reset email carries the code too, with the same subject: see [6. Reset email](#6-reset-email).

### Desktop

The same column, 400px wide, centred horizontally, starting 20% down the window. Nothing else changes.

### Do not approximate

- No password field anywhere. One "Create an account" link, shown only while sign-ups are open (USE-106); see [Create an account (USE-106)](#create-an-account-use-106). "Continue with Google" is specified in [Continue with Google (USE-119)](#continue-with-google-use-119). There is no other sign-in button.
- The wording of the paragraph and of the two code errors, which come from the architect's plan.
- Field text at 16px or more.
- Error shown with icon, text and border together.

## Continue with Google (USE-119)

Designed 9 December 2026 for USE-119 part 2, Google stage 1. The owner decided on 9 December 2026 (USE-119, answers 2 and 3) that an existing account can sign in with Google, and only with a Gmail or Google Workspace address. This replaces USE-12's rule "no social sign-in button anywhere" for this one button. Passwords stay out (answer 8), and there is still no "create account" link. No new Stitch screen: the button and the notices go into the existing sign-in layout, and this section gives every measurement.

Source for the button: Google's "Sign in with Google Branding Guidelines", https://developers.google.com/identity/branding-guidelines, read 9 December 2026 (the page shows no "last updated" date), and its asset bundle, https://developers.google.com/static/identity/images/signin-assets.zip, downloaded the same day. The button follows that page. Nothing is modelled on another product's sign-in screen (CLAUDE.md rule 6).

### Decisions

- **The email code stays the main way in.** "Send code" keeps the only filled `accent` button. The Google button is below it, after an "or" line, as wide as its content and in Google's neutral colours. Google's page asks that its button be "at least as prominently as other third party sign-in options". There are no other third-party options, so it can sit below the app's own sign-in.
- **The label is "Continue with Google".** It is one of the three labels Google's page allows, and it is true both for a first Google sign-in, which links Google to the account, and for later ones. "Sign up with Google" would be false, because no account is created.
- **Google's look inside the button, the app's look around it.** The fill, border, label colour, font and the G follow Google's page. The height, the focus ring and the spacing follow this file.
- **No separate notice for an address that isn't Gmail or Workspace.** The app can't tell such an address from any other failure: Supabase turns the database's refusal into a general error, and the app never reads the error's text. So "failed" explains the rule too.

### Where it goes

Step 1 of [Sign-in (USE-12)](#sign-in-use-12) only. Step 2 (the code step) and the app-code step are unchanged and show no Google button.

| Element | Position and style |
|---|---|
| "Send code" | Unchanged |
| "or" line | 24px below "Send code". The word "or" in `meta`, `muted`, centred, with a 1px `border` hairline filling the space on each side, 12px from the word. The hairlines are decorative |
| "Continue with Google" | 16px below the "or" line. Left aligned, as wide as its content, never wider than the column |
| Quiet line, padlock icon | 32px below the Google button (was 32px below "Send code") |

If the deployment has Google sign-in turned off, the "or" line and the button are not rendered, and the page is as before.

### The button

It is a link, not a form button: `/sign-in/google`, with the page's `next` value added when there is one. The architect's plan explains why it must not be a form.

| Part | Light theme (Google "Light") | Dark theme (Google "Dark") |
|---|---|---|
| Fill | `#FFFFFF` | `#131314` |
| Border | 1px `#747775`, inside | 1px `#8E918F`, inside |
| Label | "Continue with Google", `#1F1F1F` | "Continue with Google", `#E3E3E3` |
| Hover and pressed | An overlay of the label colour at 8% over the whole button, the G included (about `#EDEDED`) | The same overlay (about `#242425`) |

- **Height:** at least 3rem, which is 48px, as the app's outlined button. It grows with the label at larger text sizes.
- **Radius:** 4px, as in Google's rectangular button.
- **Padding:** 12px left of the G, 10px between the G and the label, 12px right of the label. These are Google's numbers for Android and web.
- **The G:** 20 by 20px, Google's standard-colour G, vertically centred. It keeps its size at every text size. Never monochrome, recoloured, redrawn or stretched, and never the older flat G.
- **Label:** Google Sans, weight 500, 0.875rem on a 1.25rem line (14/20px at the default text size), as Google's page says. Self-host it through `next/font/google` with weight 500 and the `latin` subset, loaded only on the sign-in page. It is downloaded at build time and served by the app, as Newsreader is. Fallback: the app's Geist stack.
- **Focus:** the app's 2px `accent` outline with a 2px offset.
- **Pressed:** Google's overlay, as on hover, and the button shrinks to 98% as every button does (**Press** under [Components](#components), USE-309). It doesn't change its words or disable itself. The label is Google's fixed text, and the browser shows that the next page is loading. Pressing twice starts the flow twice, which does no harm.
- **Contrast:** label 16.5 to 1 light and 14.5 to 1 dark. The border is 4.2 to 1 on `background` light and 5.6 to 1 on `background` dark. Its text says what it is, so it never relies on colour.

**The G file.** The G comes from Google's asset bundle, "Android + Web", "Show text=No, Shape=Square", in the Light and Dark themes. Use the PNG @2x or @4x, cut to the 20 by 20px square the G occupies in that button (x 10 to 30, y 10 to 30 at 1x). There is one file for each theme, because the G's square keeps that theme's fill. Don't use the bundle's SVG as it is: it draws the G's gradient with an inline `style` inside a `foreignObject`. The app's `style-src 'self'` blocks that, so the G would show without its colours. Use the SVG only if the developer shows it rendering identically under the production headers. Serve the files from the app, as `img-src 'self'` needs. They must load for a signed-out visitor, so add them to the proxy's list of public files. `alt=""`: the label names the link.

### Notices after Google

When the flow returns to `/sign-in?google=…`, one line shows above the "Sign in" heading, in the place and layout of the [done line](#after-signing-out-everywhere) from USE-48: 24px below the tagline and 24px above "Sign in", with no box, no close button and no fading. There is a 16px icon, then 8px, then line 1 in `label` weight 500, with line 2 under line 1's text in `meta` `muted`.

| `google=` | Icon and colour | Line 1 | Line 2 |
|---|---|---|---|
| `no_account` | info-circle, `foreground` | No Tuckaway account uses this Google address. | Try a different Google account, or sign in with an email code to the address your account uses. While sign-ups are open (USE-106): "Try a different Google account, or sign in with an email code. New to Tuckaway? Create an account with your email first." |
| `cancelled` | info-circle, `foreground` | Google sign-in was cancelled. | None |
| `failed` | error icon, `danger` (icon and line 1) | Google sign-in didn't work. | It works only with a Gmail or Google Workspace address that already has a Tuckaway account. Try again, or sign in with an email code. |
| `no_room` (USE-106; designer, 16 December 2026) | info-circle, `foreground` | Tuckaway couldn't sign you in just now. | If you already have an account, try again. If you're new, Tuckaway isn't taking new accounts right now. |

- **Any other value, or none,** shows no line.
- **"Cancelled" is not an error,** and neither is "no account": the person chose, or used an address with no account. Only "failed" and "stopped" (USE-116) use `danger`, always with the error icon and words; "no room" is not an error either.
- **Shown once.** After the line is drawn, `google` is removed from the address (with `next` kept), so a reload shows the plain page. The line goes when "Send code" or "Continue with Google" is pressed.
- **Only one line.** If a USE-48 marker is also present, the Google line wins.
- **Never in the line:** the address, Google's error text, or an error code.
- **Contrast:** `danger` 6.9 to 1 light and 9.1 to 1 dark; `muted` 5.6 and 6.9.

### Screen readers and focus

- The button is a link named "Continue with Google". The G image is `alt=""`. The "or" is read as the word "or", and its hairlines are hidden.
- A notice is drawn into the page's existing polite status region after load, as the USE-48 lines are, so it is announced once, line 1 then line 2. Example: "Google sign-in didn't work. It works only with a Gmail or Google Workspace address that already has a Tuckaway account. Try again, or sign in with an email code." Icons are hidden from screen readers. The words carry the meaning.
- Focus is not moved by a notice. It stays where the sign-in page already puts it, so the next Tab reaches the email field, then "Send code", then "Continue with Google".

### Phone, desktop, 320px, 200% text

- **Phone.** At 390px the button is about 195px wide, left aligned under the full-width "Send code". It is in the lower middle of the screen, in thumb reach. A notice adds two to four lines above the heading.
- **Desktop.** The same 400px column. Nothing else changes.
- **320px and 200% text.** The label wraps onto a second line inside the button. The button grows taller and stays inside the column, and the G stays 20px and centred. Notices wrap under line 1's text, with the icon top-aligned to line 1. Nothing scrolls sideways.
- **Dark theme.** Google's Dark button sits on `background` `#1A1714`, so its border is what shows its edge.

### Do not approximate

- The label "Continue with Google", exactly. No icon-only button, and never the word "Google" alone.
- Google's colours, 4px radius, padding and 20px standard-colour G, from Google's own files. The G is never drawn by hand, recoloured or made monochrome.
- The email code stays first and is the only filled button. The Google button is never full width and never `accent`.
- The notices' words, icons and colours: the four in the table above, and `stopped` in [8. Stopped account (USE-116)](#8-stopped-account-use-116). Only `failed` and `stopped` are in `danger`; `no_account`, `cancelled` and `no_room` are not.
- No Google script, font or image loaded from Google at run time.

### Open points

- **Decided: "failed" and "no account" stay apart** (the architect, 22 December 2026; USE-128, decision 198). Someone whose Google account uses a non-Gmail address they no longer hold can tell from them whether that address has an account. The sign-in service's own code request already tells anyone that about any address (threat 37), and, while sign-ups are open, "no account" is what sends someone new to create an account by email. The notices above are unchanged.
- **Stage 2** (sign-up with Google, USE-106) will need its own design: the terms box before the button, and USE-106's "sign-ups are closed" words. Not designed here. USE-106 designed sign-up by email only. A Google button on the create-account step is still not designed.

## Create an account (USE-106)

Designed on 16 December 2026 against main at `73d550e`. No Stitch render. The create-account step uses the sign-in page's own column and parts, with one new part, the **Checkbox**. Every state is specified below in words, from the tokens in this file. Copy in tables and quotes is exact. The owner accepted every recommendation on 16 December 2026; see "Decided by the owner" at the end of this section.

### Decisions (USE-106)

* **Its own step, reached by one link.** Sign-in stays as it is for existing users: no checkbox, no choice and no extra step. One line under it, "New to Tuckaway? Create an account", opens the create-account step at its own address. That way the landing page and the Play listing can link straight to it.

| Variant | What shows | Verdict |
| -- | -- | -- |
| A. A link under the sign-in form opens a create-account step | Sign-in as today, plus one line. The new step has the email field, the agreement box and "Send code" | **Taken.** Existing users see one more line and press nothing more. "Closed" and "full for now" are said to everyone on this step, and sign-in is never touched by them |
| B. One email step for both, with the agreement box always shown | The box on every sign-in | Not taken. It adds a tick to every sign-in, which the issue rules out. "Sign-ups are closed" could not be said on it without stopping existing users too |
| C. A first screen with two buttons, "Sign in" and "Create an account" | A choice before any field | Not taken. It adds a screen and a tap to every sign-in |

* **The same reply for every address.** After "Send code" the step shows the same code step whatever address was typed: a new one or one with an account (threat 37). Only states that are the same for everyone differ: closed, full for now, the bot check's refusal, and a request that never got through.
* **Agreeing is a box the person ticks.** It is never ticked for them, and pressing "Send code" is not taken as agreeing (owner question 1). The links to the terms and the privacy policy sit on their own line under the box, not inside its label, so a tap meant for the box never opens a page. A screen reader also hears the box's name without two links in it.
* **Closed is said before anything is typed.** The setting is the same for everyone, so the step says so as soon as it opens.
* **While sign-ups are closed, sign-in shows no "Create an account"** (owner question 4). Sign-in then looks as it does today. The create-account address still works and shows "Sign-ups are closed", for anyone who follows an old link.
* **No Google on this step.** Sign-up with Google is out of scope. The create-account step has no "or" line and no Google button.

### 1. Sign-in: the way in

Both lines below show only while sign-ups are open. The server draws the page knowing the setting.

| Where | Measurement and style | Text |
| -- | -- | -- |
| Email step | 24px below "Send code", or below "Continue with Google" when it shows. The words in `body-sm` `muted`, 4px, then a text button (a link): `accent`, `label` weight 500, underlined because it sits in a line of text, at least 44px tall. The padlock line follows 32px below, as before | New to Tuckaway? **Create an account** |
| Code step | 24px below "Send a new code". The same line | New to Tuckaway? **Create an account** |

* "Create an account" is a link to the create-account step, with `next` kept. It never carries the typed address: an address is never put in a URL. The create step opens with an empty field.
* On the code step it helps the person who typed a new address into sign-in and is waiting for a code that will not come. It shows for everyone, so it says nothing about any address.
* **Tab order:** after "Send code" (or after "Continue with Google"); on the code step, after "Send a new code".

### 2. The create-account step

At its own address, suggested `/sign-in/create`, inside the sign-in layout. It is the sign-in page's column: 24px side margins, starting 96px from the top; from 768px, the 400px column starting 20% down the window. The wordmark and the tagline are the same as on sign-in. Browser tab title: "Create an account · Tuckaway".

| Element | Measurement and style | Text |
| -- | -- | -- |
| Heading, the `h1` | 40px below the tagline. `heading` | Create an account |
| Share line, only when `next` is the share page | 8px below the heading. `body-sm`, `muted` | Create an account to see what was shared. Nothing is saved until you choose Save. |
| Email field | 24px below the heading or the share line. The Text field, as on sign-in | Label "Email". Placeholder "name@example.com". Helper "We'll email you a 10-digit code. There is no password." |
| Agreement | 20px below the field's helper (or its error). The **Checkbox** (section 3) | I'm 18 or over, I agree to the terms of use, and I've read the privacy policy. |
| Checkbox error, when it shows | 8px below the checkbox row. The Text field's error line: 16px error icon, `label`, `danger` | To create an account, select this box. |
| Links line | 4px below the checkbox row, or 8px below its error. Indented with the label's text (36px from the column's edge). Two links, 16px apart, each `label` weight 500, `accent`, underlined, at least 44px tall, each followed by a 16px external-link icon | Terms of use / Privacy policy |
| Security check (USE-103) | 16px below the links line, only while Cloudflare shows its box; otherwise nothing and no space. See [Security check (USE-103)](#security-check-use-103) | Cloudflare's |
| "Send code" | 24px below the links line. **Button, primary**, full width | Send code / Sending… |
| Back to sign-in | 24px below the button. The same line style as in section 1 | Already have an account? **Sign in** |
| Padlock line | 32px below. As on sign-in | Private by default. Nobody else using Tuckaway can see what you save. (owner question 5) |

* **The links** open the terms and the privacy policy in a new tab. That way the typed address and the tick are still there on return. In the installed app, a new tab opens in the browser. Each link's name is its words, then " (opens in a new tab)" as visually hidden text. The icon is hidden from screen readers.
* **"Sign in"** goes back to the sign-in email step, with `next` kept.
* **Return in the email field** does the same as "Send code".
* **"Send code" is always enabled.** It checks the field and the box in the browser first. A disabled button would not say why, as on the token sheet.
* **USE-169:** this links line is unchanged. It uses the shared `PolicyLink` in `accent`, with "Terms of use" first; see [Policy links (USE-169)](#policy-links-use-169).

### 3. Checkbox (new component)

A native `input type="checkbox"`, drawn with `appearance: none`, inside a `label` that holds the box and its text.

| Part | Spec |
| -- | -- |
| Box | 24 by 24px, fixed in px at every text size, as the switch is. 6px radius (`radius-control`). Top-aligned with the first line of the text |
| Off | `surface` fill and a 2px `border-strong` border. With a mouse over it: `sunken` fill |
| On | `accent` fill and border, with a 16px check mark (the existing check icon, 2px stroke) in `on-accent` |
| Text | 12px right of the box. `body-sm`, `foreground`. It wraps under itself, never under the box |
| Row | The whole `label` is the touch target. It is at least 44px tall, with 10px above and below the box when the text is one line |
| Focus | The 2px `accent` outline with a 2px offset, around the box, for keyboard focus |
| Error | A 2px `danger` border on the box (on as well as off) and `aria-invalid="true"`. The error line under the row is the box's description. The error clears when the box is ticked |
| Contrast | The border is 3.5 to 1 on `background` in light and 4.7 in dark. The on fill is 7.0 and 9.4. The check on `accent` is 7.5 and 8.5 |

Space toggles it. It is never ticked for the person, by default or from a stored value.

### 4. Answers to "Send code"

| Answer | What shows |
| -- | -- |
| Not a valid address | Field error: "Enter a valid email address, like name@example.com." Focus goes to the field |
| Box not ticked | Checkbox error: "To create an account, select this box." Focus goes to the box. The browser checks this before sending. If the server refuses for the same reason, it shows the same thing |
| Both | Both errors. Focus goes to the field |
| Any answer from the sign-in service, for any address | The code step (section 5). Nothing on it changes with the answer. This covers a code sent, an address that already has an account, a request within the minute and any other refusal except the bot check's (the next rows) |
| Sign-ups closed | The closed view (section 7) replaces the step |
| Full for now (USE-104): `full_hour`, `full_day`, `full_month` | The full view (section 7) replaces the step. The same for every address |
| The bot check refused, or too many requests from this network (USE-103) | Under the email field, as a notice, not a field error: "Tuckaway couldn't send a code just now. Wait a few minutes, then try again." When the browser sent no token, the security check's own answers apply instead. Focus stays on "Send code". See [Security check (USE-103)](#security-check-use-103), section 4 (designer, 17 December 2026; replaces "field error, with focus on the field" of 16 December) |
| No usable answer | Field error: "Something went wrong. Check your connection and try again.", as on sign-in |

### 5. The code step on this path

It is the sign-in code step (USE-12, USE-31 and USE-119), with these differences only:

| Element | Text |
| -- | -- |
| Heading | Check your email (unchanged) |
| Paragraph, 16px below the heading, `body-sm` `foreground` | Look in your email for a code from Tuckaway. A code works for 10 minutes, and a new code replaces the one before it. Try the newest code you have first, then any that arrived at the same time. |
| Spam line, 8px below the paragraph. `meta` `muted`, 16px info icon | If it isn't there in a few minutes, look in your spam folder. |
| Primary button | Continue |
| Primary button while checking | Checking… |

* **"Look in your email for"** asks the person to look. It does not promise that a code was sent, which would be untrue after a refusal (USE-31's rule). It reads the same for every address.
* **"Continue", not "Create account".** An address that already has an account signs in to it from here (see assumption A2). "Create account" would be untrue then.
* **"Change"** goes back to the create step with the address and the tick kept.
* **"Send a new code"** asks again on this path, with the same wait (60 seconds, counted down as m:ss) and the same words.
* No "New to Tuckaway?" line on this step.

### 6. Answers to "Continue"

| Answer | What shows |
| -- | -- |
| Not 10 digits, wrong or expired, busy, stopped account, no usable answer | As on the sign-in code step, word for word |
| Signed in | `next`, or home. A new account lands on home's first screen (USE-107) |
| An existing account with the authenticator app on | The app-code step, as after sign-in |
| Sign-ups closed after the code was sent, for an address with no account | The closed view. This may differ by address, because whoever entered the code has just shown the address is theirs (for the architect to confirm against threat 37). **Words and style (designer, 16 December 2026):** the architect confirmed it, and added that the code is not used up, so it still works for its 10 minutes if a place opens; the words don't promise that, as the closed view promises nothing. So the code step stays, and the answer shows under the code field. The app knows only that the sign-in service answered 500 while sign-ups were full or closed, so an existing account that meets a passing failure then gets the same words, and they hold for both: "Tuckaway couldn't sign you in just now. If you already have an account, try the same code again. If you're new, Tuckaway isn't taking new accounts right now." Drawn as the field's other answers are, not as a paragraph: a 16px info-circle icon (hidden from screen readers), top-aligned with the first line, then 8px, then the text in `label` size, weight 400, `foreground` (the busy notice's layout with the info icon and `foreground`). Not an error: no `danger`, the field's border unchanged and not marked invalid; announced by the field's alert region, and focus goes to "Continue". |

### 7. Sign-ups closed, and full for now

Each view replaces the heading and everything below it. The wordmark and the tagline stay. The layout: heading (`h1`); 16px; paragraph, `body-sm` `foreground`; 24px; "Sign in", **Button, primary**, full width, a link to the sign-in email step with `next` kept. The full view uses the closed view's layout and parts.

| Element | Sign-ups closed (`closed`, `full`) | Full for now (`full_hour`, `full_day`, `full_month`; USE-104, designer, 16 December 2026) |
| -- | -- | -- |
| Heading | Sign-ups are closed | Sign-ups are full for now |
| Paragraph | Tuckaway isn't taking new accounts right now. If you already have an account, sign in as usual. | Tuckaway can't take more new accounts at the moment. {When} If you already have an account, sign in as usual. |
| Button | Sign in | Sign in |

{When}, by the reply's reason:

| Reason | {When} | When `resetsAt` is missing, can't be read, or isn't later than the browser's clock |
| -- | -- | -- |
| `full_hour` | Try again in about an hour. | The same |
| `full_day` | Try again after {time}. For example "5:30 tomorrow" or "5:30 today" | Try again tomorrow. |
| `full_month` | Try again after {time}. For example "5:30 tomorrow", or "5:30 on 1 January" when it is further away | Try again next month. |

* **When they show.** The closed view shows when the page is drawn while sign-ups are closed or the accounts are full, and when "Send code" or "Continue" is answered that way while the page is open. A full view shows only when "Send code" is answered with one of the three reasons. The page itself is drawn from the settings alone, so it never opens on a full view. Both are the same for every address, typed or not.
* **The owner's switch, the account cap (USE-106) and USE-108's latch show "Sign-ups are closed".** The words name none of them and say nothing about when it opens. The server answers these first, so a full view never shows while sign-ups are closed or the cap is reached.
* **One heading for the three full states.** Which limit was reached doesn't help the reader. The heading has no "today" or "this month": the limits run on UTC, so a calendar word there can contradict the local time under it.
* **"After", not "from".** Unlike Limits, another limit can still apply at that moment, so the words say when to try and don't promise that sign-up opens.
* **`{time}` for `full_hour`:** none. The hour is a rolling 60 minutes, so it can open sooner or stay full longer; "in about an hour" holds either way.
* **`{time}` for `full_day`:** `localTime(resetsAt, now)`, by the Limits rules: the browser's time zone and clock style ("5:30 AM tomorrow" in a 12-hour locale), "today" or "tomorrow" from the browser's calendar, never "midnight", never UTC. Check `resetsAt` before calling it: `localTime` returns "tomorrow" for an unreadable time, which would read "after tomorrow".
* **`{time}` for `full_month`:** `localDateTime(resetsAt, now)` in `src/lib/limits/limits.ts`. Today or tomorrow by the browser's calendar: `localTime`'s form. Otherwise "{time} on {date}": the time as `localTime` writes it, and the date as `Intl.DateTimeFormat(locale, { day: "numeric", month: "long" })` gives it, so "5:30 on 1 January" (en-GB) or "7:00 PM on December 31" (en-US). No weekday, no year, and the month always spelled out.
* **Drawn in the browser only.** A full view appears after the reply, in the browser, so the time is always local. If a full view is ever drawn on the server, it uses the fallback sentence, never a time worked out on the server.
* **No number, no limit and no count,** in the words or anywhere on the page.
* No icon and no `danger`. Nothing is broken, and the words carry it.
* The typed address is dropped when a view replaces the form.
* **The code step has no full answer.** "Send a new code" isn't gated by the state, and "Continue" counts only `full` and `closed` as no room (section 6). "Change" and then "Send code" can meet a full state, and then show its view.
* **At 320px and 200% text** the full view's heading takes about three lines and its paragraph about ten (eleven with a month date). The page scrolls down; nothing scrolls sideways.

### 8. Focus and announcements

* **On arrival** nothing is focused, as on sign-in. The heading is the first thing after the tagline.
* **Errors** are announced from the field's and the box's alert regions, as on sign-in. Focus goes as in section 4.
* **The checkbox** is named by its label text: "I'm 18 or over, I agree to the terms of use, and I've read the privacy policy." Its error is its description while it shows.
* **A view that replaces the form after a reply** moves focus to its heading (`tabindex="-1"`, no visible outline). The paragraph is read next. This is USE-49's rule for the timed-out view.
* **Never in an announcement or an attribute:** the typed address. It is page text on the code step only, as on sign-in.

### 9. Phone, desktop, 320px, 200% text and dark theme

* **390px.** The column is 342px. The box's text runs to two lines. "Send code" sits at about two thirds of the screen's height, in thumb reach, and the whole step fits in one screen on an 844px-tall phone.
* **320px.** The column is 272px and the box's text runs to three lines. The two links fit on one line. Nothing scrolls sideways.
* **200% text.** The side margins grow with the text, as on sign-in. At 320px the column is 224px and the box's text column is 188px. The text wraps to about eight lines, and the box stays 24px, top-aligned with the first line. The two links stack, each on its own line. Every button grows with its label. The page scrolls; nothing is cut.
* **Desktop.** The 400px column. Nothing else changes.
* **Dark theme.** Tokens only. The box is off: `surface` `#24201C` with a 2px `#8C8275` border. On: `#8FC7B4` with a `#12241E` check. The links are `#8FC7B4`, 9.4 to 1.

### 10. Do not approximate

* Existing users' sign-in has no box, no extra screen and no extra press. Its only change is the "New to Tuckaway?" line, shown while sign-ups are open.
* The box is never ticked for the person, and the links are not inside its label.
* Every address gets the same code step after "Send code". Only closed, full for now, the bot check's refusal and "never got through" differ, and these are the same for everyone.
* "Look in your email for a code from Tuckaway", never "a code is on its way" or "we sent".
* "Continue" on this path's code step, never "Create account".
* The closed view names no reason and no date. The full view names no number and no limit, and says "after", never "from".
* No address in a URL, an announcement or an attribute.

### 11. For the architect and developer (USE-106): what the screens assume from the server

* **A1.** One deployment setting says whether sign-ups are open. The sign-in page and the create step are drawn knowing it. Nothing per address is known before the code is entered.
* **A2.** "Send code" on the create path gives the same reply for every address. Recommended: an address that already has an account gets its usual sign-in code and lands in its own account after "Continue". If instead it gets no code, add this line under the spam line, for everyone: "Already have an account with this address? No code is sent for it here. Sign in instead."
* **A3.** No account is usable, listed or counted before its code is entered. If the account is made when the code is sent, it holds nothing and goes if it is never confirmed.
* **A4.** The answers named in sections 4 and 6 exist as distinct answers: `closed`, `full_hour`, `full_day` and `full_month` (USE-104), each with `resetsAt`, the box refused, and "never got through". Every other answer to "Send code" reads as sent.
* **A5.** The terms and privacy policy addresses are deployment settings (USE-99). The create path is offered only when both are set. The server records that the box was ticked, with the date of the terms and policy versions agreed to. The screen shows none of this.
* **A6.** The USE-103 security check is invisible for most people. When Cloudflare shows its box, it goes in the place given in section 2 (designer, 17 December 2026: see [Security check (USE-103)](#security-check-use-103)).
* **A7.** The email is the existing sign-in email, word for word (`magic_link.html`). If the chosen mechanism sends the "Confirm signup" template instead, that template gets the sign-in email's subject and words.
* **A8.** The sign-in page needs no other change. The `no_account` Google notice gains its new line 2 while sign-ups are open (see the edits below).

### Decided by the owner (USE-106, 16 December 2026)

1. **A box to tick**, not a sentence by the button.
2. **The box's words:** "I'm 18 or over, I agree to the terms of use, and I've read the privacy policy."
3. **The closed view promises nothing:** "Tuckaway isn't taking new accounts right now.", with no date and no waiting list.
4. **"Create an account" is hidden on sign-in while sign-ups are closed.**
5. **The padlock line,** on sign-in and on this step, is "Private by default. Nobody else using Tuckaway can see what you save." Home's padlock line was removed in USE-107; the AI note replaces it.

### Built in USE-106

* The step is at `/sign-in/create`. The answer named "full" in the server's reply (the cap of 30 accounts) shows the closed view, as section 7 says for the account cap. The full-today view and its words are left for USE-104, and the bot check's place for USE-103.
* A2 is built as recommended: an address that already has an account gets its usual sign-in code and signs in to its own account.
* A3: the account is made when "Send code" is pressed, confirmed and holding nothing. It is used only with the code, stops counting toward the cap after an hour, and is then removed by the scheduled run.
* A7: no email is sent by making the account. The code comes from the browser's own code request, so it is the sign-in email, word for word.
* Section 6's last row cannot happen: the account exists once "Send code" is answered, so "Continue" signs in to it.

## Security check (USE-103)

Designed on 17 December 2026 (designer) against main at `512fac6`, with #142 (USE-104) and #143 (USE-105). Cloudflare Turnstile guards every email-code request and account creation (decision 137). Stitch: Sign in - Email, security check showing (a plain box stands in for Cloudflare's frame). Copy in tables and quotes is exact.

### Decisions

* **Most people see nothing.** No placeholder, no reserved space, no spinner, and no words, unless Cloudflare asks for a check or a request fails because of it.
* **The box sits directly above the button that needs a token,** and is one element that stays mounted while the step or view changes.
* **The check never disables a button.** The browser never decides: a press always ends in a request, with or without a token.
* **One wording for every server-side refusal,** "Tuckaway couldn't send a code just now. Wait a few minutes, then try again.", shown as a notice, because it says nothing about the address.
* **Two answers from what the browser itself knows,** shown only after a refusal: the check wasn't finished, and the check didn't load. Neither depends on the address.
* **A refused "Send a new code" stays on the code step,** because a code the person already has still works.

### 1. Settings

Mode **Managed** (Cloudflare dashboard). `appearance: interaction-only`, `execution: render`, `size: flexible`, `theme: auto`, `language: en`, `action` `sign_in` / `sign_up` / `delete_account`, `refresh-expired: auto`, `refresh-timeout: auto`, `retry: auto`, `feedback-enabled: false`, `response-field: false`, `tabindex` and `offlabel-*` left at their defaults. Cloudflare's box is never styled, wrapped, framed or recoloured.

### 2. Places

| Page and step | The slot | Then |
| -- | -- | -- |
| Sign-in, email step | 16px below the email field's helper or message | "Send code" 24px below |
| Sign-in and create, code step | 16px below "Sign in" / "Continue" | "Send a new code" 12px below |
| Create account | 16px below the links line | "Send code" 24px below |
| Delete account, view 1 | 16px below the code line | The error area and "Email me a code", spacing unchanged |
| Delete account, view 2 | 16px below the warning line, above the whole button group at every width | The error area and the buttons, spacing unchanged |

* Empty or hidden, the slot has no height and no margin. Margins follow its rendered height.
* Width: the column's. On the delete page, at most 400px from 768px, left aligned.
* The slot moves between steps without being removed. Never with CSS `order`.

### 3. Buttons

* Gated buttons ("Send code", "Send a new code", "Email me a code") are never disabled by the check. A press before the token is ready shows "Sending…" while it waits, up to 30 seconds.
* Busy uses `aria-disabled`, never `disabled`, so focus stays on the button through the wait.
* "Send code" on the create path waits for two tokens in turn, under one "Sending…".

### 4. Words

| Where | Text | Look |
| -- | -- | -- |
| Waiting line: 8px below Cloudflare's box, while a gated press waits on a box that isn't finished. Polite status region, announced once | Finish the security check above to send the code. | Info answer: 16px info-circle, `label` 400, `foreground` |
| Sign-in and create: refused, box showing and not finished | Tuckaway couldn't send a code, because the security check wasn't finished. Finish the check, then try again. | `info` |
| Sign-in and create: refused, the check didn't load, was in error, or the browser is unsupported | Tuckaway couldn't send a code, because the security check didn't load. Reload the page and try again. If a content blocker is on, allow challenges.cloudflare.com. | `refusal`: 16px error icon, `danger` |
| Sign-in and create: refused, any other way | Tuckaway couldn't send a code just now. Wait a few minutes, then try again. | `notice`: 16px clock, `pending` |
| Delete page: refused, box not finished | Couldn't send a code, because the security check wasn't finished. Nothing was deleted. Finish the check, then try again. | The view's error area |
| Delete page: refused, the check didn't load | Couldn't send a code, because the security check didn't load. Nothing was deleted. Reload the page and try again. If a content blocker is on, allow challenges.cloudflare.com. | The view's error area |
| Delete page: refused, any other way | Couldn't send a code right now. Nothing was deleted. Wait a few minutes, then try again. (USE-105's busy words) | The view's error area |

* **Precedence:** never got through, then check not finished, then check didn't load, then later. One message at a time.
* The two check answers need a widget on the page and a refusal. While Supabase's CAPTCHA is off, a request without a token succeeds and nothing is said.
* On sign-in and create they go under the email field in place of its helper, or 8px below "Send a new code" on the code step. They don't mark the field as wrong. They are announced from an alert region, and focus stays on the button that was pressed.
* **Exception:** if Next doesn't expose Vercel's 429 on `startSignUp` without reading error text, the create step shows "Something went wrong. Check your connection and try again." for it.

### 5. "Send a new code" refused

The code step stays. The code field keeps its text. The answer goes 8px below "Send a new code". After "later", the wait restarts at 1:00; after the two check answers the button is usable at once. It is cleared by the next "Send a new code" or by "Change".

### 6. Focus and screen readers

* The frame sits in the tab order where the slot is, just before the button it gates, and only while the box shows. When hidden, it is unreachable (the slot is `inert` if Cloudflare's hidden frame can still be reached).
* Shown, the slot is `role="group"` named "Security check". Cloudflare's frame title and labels are its own, in English.
* The box appearing is not announced. The waiting line and the answers are, once each. Never the token, the address or Cloudflare's error code. Focus is never moved into the frame.

### 7. Sizes and themes

* `flexible` fills the column where it is at least 300px wide: 342px at 390px, 400px on desktop. Narrower than that, which includes 320px phones (a 272px column) and most phones at 200% text, the box is `compact`, 150 by 140px, at the column's left edge. The size is chosen once, when the widget is drawn, with no re-render on resize (checked with the real widget and Cloudflare's test site key on 17 December 2026: `flexible` overflowed the 272px column by 4px).
* `theme: auto` follows the system, as the app does. Our words use tokens only: `foreground` 16.0 and 14.8 to 1, `pending` 6.7 and 9.3, `danger` 6.9 and 9.1.

### 8. Do not approximate

* No placeholder, spinner, reserved space or words of ours while the check is invisible.
* The box is directly above the button that needs the token, never above "Sign in", "Continue", "Delete account" alone or "Continue with Google". Delete view 2 is the one exception: above the whole group.
* No border, card or colour of ours around Cloudflare's box, and no change to its title or labels.
* A gated button is never disabled by the check, and busy is `aria-disabled`.
* The "later" words exactly, as a notice, never marking the field.
* The check answers only after a refusal, and only one message at a time.
* A refused "Send a new code" never leaves the code step and never empties the code field.

## Home (USE-18)

Layout, top to bottom: top bar; search box; section label "RECENT" in `caps`, colour `muted`, with a hairline below; the item rows; "Show more"; the Save button floating at the bottom right. The list has 6rem (96px at the default text size) of bottom padding so the Save button never covers the last row, at any text size. The Save button also never covers the control that has focus (USE-184; see the Save button under [Components](#components)).

The search box sits 12px below the top bar and the section label 16px below the box. While the box holds a query the section label and rows show search results instead; see [Search](#search-use-20). In the empty state there is no search box.

The top bar's only action on a phone is a text button, "Settings", in `muted`. It opens the settings page, where "Sign out" now is. See [Settings and capture tokens](#settings-and-capture-tokens-use-17).

### States

| State | What shows |
|---|---|
| Loading, first visit | Top bar, a skeleton block in place of the search box, section label, six skeleton rows. The Save button works |
| Empty | The guide: see [First screen: ways to save (USE-107)](#first-screen-ways-to-save-use-107). No section label and no search box. |
| Loaded | Stitch: Home - Loaded. Newest first |
| More to load | An outlined "Show more" button, full width, 16px below the last row |
| Loading more | The button reads "Loading…" and is a **Busy button** ([Components](#components)): it keeps focus, and a press sends nothing. After a failure it doesn't move either: see below |
| No more | No button and no message |
| Could not load | In place of the list: heading "Couldn't load your items", paragraph "Check your connection and try again.", outlined button "Try again". If items were saved in this visit, they are listed first under the section label "Saved in this visit", and the error block follows 40px below the last row. The search box stays above all of it |
| Could not load more | Rows stay. Below them, error icon and "Couldn't load more." in `danger`, then the "Show more" button reading "Try again" |
| Signed out while loading more | Rows stay. Below them, error icon and "You've been signed out. Sign in again to see more." in `danger`, then a text button "Sign in again" in place of "Show more" |
| The tab is out of date | The browser has become signed in to another account in another tab, and this tab pressed "Show more" or saved. The notice replaces everything below the top bar (a search box, when there is one, goes too): heading "This tab is out of date", paragraph "You're signed in to a different account now. Reload to see that account's items.", outlined button "Reload". All item data held in the page is dropped and no rows of either account are shown. Focus moves as the **Out-of-date notice** says ([Components](#components)). Copy reviewed by the designer |
| Offline | Not part of USE-18. A later issue adds a line under the top bar |

**"Try again" after a failure** (USE-239). A line shows above the button after a failed press, such as "Couldn't load more." or the minute's line ([Limits](#limits-use-100-use-101-use-102-use-116-use-189), section 0), and the button reads "Try again". When it is pressed:

* **Nothing moves while it loads.** The line's words go, but its space stays at the height it had, with the gap below it. The button, now "Loading…", stays exactly where it was, at 320px with 200% text too. Nothing in that space is shown or read.
* **The answer shows in that space.** A line that comes back is put in afresh, so a screen reader says it as it does today, even when its words are the same. If the answer needs more or less room than the line before it, what is below moves then, once. New rows show above, as today, and the day's line and the signed-out message take the button's place, as today.
* **Until now** the line went at the press, so the button moved up under the finger: by 32px at 320px, and by 102px with 200% text. After the minute's line, by 51px and 181px.

**Where focus goes when "Show more" goes** (USE-240). Focus never falls to the page. It moves only if it was on the button:

* **The last page comes:** the button goes, and focus moves to the first new row, where the rows just loaded start. If that page brought no row, focus moves to the last row.
* **Signed out:** "Sign in again" takes the button's place, and focus moves to it, as the item page's picture does (USE-148). The message above it is read out as today.
* **The day's line** takes the button's place and its focus, as [Limits](#limits-use-100-use-101-use-102-use-116-use-189) says.
* **A page that isn't the last, a failure and the minute's line** leave the button in place, and it keeps focus.
* Focus is moved in the same task as the change that removes the button, before anything is painted. Nothing new is announced: a screen reader reads the row or the link that takes focus.

"Show more" is a button, not automatic loading on scroll, so the page never moves on its own and the end of the list can be reached. The one move it makes follows the person's own press. On a phone, if "Couldn't load more." or the minute's line would push "Try again" under the floating Save button, the page moves just enough to keep it clear (USE-258; see the Save button under [Components](#components)).

Coming back from an item, home shows what it showed before: the same rows with every loaded page, at the same scroll position, with focus on the row that was opened. This is kept in memory only. It is the same once the router has let home go: see [Home made again (USE-193)](#home-made-again-use-193). Where focus goes on a Back from any other page, and when the control it would go to is gone, is in [Focus when home is shown again (USE-188)](#focus-when-home-is-shown-again-use-188).

### Focus when home is shown again (USE-188)

*Designer, 22 December 2026.* This covers home shown again by a step through history: Back or Forward, by the browser, the system's back gesture or an item's "Back". Arriving at home by a link, such as the wordmark or Settings' "Back", is unchanged: focus goes where home puts it on arrival.

1. **Focus goes back to the control on home that led away.**
   * That is the row that was opened, the top bar's "Settings", the import row, or a link in the guide for an empty library.
   * It doesn't matter how many pages the person went through. Two steps back through history from the import page, through Settings, land on "Settings". (Settings' own "Back" is a link, so it arrives as above.)
   * So the row that was opened takes focus only on the Back from its own item. A later Back from Settings goes to "Settings", even though that row was opened earlier in the visit.
   * Going Forward to the item and Back again still lands on its row, as before.
2. **The page doesn't move.** Home comes back at the scroll position it was left at (USE-154), so the control is where the person left it.
3. **When that control is gone:**
   * A row that was deleted, or that has folded into the import row (USE-161): the row that took its place, else the row above. If no row is left, the empty state's heading or the "No matches" line. This is the rule after a delete ([Delete an item (USE-45)](#delete-an-item-use-45)), now for any row that is gone.
   * Any other control, such as a guide link once the list has replaced the guide: the page's heading "Saved items". It is hidden from view, takes focus by script only (tabindex -1), and shows no outline.
   * **A link in the guide, on a Back to an empty library.** Home that was empty shows the loading list until its answer is in (USE-154), so the link isn't there yet. Focus waits on the heading "Saved items". When the answer is drawn, if focus is still on the heading, it goes back to the link. If an import has started, it goes to the import row instead, which leads to the same page. If rows came instead, focus stays on the heading. If the person moved focus meanwhile, it stays where they put it. A screen reader may say the heading and then the link.
4. **After home's answer.** Home reads its list again when it is shown (USE-154). If the answer takes away the control that has focus, such as a row that folds, focus moves at once as in 3. Focus never falls to the page itself (`body`), in a production build or under StrictMode.
5. **Nothing new is announced.** The screen reader reads the control that takes focus. A row that folded says nothing, as home says nothing about its other changes on return (USE-154). After a delete, "Item deleted." is still announced once (USE-45).

| Variant | Where focus goes on a Back | Verdict |
|---|---|---|
| A | The control that led away from home, with the rule above when it is gone | **Taken.** It is where the person was. A browser does the same when it restores a page from its cache. On a Back from Settings it is "Settings", so a row that folds can't take focus with it. The product owner recommended it (USE-192) |
| B | Always the row that was opened, else the row that took its place | Not taken. On a Back from Settings it puts focus deep in the list, where the person wasn't |
| C | The section label "Recent" | Not taken. In a long list the person loses their place, and the label isn't focusable today |

### Home made again (USE-193)

*Designer, 22 December 2026.* The router keeps home for a while after it is left. Once three other pages have been opened it lets home go, and a step back through history makes home again. Until now, home made again showed only its first page: the rows from "Show more" were gone, and so was the person's place among them.

From USE-193, home made again shows its list exactly as home kept by the router does. The person can't tell from the list which of the two happened. There is no new state and there are no new words.

Stitch: Home - Made again, back at the place (C) (USE-193), and Home - Made again, back from Settings (USE-193). The focused row's outline is the row's own, as built: 2px `accent`, 2px inside the row's full width. Stitch draws it inside the side padding.

1. **The same rows, at once.** Home draws every row it showed when it was left, the pages from "Show more" included, in its first frame, however long the list was. A list longer than 150 rows comes back whole (the product owner's note on Done when 3, 22 December 2026). There is no loading list, and the list doesn't grow while the person watches.
2. **The same place.** Home comes back at the scroll position it was left at, as a kept home does. The control that led away (USE-188, rule 1) is where the person left it on screen: a row opened far down the list is at the same height in the view, and when home was left from the top bar, as by "Settings", home shows from the top. The place is there in the first frame the person sees: they never see the top of the list and then a jump. If the window's width or the text size has changed meanwhile, the place can shift a little, as it does for a kept home, and focus is still on that control.
   * For the developer: no script places the view. Home is drawn with the same rows, and so the same height, in its first frame, and the browser puts the view back where it was, as it does for a kept home (the plan on USE-193).
3. **The same focus.** As [Focus when home is shown again (USE-188)](#focus-when-home-is-shown-again-use-188): on the control that led away, with its rule 3 when that control is gone. The row opened is the one that has the outline, at its place.
4. **Then up to date, as a kept home is** (USE-154, and USE-190 for how many pages that reads). What was saved meanwhile joins at the top, the rows on screen don't move, and nothing says so. With no answer, a refusal or no connection, home stays as it was drawn. After more than five pages (150 items) were saved meanwhile, the list starts over from the newest, as it does for a kept home. A row deleted meanwhile goes as it does for a kept home. If it had focus, focus moves as USE-188's rule 3 says.
5. **In memory only, for one account, for the life of the page.** The rows are held in the page's memory, for the account they were read for, never in the browser's storage or the address. A reload, a sign-in, a sign-out or closing the tab drops them, and so do a page drawn for another account and "This tab is out of date". Home then starts from its first page, as it does today.
6. **Only a step through history uses them:** Back or Forward, as in USE-188. Home reached by a link, such as the wordmark, is drawn as it is today.
7. **When a search was on screen as the router let home go,** home made again shows the search, as a kept home does: see [Home made again with a search (USE-249)](#home-made-again-with-a-search-use-249).

Not part of this:
* A new design for what shows above the list. The import row, its estimate, the paused notice and the image allowance's notice come back with the rows, as home held them, so that the first frame has the same height (rule 2). They are then brought up to date as on a kept home (rule 4). The invitation and the other notices show as they do today when home is made again.

| Variant | Home made again with rows from "Show more" | Verdict |
|---|---|---|
| A | The rows it showed, held for the life of the page, drawn at once at the place | **Taken** (the architect agreed to hold the rows in the page's memory, 22 December 2026). It looks the same as a kept home, in every state. A read that fails changes nothing on screen, as for a kept home |
| B | The loading list under the search box while home reads its pages again, up to five, then the list at the place | Not taken. A loading list where the person expects their list, a row more than five pages down can't come back, and a read that fails needs a state of its own: the rows read so far with "Couldn't load more." and "Try again" |
| C | The first page at once, then the rest added below as it is read | Not taken. The place can't be set until the reading reaches it, so the view jumps, or the person starts at the top and focus is far below them |

### Home made again with a search (USE-249)

*Designer, 22 December 2026.* Results open their item, and Back brings the search back: the same query, the same results, the same place, with focus on the result that was opened ("Returning to a search" in [Built in USE-21](#built-in-use-21)). That held only while the router kept home. Once it let home go, home made again showed its list instead, and the person had to type the search again and find their place.

From USE-249, home made again shows the search exactly as a kept home does. The search is held with home's rows ([Home made again (USE-193)](#home-made-again-use-193)). There is no new state and there are no new words.

Stitch: no new screen, because nothing new is drawn. What shows is Search - Results, or Search - Best 50, with the opened result focused as in Home - Made again, back at the place (C) (USE-193).

1. **The same search, at once.** The box holds the text it held, exactly as typed. Below it, in the first frame, is what was there when home was left: the matches with their label ("1 match", "14 matches" or "Best 50 matches") and the best-50 line; "No matches"; the error block, including "Too many searches" (USE-116); or the signed-out block. A refusal that came after home was left shows too (rule 3). With one character not yet searched, the list is below the box, as it was. There is no loading list and no "Searching…", and the list never shows first.
2. **The same place and the same focus,** as USE-193's rules 2 and 3. After a result was opened, that result has focus, at the height in the view where the person left it. A search left by "Settings" comes back from the top, with focus on "Settings". When the result that was opened is gone, because it was deleted in this visit, focus goes to the result that took its place, else the one above, else the "No matches" heading (USE-188, rule 3).
   * For the developer: no script places the view. Home's first frame has the text in the box, the invitation hidden as it is whenever the box holds text, the same label and the same rows. So the page has the same height, and the browser puts the view back where it was, as for a kept home.
3. **Nothing is sent on return.** The text isn't searched again, so nothing more goes to the AI provider and nothing more counts against search's limits. A search is sent when the person asks for one, by Enter, by "Try again" or by changing the text, as on a kept home. With no connection, the search comes back the same, because it needs nothing from the server.
   * **A search still on its way when home was left** comes back given up, as "Returning to a search" says. The box holds its text. Below it is what was on screen while it was on its way: the earlier matches with their label, or the list. "Searching…" doesn't show, and Enter searches again. An answer that came after home was left isn't shown, with one exception: a refusal, "Too many searches" or "Too many searches today". USE-116 puts a refusal on the text in the box, whichever search it answered, so one that came while home was away shows when home comes back, as the error block for that text, on a kept home and on home made again alike (arch194's plan, 22 December 2026). Showing it sends nothing. If it was the minute's refusal and the minute ended while the person was away, the text is searched once, as "The one search that can follow by itself" says below.
   * For the developer: on return, the typing pause sends nothing, even when the text in the box isn't the query whose matches are on screen.
   * **The one search that can follow by itself** is the one a kept home sends too. When search was turned away for a minute (USE-116) and the minute ended while the person was away, the text in the box is searched once, after the usual pause, as USE-116 designed. The search that was turned away never reached the AI provider: the limits are checked before anything is asked of it. Done when 4 names this as its one exception (the product owner, 22 December 2026).
4. **Then up to date, as a kept home is.** The matches are not searched again (the issue's "Out of scope"). What this tab saw in this visit shows on them, as on a kept home:
   * A result whose item was opened shows what its page last showed: its status, title and site, "Not analyzed", or "This item can't be shown". Its reason line keeps saying what a new title doesn't show (USE-50).
   * A result deleted in this visit is left out, and the label counts one fewer. If it was the only match, "No matches" shows.
   * A change this tab didn't see, made in another tab or by the reading in the background, shows when the person searches again, as on a kept home.
   * Behind the search, home reads its list as it does whenever it is shown again (USE-154), so clearing the search shows what was saved meanwhile.
5. **In memory only, for one account, for the life of the page.** The text and what was below the box are held with home's rows, for the account they were read for. They are never in the browser's storage, the address or the history entry. A reload, a sign-in, a sign-out or closing the tab drops them, and so do a page drawn for another account and "This tab is out of date". Home then starts with the box empty, as it does today.
6. **What comes back is what home showed when it was last left.** A search cleared before leaving doesn't come back, and a new search on home made again replaces the old one. The wordmark clears it, as on a kept home.
7. **Only a step through history brings it back:** Back or Forward, as USE-193's rule 6 says. Home reached by a link once the router has let it go, such as Settings' "Back", shows the box empty and its list from the top, as it does today.
8. **Clearing the search** on home made again brings the list back as on a kept home: every row the list had (USE-193), from the top, with focus in the box. The matches are at most 50 rows, so how long the list is doesn't change what comes back of the search.
9. **Nothing new is announced:** not the count, and not "Search cleared". The screen reader reads the control that takes focus (USE-188, rule 5).
   * For the developer: the hidden status region starts empty on home made again. What it said before home was left isn't written to it again.

Decided by the product owner on 22 December 2026: the minute's search in rule 3 is sent as a kept home sends it, and Done when 4 names it as its one exception. Sending nothing until "Try again" or Enter was the alternative; it would have made home made again differ from a kept home.

Not part of this:
* Links to home once the router has let it go, such as Settings' "Back" (rule 7). A kept home reached by that link can still show the search. The product owner accepted this, with no follow-up (22 December 2026).
* A search history, saved searches, a search kept across a reload, a new tab or another visit, and searching again on return to bring the matches up to date (the issue's "Out of scope").

| Variant | Home made again after a search | Verdict |
|---|---|---|
| A | The search as it was left: the text, what was below the box, the place and the focus, at once | **Taken.** It looks the same as a kept home, in every state, and sends nothing |
| B | The list, with the text kept in the box, and Enter to search again | Not taken. Nothing is sent, but the matches and the person's place are gone, which is what USE-249 fixes |
| C | The text searched again on return | Not taken. It asks the AI provider again and counts against search's limits (Done when 4). "Searching…" shows where the person expects their matches, and the answer can differ, so the place and focus can't be kept |

### Copy

| Element | Text |
|---|---|
| Section label | Recent |
| Save button | Save |
| Top bar action | Settings |
| Section label, items saved while the list could not load | Saved in this visit |
| Time | Just now, 5 minutes ago, 2 hours ago, Yesterday, 3 days ago, then a date such as 12 Nov, or 12 Nov 2025 for an earlier year |

The empty state's words are the guide's: see [First screen: ways to save (USE-107)](#first-screen-ways-to-save-use-107).

Item rows and their status wording are in [Components](#components).

### Add control

Stitch: Home - Add sheet, and Home - Add sheet, image chosen.

The Save button opens a sheet. Focus goes to the text field.

| Element | Text |
|---|---|
| Heading | Save something |
| Close button, accessible name | Close |
| Field label | Link or note |
| Field label once an image is chosen | Note (optional) |
| Helper, field holds one web address and nothing else | This will be saved as a link. |
| Helper, field holds anything else | This will be saved as a note. |
| Helper, field holds one address without `http://` or `https://`, such as `example.com` | This will be saved as a note. To save it as a link, start it with https:// |
| Image button | Choose an image |
| Image row, line 1 | 1 image chosen |
| Image row, line 2 | Made smaller and location removed before upload. |
| Image row action | Remove |
| Switch label | Don't analyze |
| Switch helper | Never sent to AI. Search will only match what you typed. |
| Primary button | Save |
| Primary button while saving | Saving… |
| Error, could not save: no usable answer came back | Couldn't save. Check your connection and try again. |
| Error, could not save: the server or storage failed (a 5xx answer) | Couldn't save. Something went wrong on our side. Try again. |
| Error, could not save: refused for now, another try can work (409, or a 429 without a code that [Limits](#limits-use-100-use-101-use-102-use-116-use-189) covers) | Couldn't save. Try again. |
| Error, could not save: refused, and the same request would be refused again (400, 413, a 409 `id_conflict` and other 4xx) | Couldn't save this. |
| Error, signed out | You've been signed out, so this wasn't saved. Signing in again clears this form, so copy your text first. |
| Error, signed out, action | Sign in again |
| Error, the tab is out of date (written by the team, awaiting the designer's review) | This tab is signed in to a different account now. Copy your text, then reload. |
| Error, the tab is out of date, action (written by the team, awaiting the designer's review) | Reload |
| Error, file is not a usable image | That file can't be saved as an image. Choose a different one. |

- **One field, no kind picker.** The app decides link or note from what was typed and says which in the helper text. The helper is empty while the field is empty.
- **Image.** "Choose an image" opens the system picker. Once chosen, the button is replaced by the image row with a 56px preview. One image per save.
- **Where focus goes when the image button goes** (USE-240). Focus never falls to the page. It moves only if it was on the control that goes:
  - **While the chosen image is made smaller,** "Choose an image" stays in place, marked `aria-disabled`, never `disabled`, so it keeps focus. A press does nothing, and it looks as it does today.
  - **Once the image row shows,** focus moves to its "Remove". If the file can't be used, the button stays with focus, and the error is read out as today.
  - **After "Remove",** focus moves to "Choose an image", which takes the row's place.
  - Focus is moved in the same task as the change that removes the old control, before anything is painted. Nothing new is announced: a screen reader reads the control that takes focus.
- **Switch.** Starts at the owner's "Don't analyze new items" setting for every new draft: off unless that setting is on. It is never carried from one save to the next. See [Don't analyze by default](#dont-analyze-by-default-use-25).
- **Closing does not discard.** If the sheet is closed with text, an image or the switch on, that draft is kept in memory for the rest of the visit and the sheet opens with it next time, switch included. It is cleared when it is saved or when the person empties it. It is never written to storage, so a reload starts fresh.
- **Save** is disabled until the field has text or an image is chosen.
- While the button reads "Saving…", it is a **Busy button** ([Components](#components)) and keeps focus. The field is read-only. The switch, the image button and "Remove" are marked `aria-disabled` and do nothing, never `disabled`.
- **After Save** the sheet closes and the item is at the top of the list at once: a link or note as pending, an image as "Uploading…" then pending. With the switch on, the item shows as ready with "Not analyzed".
- **If saving fails** the sheet stays open with everything still filled in, and the error shows above the primary button with an error icon.
- **If the reply says the person is signed out,** the sheet stays open with everything in it and shows the signed-out message with a "Sign in again" text button below it. The draft is not carried through sign-in, and the message says so.
- **If the reply says the tab is out of date** (written by the team, awaiting the designer's review), nothing was saved. The sheet stays open with everything in it and shows the out-of-date message with a "Reload" text button directly below it, styled as "Sign in again" is. "Saved." is not shown or announced, and the list behind the sheet is replaced by the out-of-date notice. When the sheet closes, focus moves to the notice's heading, as the **Out-of-date notice** says ([Components](#components)).
- Pasting is the system's own paste. The app does not read the clipboard, so no permission prompt appears and nothing is saved before the person has had the chance to set the switch.

### Desktop

- From 768px wide, the list is a single column 640px wide, centred, with 24px side margins.
- The Save button moves into the top bar, to the left of "Settings" with an 8px gap, 44px tall. The top bar's content lines up with the column.
- The add control is a dialog, 480px wide, centred, 12px radius on all corners, 24px padding, over the same scrim. Same contents and order.
- Rows are links and gain a `sunken` background on hover, which fades in and out over 100ms (**Press** under [Components](#components)). From 768px a row has 12px side padding inside the column, so the fill and the focus outline never touch the text. The section label has the same 12px padding so it lines up with the titles.

### Do not approximate

- Thumbnails on the right, so every title starts at the same left edge.
- Status as icon plus words, in the wording above.
- The switch label "Don't analyze" and its helper text, and the switch starting at the owner's setting (off unless "Don't analyze new items" is on).
- Saved text shown as plain text only, with long titles cut at two lines.
- No cards, no shadows, no tab bar.

### Open points for this issue

- **Ready has no badge.** The issue asks that each row shows whether it is pending, ready or failed. This design shows ready as the absence of a status line. The product owner should confirm that is acceptable. Built as designed: a ready row has no status line.

### Built in USE-18

Home is built to this section. These are the places where the build differs from it or settles something it left open. Each needs the designer's review.

- **Rows are links** to the item page since USE-21. A failed row has no button of its own; the one other control on a row is the Delete every row has (USE-214).
- **Pending and failed rows also show the time**, after the status: "Reading this page… · Just now". The row of an image that is still uploading shows no time.
- **Thumbnails.** An image row shows the saved image itself, scaled down by the browser, over the placeholder. A link row always shows the placeholder, because link thumbnails are not built. An image that fails to load leaves the placeholder showing, and never the browser's broken-image icon, even before the page's script runs (USE-148; see [Thumbnail placeholder](#components)).
- **What counts as a link.** The field holds a link when its text is one address that starts with `http://` or `https://` and nothing else. An address typed without that start, such as `example.com`, is saved as a note, and the helper text says so and how to make it a link. That helper shows only for text that looks like a host: no spaces, labels separated by dots, the last label two or more letters, then perhaps a port and a path. `hello.`, `e.g.`, `3.14` and `a.b` get the plain note helper.
- **Which error shows.** "Check your connection" shows only when no usable answer came back. A 5xx answer shows the "on our side" message. A 409 or 429 shows "Couldn't save. Try again.", except a 409 `id_conflict`: the item id is taken, and an unchanged retry sends the same id, so it shows "Couldn't save this." like any other 4xx, with no invitation to retry. Since USE-101 the image's bytes go to the app's own upload endpoint, whose answers read the same way, except a 409 `upload_exists`: an earlier try stored the file, so the save goes on to its last step.
- **"Sign in again" and "Reload" under a message** are text buttons in `accent`, `label` size, weight 500, at least 44px tall, left aligned, not underlined, directly below the message. "Sign in again" is a link to `/sign-in` that loads it as a new page.
- **Kept draft.** Built as designed: closing by the scrim, Escape or the close button keeps a draft that has text, an image or the switch on, and Save opens with it. Leaving home while the sheet is open closes it the same way, and it stays closed when home is shown again (USE-149). The fallback (a scrim tap that does nothing) was not needed. The draft is held with the rest of the page's per-account state, so it goes on sign-out, on a change of account and on reload.
- **Other tabs.** When the session changes in another tab (sign-out, or sign-in as someone else), a tab showing items checks with the server and, if it is no longer signed in as the account it was drawn for, loads itself again without being pressed: to the sign-in screen, or to the other account's home. An unsaved draft in that tab is lost. It checks again when the tab comes back to the front. The out-of-date notice above is what shows if a press gets there first.
- **Page not found** (reviewed by the designer in USE-32). One screen for an item that is not there and for an address no route has, so a mistyped address and a missing item look the same. Top bar with the wordmark alone. Heading "Page not found" in `heading` (Newsreader 22px, weight 500), `foreground`, 120px below the top bar. 12px below, "There is nothing at this address." in `body-sm`, `muted`. 16px below, the text link "Go to your items" in `accent`, `label` size, weight 500, at least 44px tall. 24px side padding on a phone; from 768px, the 640px column. The tab title is "Page not found · Tuckaway" for an unknown address and "Saved item · Tuckaway" for a missing item, because the item page names its tab before it looks the item up; the title shows nothing the address does not. A signed-out visitor never sees this screen: every address sends them to sign-in, and after signing in they land on the address they asked for.
- **A save while "Couldn't load your items" shows.** Built as designed: the saved rows come first under "Saved in this visit", and the error block follows 40px below the last row.
- **Text direction.** A title and a site name are each wrapped so that their own reading direction cannot change the order of the text around them. A title that holds direction-changing characters can still read in a different order within itself.
- **A failed image upload reopens the sheet.** The sheet closes when an image starts uploading, as designed, so a failure cannot be shown in an open sheet. The "Uploading…" row is removed and the sheet opens again with the image, the note, the switch and the error. If the person has meanwhile opened the sheet for something else, the failed one opens when that one closes.
- **Time steps.** Under a minute "Just now"; under an hour minutes; under a day hours; under two days "Yesterday"; under seven days "3 days ago"; then the date. The steps go by time passed, not by the calendar, so "Yesterday" means 24 to 48 hours ago.
- **Screen readers.** A row reads its kind before the title ("Link: …"). "Uploading…" and "Saved." are announced after a save. The helper text under the field is announced when it changes between link and note. Every save announces, also when two in a row say the same "Saved.": the second differs by a trailing no-break space, which is not shown or spoken. Checked in the page's markup only, not with a screen reader.
- **Sizes in rem.** The Save button is at least 3.5rem tall (56px) on a phone and at least 2.75rem (44px) in the desktop top bar, and the top bar is at least 3.5rem tall. They grow with the person's text size. Thumbnails, the skeleton square, the image preview and the switch do not: they are fixed in px.
- **Switch.** The check mark on the white thumb is `#1F1B16` in both themes, since the thumb does not change with the theme.
- **Desktop dialog.** It has a 1px `border` line on all sides. It does not slide: it fades in rising 8px, and fades out sinking 8px (USE-311; [Spacing, shape and motion](#spacing-shape-and-motion)).
- **Top bar on desktop.** The Save button sits 8px to the left of "Settings" ("Sign out" until USE-17).
- **The wordmark is a link to home** with the accessible name "Tuckaway, home", not underlined.
- **Image size.** A chosen image is redrawn so its longest side is at most 2000px and saved as WebP, or as JPEG where the browser cannot write WebP.

## First screen: ways to save (USE-107)

Designed on 16 December 2026 against main at `73d550e`. No Stitch render. The first screen is home's empty state, rebuilt from existing parts: the heading and paragraph, a list of rows with the token row's measurements, outlined buttons, and a privacy note in the done line's pattern. Every state is specified below in words, from the tokens in this file. Copy in tables and quotes is exact.

### Decisions (USE-107)

* **The guide is home's empty state.** It shows whenever the library is empty: for a new account, and after the last item is deleted. So nothing has to be stored to know whether someone has seen it. There is no flag, cookie or count, and no tracking (the issue's last "Done when"). Once one item exists, home is home as today.
* **Three ways, each a row with one action,** in the same order on every device: from another app, with the Save button, and screenshots already on the phone. Two-tap sharing comes first because the app is used mostly on Android phones. On other devices that row says how it works on Android, and has no button.
* **What is sent to AI is said above the ways** (owner question 2). It is read before any of the ways is used, not found after scrolling past them.

| Variant | What shows | Verdict |
| -- | -- | -- |
| A. The AI note under the paragraph, above the ways | Heading, paragraph, AI note, three rows | **Taken.** "Before the first item is read" holds for anyone who reads from the top. It is two sentences, so the first row's button stays in the first screen at 390px |
| B. The AI note after the ways | Heading, paragraph, three rows, AI note | Not taken. On a phone it falls below the first screen, after the buttons that save |
| C. A screen before home that must be dismissed | One screen of text and "Got it" | Not taken. It is a tour, which is out of scope, it adds a tap before the first save, and it needs a stored "seen" flag |

* **The empty state's padlock line goes,** and so do its two quiet lines (install and import). The rows replace the quiet lines, and the AI note replaces the padlock line, which would sit oddly beside "sent to an AI provider" (owner question 5 on USE-106 covers its words where it stays).
* **The same guide again from Settings,** as a page, `/guide`, linked from "Save from other apps".

### 1. Layout (home, empty library)

Phone: 24px side margins, as the empty state. From 768px, the 640px column. Top to bottom:

| Element | Measurement and style | Text |
| -- | -- | -- |
| Deleted line, after deleting the last item | As today (USE-45) | Item deleted. |
| Heading, the `h2` | 40px below the top bar (was 120px), or 24px below the deleted line. `heading` | Save your first item |
| Paragraph | 12px below. `body-sm`, `muted` | Keep links, notes and screenshots here. When you need one, search for it. |
| AI note | 20px below. Section 3 |  |
| Ways | 24px below. A `ul` of three rows, with a 1px `border` hairline above the first row, between rows and below the last. Section 2 |  |
| Bottom padding | 96px, as home's list, so the floating Save button never covers the last button |  |

No search box and no section label, as in today's empty state. The top bar and the floating Save button are unchanged.

### 2. The rows

Each row: 16px top and bottom padding. On the left, a 20px icon in `muted`, top-aligned with the row's heading. 12px gap. Then the text column:

| Part | Style |
| -- | -- |
| Row heading, an `h3` | `body` weight 500, `foreground` |
| Sentence | 4px below. `body-sm`, `muted` |
| Action, when the row has one | 12px below the sentence. **Button, outlined**, 48px tall, with a 20px icon, as wide as its label plus 16px side padding, left aligned, at every width |

When the text column would be narrower than 200px (320px at 200% text), the icon moves above the heading, 8px above it, and the text takes the row's full width.

**Row 1, from another app** (share icon). The heading is drawn by the server. The sentence and the action depend on the device, as Settings' "Save from other apps" does (`installPlace`), so they are drawn after load. Until then, a `sunken` bar 44px tall stands in for them, so the rows below don't jump far.

| Row heading | From any app |
| -- | -- |

| Device | Sentence | Action |
| -- | -- | -- |
| Android, Chrome offers installation now | Install Tuckaway on this phone. Then, in any app, tap Share and choose Tuckaway: two taps, and it's saved. | "Install Tuckaway" (phone icon). It opens Chrome's own install prompt |
| Android, the prompt is not available | Install Tuckaway on this phone: in Chrome, open the menu (the three dots) and choose "Install app" or "Add to Home screen". Then, in any app, tap Share and choose Tuckaway. | "Install from Google Play" (external-link icon), only while the deployment has a Play listing address (USE-74). Otherwise none |
| Android, installed and open from the home screen | In any app, tap Share and choose Tuckaway. It saves at once. | None. The action is in the other app |
| Just installed in this visit | Installed. Open Tuckaway from your home screen, then share to it from any app. | None. Focus moves to this sentence and it is announced politely, as in Settings |
| iPhone or iPad | On iPhone and iPad, save from other apps with a Shortcut and a capture token. | "Set up a capture token" (key icon), a link to Settings with the "Capture tokens" heading at the top and focused |
| Desktop | On an Android phone, open Tuckaway in Chrome and install it. Then, in any app, tap Share and choose Tuckaway. | None |

**Row 2, with the Save button** (plus icon).

| Part | Text |
| -- | -- |
| Row heading | With the Save button |
| Sentence, phone | Tap Save to paste a link, write a note or choose an image. |
| Sentence, from 768px | Use Save to paste a link, write a note or choose an image. |
| Action (plus icon) | Save something. It opens the add sheet, as the Save button does |

**Row 3, screenshots you already have** (images icon).

| Part | Text |
| -- | -- |
| Row heading | Screenshots you already have |
| Sentence | Bring in hundreds at once. Each is made smaller and has its location removed on this device first. |
| Action (images icon) | Import screenshots. A link to `/import`, as in Settings |

### 3. The AI note

The done line's pattern: a 16px icon, aligned with line 1, then an 8px gap. Line 1 is in `label` weight 500, `foreground`. Line 2 sits 4px below line 1's text, in `body-sm` `muted`. No box and no colour. Line 1 is an `h3`.

| Line 1 | What's sent to an AI provider |
| -- | -- |

Line 2 by state. Bracketed words are links. Since USE-175 (18 December 2026), "Not known" has a row for each search case, following owner decision 1.

| "Don't analyze new items" | Search sends what is typed (an embedding model is set) | Icon | Line 2 |
| -- | -- | -- | -- |
| Off | Yes | info | What you save and what you type in search are sent to an AI provider, so that your items can be described and found. To keep new items from it, turn on [Don't analyze new items] in Settings; the [privacy policy] names the providers. |
| Off | No | info | What you save is sent to an AI provider, so that it can be described and found by search. To keep new items from it, turn on [Don't analyze new items] in Settings; the [privacy policy] names the providers. |
| On | Yes | crossed eye | [Don't analyze new items] is on, so what you save isn't sent to an AI provider, and search finds it by its link and your note. What you type in search is still sent, to find items by meaning; the [privacy policy] names the providers. |
| On | No | crossed eye | [Don't analyze new items] is on, so what you save isn't sent to an AI provider, and search finds it by its link and your note. The [privacy policy] says more. |
| Not known | Yes | info | What you save and what you type in search are sent to an AI provider, so that your items can be described and found. If [Don't analyze new items] is on in Settings, what you save isn't sent, but what you type in search is still sent; the [privacy policy] names the providers. |
| Not known | No | info | Unless [Don't analyze new items] is on in Settings, what you save is sent to an AI provider, so that it can be described and found by search. The [privacy policy] names the providers. |

* **[Don't analyze new items]** links to Settings, with the "New items" heading at the top and focused (`tabindex="-1"`, no outline), as "See your capture tokens" does. Once USE-322 is built, that heading is "What's sent to an AI provider" (A8), at the same `#new-items`. It sits in a line of text, so it is underlined, in `accent`.
* **[privacy policy]** goes to the deployment's privacy policy address (USE-99) in a new tab. Its name is "privacy policy", then " (opens in a new tab)" as visually hidden text. Underlined, in `accent`. When the deployment has no address, only the words that hold that link are left out; what is said about search always stays. Line 2 then ends at "in Settings." (Off), "by its link and your note." (On, search not sent), "to find items by meaning." (On, search sent), "is still sent." (Not known, search sent) or "found by search." (Not known, search not sent).
* **"Search sends what is typed"** is the same test as the Settings line about searching (USE-55): an embedding model is set.
* **The note never changes while the page is open.** If the setting is changed in another tab, it is right at the next load.

### 4. After the first save

* The list replaces the guide, as it replaces today's empty state: the new item at the top under "Recent", pending (or "Not analyzed"), with the search box above it. Home then looks as it does today.
* If the add sheet was opened by "Save something", that button is gone when the sheet closes after saving. Focus goes to the floating Save button (on desktop, the top bar's Save), and "Saved." is announced as today.
* Deleting the last item brings the guide back, with "Item deleted." above its heading.

### 5. The guide again: Settings and `/guide`

**In Settings,** at the end of "Save from other apps", 12px below its paragraph or button: a text button, a link to `/guide`, `accent`, `label` weight 500, at least 44px tall, not underlined (it stands alone), left aligned. Text: "All the ways to save".

**The page `/guide`.** It uses the import page's layout: 16px side margins on a phone, the 640px column from 768px, and 40px plus the safe area at the bottom. Top bar: the wordmark and "Back" (a step back in history, or Settings). Browser tab title: "Ways to save · Tuckaway".

| Element | Text |
| -- | -- |
| Heading, the `h1`, 24px below the top bar | Ways to save |
| Paragraph, AI note and rows | As on home, with two changes. Row 2 has no button, and its sentence reads "On your list, tap Save to paste a link, write a note or choose an image." (from 768px, "use Save"): there is no add sheet on this page. The AI note's line 1 and the row headings are `h2`, under the page's `h1` |

### 6. Focus and announcements

* **Home, arriving:** focus goes where home puts it today. There is nothing to announce. Reading order: the heading, the paragraph, the AI note, then the rows, each heading then its sentence then its button. The floating Save button comes after the list.
* **The list** is a `ul`, so a screen reader says "list, 3 items". Each row heading is an `h3` under the `h2`.
* **Row 1's sentence**, drawn after load, is not announced, except "Installed. …", which is announced politely once and takes focus, as in Settings.
* **"Save something"** is a button with `aria-haspopup="dialog"`. Its name is its label. "Install Tuckaway" opens Chrome's prompt. "Import screenshots", "Install from Google Play" and "Set up a capture token" are links. "Install from Google Play" says in its name that it opens a new tab.
* **Names come from text,** never from `aria-label`.

### 7. Phone, desktop, 320px, 200% text and dark theme

* **390px.** The column is 342px. The heading, the paragraph, the AI note (about five lines) and row 1 with its button fit in the first screen of an 844px-tall phone. Rows 2 and 3 are one scroll away. The floating Save button sits over the space at the bottom, not over a button.
* **320px.** The column is 272px, and each row's text column is 240px. Every sentence wraps, and nothing scrolls sideways.
* **200% text.** The side margins grow with the text, as the empty state's do. At 320px the column is 224px, so the icon moves above each row's heading (section 2). Buttons grow and never clip their labels. Icons keep their size. The AI note's icon stays aligned with line 1.
* **Desktop.** The 640px column. Buttons are as wide as their labels. The Save button is in the top bar, and row 2's button opens the 480px dialog.
* **Dark theme.** Tokens only. The sentences and line 2 are `muted` `#A99F92`, 6.9 to 1. The links are `accent` `#8FC7B4`, 9.4 to 1. Hairlines are `border` `#3A342D`.

### 8. Do not approximate

* The guide is the empty state, with no stored flag, cookie or count anywhere.
* The AI note sits above the ways, says what is sent, and links to the switch and the privacy policy. It never says or suggests that searches are private while an embedding model is set.
* Each row has at most one action, and row 1 never offers a button that can't work on that device.
* Once one item exists, home is exactly as today.
* The words in the tables, word for word.

### 9. For the architect and developer (USE-107): what the screens assume

* **A1.** Home already holds the setting (`skipAi`). It also needs whether search sends what is typed (as Settings has `searchSendsQueries`), and the privacy policy address. Both are deployment values with no per-user data.
* **A2.** The Play listing address is a deployment value (USE-74). Without it, the "Install from Google Play" action is not drawn.
* **A3.** Settings' "New items" heading takes `tabindex="-1"`, and the link that lands on it focuses it, as the "Capture tokens" heading does. USE-322 renames that heading "What's sent to an AI provider" (A8), and it keeps both.
* **A4.** Nothing new is stored, in the browser or on the server.
* **A5.** The share page's privacy line (USE-22) is unchanged. A new account's first share, made straight after signing up through a share, is still told there, while the item is pending, before it is read.

### Decided by the owner (USE-107, 16 December 2026)

1. **Search is named in the AI note** while an embedding model is set ("What you save and what you type in search are sent…").
2. **The AI note goes above the ways to save** (variant A).
3. **The guide shows on any empty library,** not only for new accounts.
4. **"Install from Google Play"** is offered when Chrome doesn't offer installation, once the Play listing is public (USE-74). Until then the Chrome menu instructions stand alone.

### Built in USE-107

Where the build settles something the design left open. Each needs the designer's review.

* **"Install from Google Play" is not built.** The Play listing is not public, and no deployment setting holds its address yet (USE-74 names none). Row 1 on Android without Chrome's prompt has no button until both exist.
* **No privacy policy address, "On" and search sends what is typed.** Section 3 said the sentence then ends at "by its link and your note.", which would drop "What you type in search is still sent" and break section 8's second rule. The build drops only the clause with the link: "… by its link and your note. What you type in search is still sent, to find items by meaning."
* **The links' addresses.** "Don't analyze new items" goes to `/settings#new-items`, and "Set up a capture token" to `/settings#capture-tokens`. Settings acts on these two fragments as it does on `#sign-in` (USE-49): the heading comes to the top, takes focus, and the fragment leaves the address. No other fragment is acted on.
* **The row's wrap.** The text column wraps below the icon when it would be narrower than 80px plus 7.5rem, which is 200px at the default text size and 320px at 200%, as section 2 asks.
* **`/guide` while it loads.** The `h1` is drawn at once; a `sunken` bar 56px tall, 24px below it, stands in for the rest, as on the import page.
* **Focus after the first save.** When the control that opened the sheet is gone, focus goes to whichever Save button is shown: the floating one on a phone, the top bar's from 768px.
* **Action buttons: px padding and gap, and long words.** The padding and the gap stay in px (16px a side, 8px), so at 200% text on a 320px phone the label has the room; the 48px minimum height still grows with the text. A word too long for its button breaks at a hyphen first, and anywhere only as a last resort, so nothing is clipped. Only "Import screenshots" has such a word, so only that link hyphenates: at 320px with 200% text it reads "Import / screen- / shots". The other labels aren't hyphenated, so "Set up a capture token" still breaks at a space.

## Settings and capture tokens (USE-17)

Stitch: Settings - Tokens list, Settings - Tokens empty, Settings - Create token sheet, Settings - Token reveal, Settings - Leave without copying, and Settings - Revoke confirm. All are phone width, light theme. Dark theme and desktop are in words. Each sheet render shows one state; the other states of that sheet are in the tables below.

The settings page is at `/settings`. It holds two sections: capture tokens, and account. USE-25 adds "New items" above them and USE-22 adds "Save from other apps"; the new order is under [Settings page order](#settings-page-order).

### Reaching settings

On home the top bar's right action is "Settings". On the settings page the same slot holds "Back", which returns to home. The wordmark is also a link to home. An installed web app on an iPhone has no browser back button, so "Back" must always be there. See **Top bar** in [Components](#components).

### Page layout

Phone, 16px side margins. Top to bottom:

| Element | Measurement and style |
|---|---|
| Top bar | As in Components. Right action: "Back" |
| Page heading "Settings" | 24px below the top bar. `heading`. This is the page's `h1` |
| Section label "Capture tokens" | 24px below. `caps`, colour `muted`, hairline below, the same as "Recent" on home. An `h2` |
| What a token is | 16px below. One paragraph, `body-sm`, colour `muted` |
| Daily limit line | 8px below. `meta`, colour `muted` |
| "Create a token" | 16px below. Outlined button, 48px tall, full width, 20px plus icon before the label |
| Token list | 24px below. Token rows, hairline above the first row and between rows |
| Section label "Account" | 40px below the list. Same style as the first label. An `h2` |
| Account row | 16px below. "Signed in as" and the address in `body-sm`, colour `muted`, on the left. Outlined button "Sign out", 44px tall, on the right; then, after "Sign out everywhere", the delete block (USE-105) |
| Bottom padding | 40px plus the safe area |

Hairlines start and end where they do on home, so the two pages line up.

### New components

**Token row.** A flat row with the measurements of an item row: 14px top and bottom padding, at least 64px tall, 1px `border` hairline between rows. Text on the left, one action on the right, 12px between them, the action centred on the row's height.

- Line 1: the label, Geist `body` weight 500, colour `foreground`. At most two lines, then an ellipsis. Plain text.
- Line 2: `meta`, colour `muted`, parts separated by " · ". It wraps onto a second line when it does not fit; it is never cut.
- Right side: an outlined button, list-row size (44px tall, 16px side padding, `label` size), reading "Revoke".

| State | Line 1 | Line 2 | Right side |
|---|---|---|---|
| Active, used | Label in `foreground` | Created 5 Dec 2026 · Last used 2 hours ago | "Revoke" |
| Active, never used | Label in `foreground` | Created 28 Nov 2026 · Never used | "Revoke" |
| Revoked | Label in `muted`, not struck through | 16px blocked icon (circle with a slash), then: Revoked 1 Dec 2026 · Last used 30 Nov 2026. Or "· Never used" | Empty |

- **Order.** Active tokens first, newest created at the top. Revoked tokens below them, most recently revoked at the top. No heading between the two groups: the icon and the word "Revoked" mark the difference, so it does not rest on the muted colour.
- **Revoked tokens stay in the list.** They cannot be removed in this issue.
- **Reserved place.** The right side of a revoked row is kept for a later action, "delete what this token added", which will be an outlined list-row button in the position "Revoke" had. In this issue it is empty and the text uses the full width. Nothing else in the row moves when that button arrives.
- **Dates.** "Created" and "Revoked" always show day, month and year, such as 5 Dec 2026. "Last used" follows the time wording on home (Just now, 5 minutes ago, Yesterday, then a date). Each is a `time` element with the full date and time. "Last used" shows the value from when the page loaded; it does not tick.
- **The token is never in the row.** Not the token, not part of it, not its hash.

**Token box.** Shows the token once, in the reveal step. `sunken` fill, 1px `border` border, 6px radius, 16px padding. Text in Geist Mono at `body` size (16px), weight 400, line height 1.5, colour `foreground`, no letter spacing. The token is 47 characters and wraps onto two or three lines, breaking anywhere (`overflow-wrap: anywhere; word-break: break-all`). It is never cut, shortened, hidden behind dots or scrolled sideways. A tap or click selects the whole token (`user-select: all`). It is a text element, not a form field, so no browser or password manager offers to save it, and spell checking and translation are off (`translate="no"`). Contrast: `foreground` on `sunken` is 14.5 to 1 in light and 11.9 to 1 in dark.

**Button, danger.** The primary button with a `danger` fill and a `background` label, for the confirming step of an action that cannot be undone. 52px tall, `body` weight 500, 6px radius. Hover and pressed: the fill is 88% `danger` mixed with 12% `foreground`, and pressed it also shrinks (**Press** under [Components](#components)). Busy and focus as the primary button. Label contrast is 6.8 to 1 in light and 9.1 to 1 in dark. Used once on this screen, for "Revoke token". It never appears on the page itself, only inside a confirmation.

No other new components. The sheets are the Sheet; the label field is the Text field; "Create a token", "Revoke", "Done", "Cancel" and "Sign out" are outlined buttons; "Create token", "Copy token" and "Back to the token" are primary buttons.

### States of the token section

| State | What shows |
|---|---|
| Loading | The paragraph and the limit line, a sunken block 48px tall in place of "Create a token" (192px wide on desktop), then two skeleton rows without the square. In the account section, a sunken bar in place of the address; "Sign out" works |
| Empty | Stitch: Settings - Tokens empty. In place of the list, 16px below the button, one paragraph in `body-sm`, colour `muted` |
| Loaded | Stitch: Settings - Tokens list |
| Only revoked tokens | The list with revoked rows. No empty paragraph |
| Ten active tokens | The "Create a token" button is replaced by the limit line below, with a 16px information icon, in `body-sm`, colour `foreground`. It returns when a token is revoked |
| Could not load | In place of the list: error icon and message in `label` size, colour `danger`, then an outlined "Try again" button 12px below |

### Copy for the page

| Element | Text |
|---|---|
| Page heading | Settings |
| Top bar action | Back |
| Section label | Capture tokens |
| What a token is | A capture token lets a device, such as an iPhone Shortcut, save to Tuckaway without signing in. A token can add items and nothing else. It cannot read anything. |
| Daily limit line | Items saved with a token count towards “New items today”, under Limits. |
| Create button | Create a token |
| Empty paragraph | No tokens yet. Create one for each device, so you can revoke one without affecting the others. |
| Ten active tokens | You have 10 active tokens, which is the most allowed. Revoke one you no longer use to create another. |
| Row action | Revoke |
| Row action, accessible name | Revoke, then the label. For example: Revoke iPhone Shortcut |
| Row, never used | Never used |
| Could not load | Couldn't load your tokens. Check your connection and try again. |
| Could not load, button | Try again |
| Section label | Account |
| Account line | Signed in as, then the address |
| Account button | Sign out |

Token saves count towards the account's daily limit of new items, shown in [Limits](#limits-use-100-use-101-use-102-use-116-use-189). The line names no number, because numbers come from the server. A deployment can set `CAPTURE_TOKEN_DAILY_CAP` lower to stop token saves sooner; the line stays true.

### Create a token

Stitch: Settings - Create token sheet (label typed, field focused). "Create a token" opens the Sheet. Focus goes to the label field.

Contents, top to bottom: header row (heading, close button); 16px; the Text field with its label and helper; 24px; the primary button, full width.

| Element | Text |
|---|---|
| Heading | Create a token |
| Close button, accessible name | Close |
| Field label | Label |
| Helper | A name for the device that will use it, so you can tell your tokens apart. |
| Primary button | Create token |
| Primary button while working | Creating… |
| Error, label empty | Enter a label. |
| Error, label too long | Use 100 characters or fewer. |
| Error, label has a character that is not allowed | This label has a line break, a tab or a hidden character in it. Type it again instead of pasting it. |
| Error, could not create | Couldn't create the token. Check your connection and try again. |
| Error, an eleventh token | You already have 10 active tokens. Revoke one, then try again. |

- The field has no placeholder. Spaces at the start and end are removed before checking. A label is 1 to 100 characters.
- The field does not stop typing at 100 characters. A cut-off label with no explanation is worse than an error.
- The primary button is always enabled. Pressing it with an empty or too-long label shows the error under the field and puts focus back in the field. This differs from the add sheet on purpose: here there is one field, and a disabled button would not say why.
- The three label errors show under the field, as the Text field's error, and put focus back in the field. The other two show above the primary button with an error icon, as "could not save" does in the add sheet. The label stays in the field.
- The third label error is for a label the server refuses because it holds a line break, a tab, another control character, an invisible character or a character that changes the direction of text. This usually comes from pasted text. The label is left as typed, not cleaned up silently, so the person sees what was refused.
- Return on the keyboard does the same as the primary button.
- While the button reads "Creating…", the field is read-only and the close button, Escape and the scrim do nothing. Otherwise a token could be created and its only showing lost.

### The token, shown once

Stitch: Settings - Token reveal (after a copy has worked). When the token is created the same sheet changes to this step. It does not close and reopen.

Contents, top to bottom:

| Element | Measurement and style |
|---|---|
| Header row | Heading on the left, close button on the right |
| Warning | 16px below. 20px warning-triangle icon, then the text in `body-sm` weight 500, colour `foreground`. The icon and the words carry it, not a colour |
| Token box | 12px below. Full width |
| What it is | 8px below. `meta`, colour `muted` |
| "Copy token" | 24px below. Primary button, full width, 20px copy icon before the label |
| Copy result | 8px below the button. One line, `label` size. Its height is kept while empty, so "Done" does not move. Empty until the button is pressed |
| "Done" | 12px below. Outlined button, 48px tall, full width |

| Element | Text |
|---|---|
| Heading | Copy your token |
| Warning | This is the only time you will see this token. Copy it now. |
| Token box, accessible name | Token |
| What it is | Paste it into the device that will save with it. Anyone who has it can add items to your library, but cannot read anything. |
| Primary button | Copy token |
| Copy result, worked (check icon, colour `foreground`) | Copied. Paste it into your device now. |
| Copy result, failed (error icon, colour `danger`) | Couldn't copy. Press and hold the token to select it, then copy it yourself. |
| Outlined button | Done |
| Close button, accessible name | Close |

- "Copy token" keeps its label after a copy and can be pressed again. The result line stays until the sheet closes; it does not fade after a few seconds.
- On this step a tap on the scrim and the Escape key do **not** close the sheet. Only "Done" and the close button leave it, and they do the same thing.
- **Leaving after a copy worked:** the sheet closes, focus returns to "Create a token", and the new token is the first row, reading "Never used".
- **Leaving before any copy worked:** the sheet shows the confirmation below instead of closing.
- **Reloading the page or closing the app on this step:** the token is gone. The app does not show a browser "leave this page?" prompt, because phones do not show it reliably. The token's row is in the list as "Never used"; the owner revokes it and creates another.
- The token lives only in this step's memory. It is never in the address, in storage, in the list or in a log. When the sheet closes, it slides away still showing the token, for 180ms (100ms with reduced motion), and takes no taps or focus while it does. The token is gone once the sheet has slid away, and at once if the page is left or hidden, or the sheet opens again. There is no way to show it again.

### Leave without copying

Stitch: Settings - Leave without copying. A third view of the same sheet, shown when "Done" or the close button is pressed and no copy has worked. Focus goes to the heading.

Contents, top to bottom: heading (no close button); 12px; paragraph in `body-sm`, colour `foreground`; 24px; primary button, full width; 12px; outlined button, 48px tall, full width.

| Element | Text |
|---|---|
| Heading | Leave without copying? |
| Paragraph | This token will not be shown again. If you have not copied it, no device can use it and you will need to create a new one. |
| Primary button | Back to the token |
| Outlined button | Leave without copying |

- "Back to the token" and Escape return to the token step with the token still showing. Focus goes to "Copy token".
- "Leave without copying" closes the sheet. The row is in the list as "Never used". Focus returns to "Create a token".
- A tap on the scrim does nothing.
- Someone who selected and copied the token by hand also sees this view, because the app cannot tell. They press "Leave without copying". The paragraph is worded so that this is not alarming.

### Revoke a token

Stitch: Settings - Revoke confirm (focus on "Cancel"). "Revoke" on a row opens the Sheet as a confirmation. Focus goes to "Cancel", the safe choice.

Contents, top to bottom: header row (heading, close button); 12px; the token's label in `body` weight 500, at most two lines; 8px; paragraph in `body-sm`, colour `muted`; 24px; danger button, full width; 12px; outlined button, 48px tall, full width.

| Element | Text |
|---|---|
| Heading | Revoke this token? |
| Paragraph | The device using it will stop being able to save, starting now. Items it has already saved stay in your library. A revoked token cannot be turned back on. |
| Danger button | Revoke token |
| Danger button while working | Revoking… |
| Outlined button | Cancel |
| Close button, accessible name | Close |
| Error, could not revoke | Couldn't revoke the token. It is still active. Check your connection and try again. |
| Announcement after revoking | Token revoked. |

- "Cancel", the close button, Escape and the scrim close the sheet and change nothing. Focus returns to the row's "Revoke" button.
- While the button reads "Revoking…", it is a **Busy button** ([Components](#components)) and keeps focus. "Cancel" and the close button are marked `aria-disabled` and do nothing, and the sheet cannot be closed.
- On success the sheet closes and the row moves to the revoked group in its revoked state. Its "Revoke" button no longer exists, so focus goes to the row itself.
- On failure the sheet stays open with the error above the danger button, with an error icon. The error says the token is still active, because someone revoking a leaked token must not believe it worked.

### Focus order and screen readers

- **Page focus order:** wordmark, "Back", "Create a token", each "Revoke" from the top, "Sign out".
- **Headings:** "Settings" is the `h1`. "Capture tokens" and "Account" are `h2`, styled as section labels. Each sheet heading names its dialog.
- **The list** is a list, so a screen reader says how many tokens there are. A row reads: label, then line 2 in full. A revoked row reads "Revoked" as a word; the icon is decorative.
- **Sheets** are dialogs: focus moves in, stays in, and returns as described above. The revoke confirmation and the leave confirmation are alert dialogs described by their paragraph, so the consequence is read when they open.
- **The reveal.** When the sheet changes to the token step, focus moves to the heading "Copy your token" and the warning is read as the dialog's description. The token itself is **not** in a live region and is not part of any description: it is never read out unasked, since it is 47 characters of noise and may be heard by someone nearby. A screen reader user reaches it by moving to it, where it is named "Token".
- **Copy result.** The line is a status region: "Copied. Paste it into your device now." is announced politely each time the button is pressed (empty the line first so a second press is announced again). The failure text is announced as an alert.
- **Errors** under the field and above buttons are announced when they appear, as on sign-in.
- **After revoking,** "Token revoked." is announced politely from a status region on the page.
- **Touch targets:** every button is at least 44px tall and wide. The smallest are "Back", "Revoke", "Sign out" and the close button.
- **Larger text.** At 200% text size the rows, buttons and token box grow taller. When a token row or the account row is narrower than 320px, the button drops below the text, left aligned. The token box only ever grows downward.
- **Colour.** Revoked is an icon and a word. The warning is an icon and a sentence. Copy success and failure differ by icon and wording.

### Dark theme

Not rendered. Every colour comes from the tokens, so no dark-only rules are needed. Three things to check on the real screen: the token box is `sunken` `#2E2924` with `foreground` text; the danger button is a light `#F2A69E` fill with a dark `background` label; a revoked label in `muted` `#A99F92` is still 6.8 to 1 on the page.

### Desktop

Not rendered.

- From 768px wide, the page is a single column 640px wide, centred, with 24px side margins, the same as home. The top bar's content lines up with the column.
- "Create a token" is as wide as its label plus 20px side padding, left aligned, not full width.
- Each sheet is a dialog: 480px wide, centred, 12px radius, 24px padding, over the scrim. Same contents and order, buttons full width inside it. The token wraps onto two lines.
- Escape and scrim rules are the same as on a phone, including the token step, where neither closes the dialog.

### Do not approximate

- The token is shown once, whole, wrapping, in Geist Mono, selectable. Never shortened, never masked, never shown again anywhere.
- The sentence "A token can add items and nothing else. It cannot read anything." word for word.
- The warning "This is the only time you will see this token. Copy it now." and the fact that the scrim and Escape do not close that step.
- Leaving without a copy asks first.
- "Couldn't revoke the token. It is still active." keeps the words "It is still active."
- Revoked tokens stay listed, marked by an icon and the word "Revoked", with the right side left empty.
- Focus starts on "Cancel" in the revoke confirmation.
- The token is not announced by a live region.
- "Sign out" stays a form post, not a link.

### Open points for this issue

- **Removing a revoked token for good** is not designed. It belongs with the later issue for "delete what this token added", because deleting a token row loses the trace to the items it saved.
- **A long list of revoked tokens** is shown in full. If it grows past a screen, a later issue can fold revoked rows behind a "Show revoked" button.
- **An upload link issued just before a revoke** stayed usable for up to two hours and could store one file that never becomes an item. Since USE-101 no upload links are issued. The confirmation says saving stops "starting now", which is true for items. The owner may want this mentioned in the documentation rather than on the screen.

### Built in USE-17

The settings page is built to this section. These are the places where the build differs from it or settles something it left open. Each was written by the team and needs the designer's review.

- **Top bar wrapping.** Added in the USE-17 fix round, after the design review asked for 12px between the wordmark and the action: with that gap, "Settings" did not fit beside the wordmark on a 320px screen at 200% text and ran off the edge, so the action moves to a line of its own there. See **Top bar** in [Components](#components).
- **Top bar.** Built in the per-page top bar that the item page introduced (see [Top bar per page](#top-bar-per-page)): home has Save (desktop only) and "Settings"; settings has "Back". "Back" on settings is a plain link to home, not a step back in history as the item page's is. When the tab is out of date the top bar shows the wordmark alone, as on every page.
- **Loading.** The paragraph and the limit line show, then a `sunken` block, 48px tall, in place of "Create a token" (192px wide on desktop), then the two skeleton rows. The button cannot work before the page knows whose tokens it is showing, and no control is shown that does nothing. The account section shows "Sign out", which already works, with a `sunken` bar in place of the address.
- **Signed out while pressing something** (create, revoke, "Try again"): the item page's message, "You've been signed out. Sign in again to continue.", with the text button "Sign in again" below it, where that press's other errors show. In the create sheet the label stays in the field. The sign-in gate in front of the page answers a signed-out press by redirecting it to the sign-in page, so the press ends without a reply; the page then asks the session check, and shows this message when that says signed out.
- **Tab out of date.** Home's notice takes the place of everything below the top bar, the account section included, and an open sheet goes with it, the token step too. "Reload" loads the page for whoever is signed in now, with its own "Sign out".
- **Ten tokens after a sheet closes.** Focus goes to the limit line, which has taken the place of "Create a token".
- **A token made while the list could not be read.** The list keeps its "Couldn't load" state after the sheet closes; the new token shows after "Try again" or a reload. One row alone would read as the whole list.
- **Revoking a token that is no longer there** (deleted through the database API, for example): the sheet closes and the row goes. Nothing is announced. Focus goes to "Create a token", or to the limit line when it shows.
- **No address in the session.** The account line reads "Signed in".
- **Escape on the leave step** goes back to the token step, as designed. If a browser closes the dialog anyway on a step that may not be closed, it opens again at once.
- **Buttons at work** ("Creating…", "Revoking…", "Try again" while it asks) are marked `aria-disabled`, not `disabled`, so they keep focus, as the accessibility checks ask. A sheet's close button and "Cancel" are marked the same way while it works and do nothing.
- **Line 2 of a row** is built like the item row's metadata line: each part keeps its own separator, and no line starts or ends with " · ".
- **Dates** are drawn in UTC by the server and in the device's time zone as soon as the page runs.
- **Desktop dialog.** As the add sheet's, a 1px `border` on all sides, and it moves as the add sheet's does (USE-311, USE-332).
- **A copy that gets no answer.** If the browser has not said whether the copy worked after 3 seconds, the failure line shows. Chrome was seen leaving the request unanswered.
- **Leaving the page while a sheet is open.** Next.js keeps a page that is left, hidden, and shows it again on Back, Forward or a link. As the settings page is hidden, its sheet is closed and given up, whatever step it was on, and a token on it is dropped from the page. Coming back shows the list, with a token made meanwhile as a row reading "Never used", never the token. Leaving the token step by the browser's Back does not ask "Leave without copying?" first: the browser does not let a page hold up its own Back. No link on the page can be pressed while the token step is open, because the sheet is modal.
- **Returning by "Settings" after leaving by "Back"** in the same visit otherwise shows the page as it was left, so "Last used" is not read again until the page is loaded again.
- **Focus outline on a row after revoking.** On a phone the 2px `accent` outline sits 2px inside the row, within its 16px padding. From 768px, where the row has no side padding, it sits 2px outside the row, so it never touches the label.
- Looked at in Chrome against a production build: desktop in the dark theme (empty, create sheet with "Enter a label.", the refused-label error, the token step, Escape and a tap outside on the token step, leave without copying, copied, revoke confirmation, revoked row, ten active tokens, hostile and long labels); a 390px frame in the light theme (list, two-line labels, revoke confirmation, token step, copy failed, out of date) and in the dark theme at 200% text; keyboard order and focus on open and close of every sheet. In the fix round: the browser's Back from the token step, then Forward, and then home's "Settings"; Back and Forward from the leave step; after each, no copy of the token anywhere in the document and no dialog open. Signed out while revoking and while creating, after the session cookie was cleared by the page's own sign-out form. The top bar at 320px and 200% text on home, settings and an item. Not seen in a browser, covered by render tests only: loading, could not load and "Try again", signed out on "Try again", "Creating…", "Revoking…", could not create, could not revoke, an eleventh token refused, the create sheet at phone width, a real phone, a screen reader.

## Sign out everywhere (USE-48)

The owner ends every session at once, from settings, after one confirmation: every browser and the installed app, this one included, then need a new code. Capture tokens keep working. The mechanics are in the architect's plan in USE-48 (section 7 lists the states); this section covers what the screens show and say.

The design assumes the plan's **per-request session check** (other devices are refused at their next request). The owner decided on 6 December 2026 to keep that check, so the lines marked "without the check" below are not used.

Stitch: Settings - Sign out everywhere, idle; Settings - Sign out everywhere confirm; Settings - Sign out everywhere failed; Settings - Sign out everywhere, working, dark; Sign in - Signed out everywhere; Sign in - Session ended on another device; Settings - Sign out everywhere in the account row (variant, not taken). All phone width. The other states are in the tables below, in words.

### Where it lives

| Variant | What shows | Verdict |
|---|---|---|
| A. Its own block under the account row | The account row is unchanged ("Signed in as …", "Sign out"). Below it, one paragraph that says what it is for, then an outlined "Sign out everywhere". Stitch: Settings - Sign out everywhere, idle | **Taken** (designer's recommendation). The paragraph says when to use it (a lost phone or laptop), so nobody presses it to sign out normally. The two buttons are on different lines, so a thumb going for "Sign out" does not land on it |
| B. A second button in the account row | "Sign out" and "Sign out everywhere" side by side, no explanation. Stitch: Settings - Sign out everywhere in the account row (variant, not taken) | Not taken. Two outlined buttons with nearly the same words, side by side, invite the wrong one; nothing says why to use the second; at 320px or 200% text they stack anyway |

The settings page order (under [Settings page order](#settings-page-order)) does not change: Account stays last.

### The control

Stitch: Settings - Sign out everywhere, idle.

| Element | Measurement and style |
|---|---|
| Account row | Unchanged (see [Page layout](#page-layout)) |
| Paragraph | 24px below the account row. `body-sm`, `muted`. 16px side margins, as the account row |
| "Sign out everywhere" | 12px below. **Button, outlined** (not danger), 48px tall, as wide as its label plus 16px side padding, left aligned, at every width. `accent` label, no icon |
| Bottom padding | 40px plus the safe area, as before, now below this button |

| Element | Text |
|---|---|
| Paragraph | Lost a phone or laptop? Sign out everywhere ends every session, this one included. Each device will need a new code from your email. |
| Paragraph, with the authenticator app on or its state not known | Added in USE-49: see [6. Sign out everywhere and the ended line](#6-sign-out-everywhere-and-the-ended-line) |
| Button | Sign out everywhere |

- **Not red on the page.** It is a safety control the owner should feel free to reach for, and it loses nothing saved. The danger colour is kept for the confirming button, as with "Revoke token".
- **Tab order:** after "Sign out", then "Delete account" (USE-105).

### The confirmation

Stitch: Settings - Sign out everywhere confirm (focus on "Cancel"). The Sheet as an alert dialog, the revoke and delete confirmations' pattern; from 768px the 480px dialog.

Contents, top to bottom:

| Element | Measurement and style |
|---|---|
| Header row | Heading on the left, close button on the right |
| Paragraph | 12px below. `body-sm`, `foreground` |
| Lines | 12px below, 8px apart. Each: a 16px icon aligned with its first line, 8px gap, text in `meta`, `muted` |
| "See your capture tokens" | Directly under the token line's text, indented with it. Text button, `accent`, underlined, `label` size, at least 44px tall |
| Error area | Empty until a failure. 24px below the last line, then 12px above the danger button. 16px error icon (the shared error line) and the message in `label`, `danger`. An alert region |
| Danger button | 24px below the last line (or 12px below the error). **Button, danger**, full width |
| Outlined button | 12px below. 48px tall, full width |

| Element | Text |
|---|---|
| Heading | Sign out everywhere? |
| Paragraph | Every browser and the installed app, this one included, will need a new code from your email to get back in. |
| Paragraph, with the authenticator app on or its state not known | Added in USE-49: see [6. Sign out everywhere and the ended line](#6-sign-out-everywhere-and-the-ended-line) |
| Line, clock icon: when (with the check) | Other devices are signed out the next time they load anything. What is already on their screen stays until then. |
| Line, clock icon: when (**without the check**) | Other devices may stay signed in for up to an hour. |
| Line, key icon: 1 or more active tokens | Your 3 active capture tokens keep working. Revoke any you don't recognize. (1: "Your 1 active capture token keeps working. Revoke it if you don't recognize it.") |
| Line, key icon: no active tokens | You have no active capture tokens. (no link) |
| Line, key icon: the token list could not be read | Capture tokens keep working. Revoke any you don't recognize. |
| Line, phone icon: only while the authenticator app is on | Added in USE-49: see [6. Sign out everywhere and the ended line](#6-sign-out-everywhere-and-the-ended-line) |
| Token link | See your capture tokens |
| Line, upload icon: only while an import is running or paused on this device | The import running on this device stops. Items it already saved stay. |
| Danger button | Sign out everywhere |
| Danger button while working | Signing out… |
| Outlined button | Cancel |
| Close button, accessible name | Close |

- **The count** is the number of active (not revoked) tokens in the list the page already holds; no extra request. It is a numeral.
- **"See your capture tokens"** closes the sheet without doing anything, scrolls the "Capture tokens" heading to the top and moves focus to it (tabindex -1, no visible outline). It is a button, not an anchor link, because the page behind a modal cannot be reached.
- **The pictures sentence** ("…and its pictures can load for up to 10 minutes") came from the residuals in threat 121: signed image links already issued stayed valid. Since USE-130 no image link exists: pictures come through the app with the session, so another device's new picture requests are refused like any other request, and its cached pictures are cleared when it reaches the sign-in page. The clause was dropped (copy change for the design review, USE-130); what the device already shows is covered by "What is already on their screen stays until then."
- "Cancel", the close button, Escape and a tap on the scrim close the sheet and change nothing. Focus returns to "Sign out everywhere".

### Working

Stitch: Settings - Sign out everywhere, working, dark. The danger button reads "Signing out…". Both buttons and the close button are `aria-disabled`; Escape, the scrim and the token link do nothing; a second press sends nothing. Focus stays on the danger button. No spinner: the word carries it.

### Answers

| Answer | What shows |
|---|---|
| Done (`ok`) | A full load of the sign-in page, which shows the done line. See [After signing out everywhere](#after-signing-out-everywhere). Nothing on the settings page says "done" first |
| No usable answer (offline, the request did not get through) | Sheet stays. Error area: "Couldn't sign out everywhere. Nothing changed: you're still signed in on every device. Check your connection and try again." The button reads "Sign out everywhere" again and is the retry. Stitch: Settings - Sign out everywhere failed |
| A server error (5xx), or `forbidden` | Sheet stays. "Couldn't sign out everywhere. Nothing changed: you're still signed in on every device. Something went wrong on our side. Try again." |
| `signed_out`: this browser was already signed out | Sheet stays. Error area: "You've been signed out here, so no other device was signed out. Sign in again, then sign out everywhere." with the text button "Sign in again" directly below, as elsewhere |
| `account_changed`: the tab is out of date | Home's out-of-date notice replaces everything below the top bar, and the sheet goes with it. Its paragraph gains a second sentence: "No device was signed out." |

- **"Nothing changed: you're still signed in on every device."** is in every failure, as "It is still active." is in a failed revoke. Someone whose phone was just stolen must not believe it worked.
- **A refusal never looks like Done.** The architect's plan sends `signed_out` straight to sign-in; this design keeps the sheet open instead, because a sign-in page right after pressing would read as success while every other device is still signed in. This needs the architect's and developer's agreement.
- **An answer that was lost after the server acted.** If the request reached the sign-in service and only the reply was lost, the other sessions are gone though the sheet says "Nothing changed". After a no-usable-answer failure the page asks the session check once; if it says signed out, the page loads sign-in **without** the done line (the app cannot confirm it). The next device to be used then shows that it worked.

### After signing out everywhere

On this device: the same clean-up as "Sign out" (marker, import records, share inbox; architect's plan), then a full load of `/sign-in`.

USE-105 puts two more lines in the same place: "Your account is deleted." and "You're signed out." (see [Delete your account](#delete-your-account-use-105)).

**Done line on sign-in.** Stitch: Sign in - Signed out everywhere. 24px below the tagline and 24px above the "Sign in" heading, the sign-in column's side margins. No box, no close button, it does not fade:

| Part | Text and style |
|---|---|
| Line 1 | 16px check-circle icon, 8px gap, "Signed out on every device." in `label` weight 500, `foreground` |
| Line 2 (with the check) | "Each one needs a new code to get back in." in `meta`, `muted`, under line 1's text |
| Line 2 (**without the check**) | "Other devices may stay signed in for up to an hour." |

- It is text only. A link that fakes it shows a harmless sentence. It shows once: after the load the marker that asked for it is removed from the address, so a reload shows the plain sign-in page.
- It goes when the owner presses "Send code".

**Another device, afterwards.** Stitch: Sign in - Session ended on another device. When the device next loads anything it lands on sign-in. When the ended marker is present (architect's plan, section 5), the same kind of line shows in the same place:

| Part | Text and style |
|---|---|
| Line 1 | 16px info-circle icon, 8px gap, "You were signed out on this device." in `label` weight 500, `foreground` |
| Line 2 | "Sign in again to continue. If you didn't expect this, sign in and check your capture tokens in Settings." in `meta`, `muted` (USE-49; was "If you didn't do this, …". See [6. Sign out everywhere and the ended line](#6-sign-out-everywhere-and-the-ended-line)) |

- Not in `danger`: being signed out is expected after the owner pressed the button on another device. Line 2 covers the case where they did not (threat 122) without alarming the usual case.
- The marker and this line are part of the owner's question 2 in the plan. Without the marker, the device shows the plain sign-in page; nothing else changes.
- An open page on that device that has not been used shows what it showed until its next request or until it comes back to the front (existing checks), then goes to sign-in.

**Other tabs of this browser** follow the existing session signal into sign-in, without the done line.

### Loading and out of date

| State | What shows |
|---|---|
| Loading (`SettingsLoading`) | The paragraph shows. In place of the button, a `sunken` block 48px tall and 192px wide, as "Create a token" has. "Sign out" works, as today. No control is shown that cannot work |
| Tab out of date | Home's notice replaces the account section with everything else, as today |
| Could not load the token list | The control works. The confirmation uses the "could not be read" token line |

### Focus and announcements

- **Opening.** Focus goes to "Cancel". The dialog is named by its heading and described by its paragraph and the lines that show, in order. The token link is not in the description.
- **Closing without acting.** Focus returns to "Sign out everywhere". After the token link, focus goes to the "Capture tokens" heading.
- **Failure or signed out.** The message is announced from the alert region. Focus stays on the danger button. If the message pushes it out of view, the sheet scrolls so it is in view.
- **Done line and ended line on sign-in.** In a polite status region, filled after the page loads so each is announced once. Focus goes where the sign-in page already puts it.
- **Never in an announcement or an attribute:** the address, a token label or a session detail.

### Phone, desktop, 320px, 200% text and dark theme

- **Phone.** The control is at the end of settings; the confirmation's buttons are in the lower half of the screen, in thumb reach.
- **Desktop.** From 768px the 640px column; the button stays as wide as its label. The confirmation is the 480px dialog, 12px radius, 24px padding, with a 1px `border` on all sides, fading in as it rises 8px (moment 4).
- **320px and 200% text.** The paragraph and lines wrap; icons keep 16px and align with the first line. When the sheet is taller than the screen less 24px, it scrolls inside its frame, header row included, and focus on "Cancel" scrolls into view. Buttons never clip their labels.
- **Dark theme.** Tokens only. Stitch: Settings - Sign out everywhere, working, dark. The danger button is `#F2A69E` with a `#1A1714` label, 9.1 to 1; the lines are `muted` `#A99F92`, 6.9 to 1; the token link is `accent` `#8FC7B4`, 9.4 to 1.
- **Not by colour alone.** Failures have an error icon and words; the done line a check icon; the ended line an info icon. The page button and the danger button differ by place and wording, not only by colour.

### Do not approximate

- One confirmation, focus starting on "Cancel", which cannot be closed while "Signing out…" shows.
- The confirmation says this device is included, when other devices are signed out, and that capture tokens keep working, with the live count and the way to the token list.
- Every failure says "Nothing changed: you're still signed in on every device."
- A `signed_out` or `account_changed` answer never leads to the done line.
- The done line shows only after a confirmed `ok`, and is text only.
- "Sign out everywhere" on the page is outlined, not red; the danger colour is only inside the confirmation.
- "Sign out" stays a form post, unchanged.

### Awaiting decisions (USE-48)

- **The per-request session check** (plan, question 1). Kept, decided by the owner on 6 December 2026: the copy above is used, not the two lines marked "without the check".
- **The ended marker and the "You were signed out on this device." line** (question 2). Kept, decided by the owner on 6 December 2026: a session ended from another device clears that device's import records.
- **The 5-minute check while a tab is visible** (question 5) changes no wording: "the next time they load anything" stays true, and the check only makes it sooner. Kept, decided by the owner on 6 December 2026.
- **`signed_out` keeps the sheet open** instead of going to sign-in, as the plan proposed. Designer's recommendation; for the architect and developer to agree.
- **"Also revoke recent tokens"** (question 3) is not designed. If wanted later, it is a checkbox in this confirmation, off by default, under the token line.

### Built in USE-48

- **The sheet's `signed_out` state is a fallback that is rarely seen.** When this browser's session has already ended, the proxy answers the press before the server function can, and the page lands on sign-in with "You were signed out on this device." instead; the sheet's message stays for the case where the proxy let the request through.

## Item detail (USE-21)

One page per saved item, at `/items/<id>`. It is a reading page: everything the app knows about the item, top to bottom in one column, with two actions (open the link, copy the link). Trying a failed item again is a separate issue; its design is under [Trying again](#trying-again-separate-issue). Nothing on it can be edited but the title and tags, through "Edit title and tags" under the header (USE-50, built, not yet checked on the owner's phone; see [Correcting an item's title and tags (USE-50)](#correcting-an-items-title-and-tags-use-50)). "Delete item" at the end of the page is under [Delete an item](#delete-an-item-use-45).

Everything that came from a page, a picture or a model is shown as plain text. That is the title, the summary, the tags, the read text, and also the address. The owner's note and a token label are treated the same way.

### Getting there and back

- Every row on home and in search results is a link to its item. See [Item row](#components).
- The top bar has the wordmark on the left and one action on the right: the `muted` text button "Back" with a 16px left-arrow icon, the same control in the same place as on settings. There is no Save button on this page, on phone or desktop. The top bar is therefore set per page, not once for the whole signed-in area; see [Top bar per page](#top-bar-per-page).
- **Back returns to where the person was.** When they came from home in this visit, "Back" goes one step back in history, exactly like the browser's back button, and home shows what it showed before: the same rows, with every page loaded by "Show more"; or the same search query and results; at the same scroll position; with keyboard focus on the row that was opened. The rows, the search, the place and the focus are the same once the router has let home go ([Home made again (USE-193)](#home-made-again-use-193), [Home made again with a search (USE-249)](#home-made-again-with-a-search-use-249)). The list is then brought up to date in place (USE-154): what was saved meanwhile, and imported images read meanwhile, take their place in it, the rows on screen stay where they are when the list is scrolled down, and nothing says so. On the Back from the item, the row that was opened stays, with focus on it, even when the item is now counted in the import row, as an imported image is after "Analyze this" or "Try again". It also stays on a later Back to home made before home has been read once since then, as when the person goes to Settings and back while home is still being read. Otherwise it folds into the import row the next time home is read, on a later Back or by a link to home (USE-161). The one exception: after more than five pages (150 items) were saved meanwhile, the list starts over from the newest. Home that was empty shows the loading list until it knows, never the guide (USE-107) first. When the page was opened directly (a new tab, a reload, a bookmark), "Back" is a plain link to `/`.
- Home's list, and the search query with what was below the box, are kept in memory for the life of the page (USE-193, USE-249). Never in the address, never in storage. A reload of home starts fresh, as before.
- If the item's status changed while it was open, its row shows the new status on return.
- A thumbnail that cannot be loaded (the session ended, the account's image limit, a missing file) falls back to its placeholder. It never shows a broken image, not even before the page's script runs (USE-148). Since USE-130 a thumbnail's address does not run out: the browser keeps the picture for a day and asks again after that.
- The browser tab title is the fixed text "Saved item", in the app's usual title pattern. It never contains the item's title, so saved content does not go into browser history.

### Layout

One column, 16px side margins, everything left aligned. Parts with nothing to show are left out entirely: no empty label, no "None". Blocks after the header are separated by a 1px `border` hairline with 20px above and below it.

Order for every kind:

1. Header: title, metadata line, token line
2. Status block (pending or failed only)
3. Image block (image items)
4. Link block (link items)
5. Your note
6. Summary
7. Tags
8. Read text: "Text from the page" or "Text in the image"
9. Not-analyzed paragraph (items marked "don't analyze"), in place of 6 and 8, with "Analyze this" on a ready item (USE-61)
10. "Delete item", after a hairline, in every status (USE-45)

| Kind | Ready | Pending | Failed | Not analyzed |
|---|---|---|---|---|
| Link | 1, 4, 5, 6, 7, 8. Stitch: Item - Link, ready | 1, 2, 4, 5 | 1, 2, 4, 5. Stitch: Item - Link, failed, without its "Try again" button | 1, 4, 5, 9 |
| Image | 1, 3, 5, 6, 7, 8. Stitch: Item - Image, ready | 1, 2, 3, 5 | 1, 2, 3, 5 | 1, 3, 5, 9 |
| Note | 1, 5, 6, 7 | 1, 2, 5 | 1, 2, 5 | 1, 5, 9 |

USE-50 (built, not yet checked on the owner's phone) adds the edited line and "Edit title and tags" to the header, and shows the tags (7) in every status when there are any; the not-analyzed line then takes the place of 6 and 8 only. See [1. The item page](#1-the-item-page).

### Header

| Part | Spec |
|---|---|
| Title | An `h1` in `heading` (Newsreader 22px, weight 500), `foreground`, 24px below the top bar. Never cut off: it wraps to as many lines as it needs and long words break. Always `foreground`, also while pending |
| Title when the item has none | Link: the host, as in the link block. Note: "Note". Image: "Image". Never the first words of the note or the whole address; both are shown in full further down |
| Metadata line | 8px below, `meta`, `muted`: kind icon, kind word ("Link", "Note", "Image"), " · ", "Saved 12 Nov 2026 at 14:05". The date is day, short month, year; the time is 24-hour, in the device's time zone; both inside a `time` element. For a not-analyzed item: " · ", crossed-eye icon, "Not analyzed". The wrap rule for " · " from the item row applies |
| Token line | Only when a capture token added the item. 4px below, `meta`, `muted`: "Added with " and the token's label. Shown the same way when the token has since been revoked. Not a link |

### Status block

Only for pending and failed items. 20px below the header. No box and no fill.

**Pending.** Not rendered. Spinner icon and the status words in `label` size, weight 500, colour `pending`. 8px below, a paragraph in `body-sm`, `muted`. 4px below, the text button "Check now" (`accent`). The page does not update by itself. "Check now" asks again; while it asks it reads "Checking…" and is a **Busy button** ([Components](#components)), keeping focus. The page also asks again when its tab comes back to the front. When the item has become ready the page shows it; when it has not, nothing changes.

**Failed.** Since USE-207: a 16px info icon and the status words in `label` size, weight 500, colour `foreground`, with the icon top-aligned to the first line. 8px below, a paragraph in `body-sm`, `muted`, which says that the item is saved, why it wasn't read, and what is missing. Then "Try again", under [Trying again](#trying-again-separate-issue), only when another try could work (built in USE-33; in USE-21 the block was these two lines). Why it failed is shown only in the fixed words of [A link whose page can't be read (USE-207)](#a-link-whose-page-cant-be-read-use-207): never a status number, a code or anything the site sent.

### Trying again (separate issue)

Not built in USE-21. Everything about retry is here, so the item page above stands without it.

- 16px below the failed paragraph, an outlined button "Try again", 48px tall, as wide as its label. Stitch: Item - Link, failed.
- Pressing it: the button reads "Starting…" and is a **Busy button** ([Components](#components)), keeping focus. When the retry has started, or the item turns out to be pending already, the block becomes the pending block and "Reading this page…" (or image, note) is announced.
- The button shows only when another try could work: for the values `unreachable` and none of [USE-207](#a-link-whose-page-cant-be-read-use-207), and never for an item marked "don't analyze". It is a hint only: the database decides, so a race or a page left open from before can still be answered `not_retryable`.

| Answer | What shows |
|---|---|
| Started, or already pending | The pending block |
| Already ready | The page shows the ready item, and "Ready" is announced |
| It can never work (`not_retryable`) | The button is removed. In its place: a 16px info icon and the "can't be read" line in `body-sm`, `muted` (USE-207; it was the error icon in `danger`). After a reload the page has the item's value, and shows no button for a value that can't change |
| Limit reached (`retry_limit`) | The button stays and is enabled. 8px below it: a 16px pause-circle icon in `pending` and the "limit" line in `label` size, `foreground`, the Limits style for a wait with a known end (USE-207; it was the error icon in `danger`) |
| No answer, or a server error | The button returns. 8px below it: error icon and the "couldn't start" line in `label` size, `danger` |
| Signed out | The signed-out message and "Sign in again" under the button |
| Not found | The not-found screen |

| Element | Text |
|---|---|
| Button | Try again |
| Button while starting | Starting… |
| It can never work | This can't be read, and trying again won't help. What you saved is still here. |
| Limit reached | This has been tried as often as allowed for now. Try again in 24 hours. |
| Could not start | Couldn't start. Check your connection and try again. |
| Button, accessible name | Try again to read this page / Try again to read this image / Try again to read this note: the visible words first, then visually hidden text inside the button |

Tab order: "Try again" comes straight after "Back". A failed row on home never has a button; the item page is the only place to try again.

#### Built in USE-33

"Try again" is built to the section above, with the copy word for word. These are the places where the build differs from it or settles something it left open. Each needs the designer's review.

- **"Starting…" is marked busy, not disabled.** The button carries `aria-disabled` and ignores presses while it starts, so keyboard focus stays on it, as on "Check now" and "Show all". It reads "Starting…" for at least 600ms, as "Checking…" does.
- **Where focus goes when the button goes.** When the block becomes the pending block, focus moves to its "Check now". When `not_retryable` removes the button, focus moves to the sentence that takes its place, so it is read out and focus does not fall to the top of the page. When the item turns out to be ready, focus moves to the title. See [Headings, names and focus](#headings-names-and-focus). Focus is moved in the same task as the change that removed the old control, before anything is painted.
- **A failed item marked "don't analyze" shows no button and no "can't be read" line.** The page knows trying again cannot help, so the failed block is its two lines; the "Not analyzed" paragraph further down already says why. A control that cannot work is not shown. Since USE-207, when "Check now" or "Analyze this" turns the page into such an item, focus goes to its status line and paragraph, not to the title, so the reason is heard.
- **Already ready.** The page asks for the item again and shows it, and "Ready" is announced. If, in a rare race, that answer is pending, the page shows the pending block, announces "Reading this page…", "Reading this image…" or "Reading this note…", and focus goes to "Check now". If it is failed, the button reads "Try again" again and keeps focus, nothing else on screen changes, and "Page couldn't be read", "Image couldn't be read" or "Note couldn't be read" is announced (USE-32). If it is failed for good (USE-207), the button goes, focus moves to the status line and paragraph, and nothing is announced. If that request gets no answer, the button returns with the "couldn't start" line, although the retry was not needed.
- **The limit line says "Try again in 24 hours."** The per-item limit counts the last 24 hours and the account limit a UTC day, so 24 hours from the refusal is always enough for both, wherever the person is. "Tomorrow" was untrue near midnight and far from UTC. Numbers: the owner's decision of 5 December 2026 (3 retries of an item in 24 hours, 50 a day per account).
- **The button's accessible name starts with its visible words**: "Try again" followed by visually hidden " to read this page" (or image, note) inside the button, not from aria-label, so a voice command that says the visible label finds it.

### Link block

For link items, in every status. It is where the owner sees where the link really goes before opening it.

| Part | Spec |
|---|---|
| Host | Alone on a line, `body` (16px), weight 500, `foreground`. It is the host of the saved address as the browser's address parser reads it, never a guess from the text. The whole host is shown, every label of it, with `www.` and a port if the address has one. It is never shortened; it wraps and breaks anywhere. A host with letters outside ASCII is shown in its `xn--` form, so look-alike letters cannot pass for a known name |
| Address | 4px below, `meta`, `muted`, plain text, wraps and breaks anywhere. It is not a link and not underlined. An address that can be opened is shown as the browser reads it, which is the address "Open link" leads to; one that cannot be opened is shown exactly as saved. Over 200 characters: the first 200, then "…", then the underlined text button "Show full address", which becomes "Show less" |
| Open link | 16px below. A primary button, full width on a phone: "Open link" and a 16px external-link icon after the label. It is a link element: new tab, no opener, no referrer |
| Copy link | 4px below. A text button in `accent`. Copies the address the address line shows, in full: for an address that can be opened, the one "Open link" leads to; otherwise the address exactly as saved. The label reads "Copied" for 2 seconds, then returns |

An address that is not `http` or `https`, or that the parser cannot read: no host line and no "Open link" button. The address shows as text, and under it one line in `meta`, `muted` says it cannot be opened. "Copy link" stays. Not rendered.

The address line shows the host in the same form as the host line, including `xn--`. The two lines never show different spellings of one host.

When the link led somewhere else when Tuckaway read it, a second part follows in the same block: the address it led to, with its own outlined "Open" and "Copy address", and the main button then names its host. See [Where a link led (USE-57)](#where-a-link-led-use-57) (built and reviewed).

Link items show no picture. Link thumbnails are not built.

### Image block

For image items, in every status.

- **The picture.** Full column width, 6px radius, the whole picture uncropped (`contain`) on a `sunken` box. The box takes the picture's own shape, at most 70% of the screen height and at least 120px tall. Alt text: "Saved image".
- **While it loads.** The `sunken` box at 4:3 with a 24px image icon in `muted`, centred. No spinner. The box takes the picture's shape when it arrives.
- **If it does not load.** The page asks the picture's address once, by itself, why it did not load, and shows the picture that answer brings, if any (USE-130). If that also fails: the placeholder box stays; 8px below, error icon and a message in `label` size, `danger`; then the text button "Try again", which asks the same way. While it asks, the message's words go but its space stays, so "Try again" stays exactly where it is, marked busy (`aria-disabled`, `muted`), with focus on it. The answer then shows in that space and is announced. After the press, focus goes as follows. When the picture loads, it moves to "View full size". When the answer says the person is signed out, "Try again" goes, the signed-out message and "Sign in again" show, and focus moves to "Sign in again". For the day's limit (section 7) and the image allowance (USE-166), the line takes focus. Any other answer leaves it on "Try again". See [Retry states (USE-148)](#retry-states-use-148).
- **While the page is open.** A picture already on screen stays. Since USE-130 its address does not run out, so nothing is asked again.
- **"View full size."** A text button in `accent`, 4px below the picture, shown once the picture has loaded. It opens the picture over the whole screen in a dialog; it never opens a new tab and the picture's link is never shown as text. Not rendered.
- **The full-size view.** `background` fill edge to edge. A 56px top row with a 44px close button on the right (cross icon, name "Close"). Below it the picture at its own pixel size, in an area that scrolls both ways, starting at the top left. A picture narrower than the screen is centred. Pinch zoom stays available. Escape and the close button close it, and focus returns to "View full size". While it is open the page behind does not scroll, and closing it leaves the page where it was. It uses the picture already loaded. Leaving the page closes it, without moving the page shown next, and it stays closed when the page is shown again (USE-149).

#### Retry states (USE-148)

*Designer, 22 December 2026* (the comment "Design: picture retry states (USE-148)" on USE-148), from the design re-review of USE-130 (comment 4c9820b8 on USE-130), against main at `31289a7`. Built in USE-148.

* **No new words.** Every word here is already in the app.
* **No Stitch screen.** None of these states is drawn in Stitch, and none adds anything to see.
* **Checked by the designer:** the picture's states at 320px with 200% text, light and dark, in a throwaway mock built from this file's tokens, and the thumbnail cover in Chromium. Neither is in the repository.

**1. While the page asks, nothing moves.**

| Part | Spec |
|---|---|
| The message | Its words go, but its space stays, at the height it had. Nothing in that space is shown or read |
| "Try again" | Stays exactly where it is, marked busy (`aria-disabled`, `muted`), with focus on it. A second press sends nothing |
| How long | From the press until the answer shows, including drawing a picture that came back |
| The answer | Shows in that space, in its own words and style. It is announced from the alert region, even when its words are the same as before. If it takes more or fewer lines than the message before it, what is below moves then, once |

* **The words go** so that a press is seen to do something by more than colour. Until now, "Try again" turning `muted` was the only sign apart from the jump.
* **The space stays** so that "Try again", and everything below it, doesn't jump up under the finger. Until now it moved up by the message's height and 8px: 28px for "Couldn't show this image." at 320px, and 86px with 200% text.
* **A repeated answer is announced again,** because it is put in afresh, not left in place. Someone using a screen reader then hears that the press was answered.

**2. Signed out after a press: only "Sign in again".**

* The message becomes the item page's signed-out message, "You've been signed out. Sign in again to continue.", with the text link "Sign in again" below it, as for the page's other controls ([Other states](#other-states)).
* "Try again" goes. No press can work until the person signs in.
* Focus moves to "Sign in again". When the page asked by itself, without a press, focus stays where it was.

**3. Where focus goes after a press.**

| Answer | "Try again" | Focus |
|---|---|---|
| The picture | Goes. "View full size" shows | "View full size" |
| Signed out | Goes. "Sign in again" shows | "Sign in again" |
| The day's image limit (Limits, section 7), or the image allowance (USE-166) | Goes | The line (`tabindex="-1"`) |
| The minute's limit, a missing picture, or no answer | Stays | "Try again" |

A picture whose file won't open still turns the whole page into "This item can't be read" (USE-140), as today.

**4. A thumbnail that failed before the script runs** shows the plain `sunken` box, never the browser's broken-image icon. The rule is under [Thumbnail placeholder](#components).

| Variant | A failed thumbnail before the script runs | Verdict |
|---|---|---|
| A | A plain `sunken` cover over the whole picture: the box with no icon, until the script removes the picture | **Taken.** It hides whatever the browser draws for a failed picture, so it doesn't depend on how that looks |
| B | A cover over only the browser's 16px icon and its 1px border, so the kind icon shows through | Not taken. In today's Chromium it looked exactly like the placeholder, but it depends on where the browser draws its icon. If that changes, part of the broken icon shows again |
| C | No picture in the page the server draws: the script adds the thumbnails | Not taken. Every picture would wait for the script, even one that loads |

**5. Checks**

* **320px with 200% text, light and dark,** in the mock:
  * While the page asks, "Try again" stays where it was: 382px from the top, as before the press. With the message removed, as built now, it moved up to 296px.
  * The kept space is empty to a screen reader too. Chromium's accessibility tree had no text there when the message was only `visibility: hidden`.
  * "Couldn't show this image." takes two lines. The signed-out message takes three, and "Sign in again" below it is at least 44px tall, with the 2px `accent` focus ring.
  * Nothing scrolls sideways.
* **The thumbnail cover in Chromium,** at 1×, 2× and 3×, with 100% and 200% text, light and dark, compared pixel by pixel:
  * A failed picture matched the plain `sunken` box, apart from a few anti-aliased pixels in the rounded corners. In the dark theme they make, at most, a faint grey dot at each corner.
  * A picture still loading, with the cover rule, matched the placeholder with its icon exactly.
  * A loaded picture showed as before.
  * Not checked: Safari, and a real phone.
* **Contrast,** light then dark: the message in `danger`, 6.9 and 9.1 to 1; the busy "Try again" in `muted`, 5.6 and 6.9 to 1; "Sign in again" in `accent`, 7.0 and 9.4 to 1.

**6. Do not approximate**

* "Try again" never moves while the page asks.
* The answer is always announced, even when it repeats the last one.
* No "Try again" beside "Sign in again".
* No broken-image icon and no grey border on a thumbnail, at any moment.
* The cover never shows while a picture is loading or once it has loaded.

### Text sections

"Your note", "Summary", "Tags" and the read text. Each has a label: an `h2` in `caps`, uppercase, 0.06em letter spacing, weight 500, `muted`, with no hairline under it. Content starts 8px below.

| Section | Content |
|---|---|
| Your note | `body` (16px), `foreground`. Line breaks kept |
| Summary | `body`, `foreground`. 8px below, one line in `meta`, `muted`: the "written automatically" line |
| Tags | `body-sm` (15px), `foreground`. Plain words separated by " · ", wrapping, with the row's wrap rule for the separator. In markup a list, so a screen reader says how many there are. They are not buttons, links, chips or pills, and nothing about them suggests they can be pressed |
| Text from the page, Text in the image | `body-sm`, `foreground`, line height 1.5. Line breaks kept. Not monospaced |

Every block of saved text sets its own reading direction from its content, and long unbroken strings break instead of widening the page. All of it can be selected and copied.

**Long text.** The note and the read text are each collapsed when longer than 1,200 characters: the first 1,200, cut back to the last space when one is near, then "…". 8px below, an outlined button "Show all", 48px tall, as wide as its label. Pressed, the section shows everything in the page itself, with no inner scroll area, and the button, now at the end of the text, reads "Show less". "Show less" collapses the section and scrolls its label back into view. The page arrives with the first 1,200 characters of the read text only, and "Show all" fetches the rest: the button reads "Loading…" and is a **Busy button** ([Components](#components)) until it arrives, keeping focus. If that fails, the button returns as "Show all" and an error line shows 8px below it (error icon, `label` size, `danger`); the collapsed text stays. If the reply says signed out, the signed-out message and "Sign in again" show there instead. Once fetched, the text is kept for the visit, so "Show less" and "Show all" again do not fetch.

**Not analyzed.** In place of summary, tags and read text: one paragraph in `body-sm`, `muted`, after a hairline. No label and no icon; the metadata line already carries the icon and the words.

### Other states

| State | What shows |
|---|---|
| Loading | Top bar with "Back". Below: `sunken` bars for the title (70% wide, 22px tall) and metadata (40%, 10px), then two bars (100% and 60%, 14px). No animation. After a tap on a row on home or in search, the title takes the title bar's place (USE-313, [A5's first frame](#a5-screen-by-screen)) |
| Could not load | Top bar with "Back". Heading in `heading`, paragraph in `body-sm` `muted`, outlined "Try again". Same layout as home's |
| Not found | The app's existing "Page not found" screen, word for word, with one reply for every id and the top bar given under [Top bar per page](#top-bar-per-page). Used for an item that was deleted, an id that never existed, an id that is not well formed, and another account's item. Nothing tells these apart: no kind, no title, no different wording, no different top bar |
| Signed out on arrival | The usual move to sign-in |
| Signed out while pressing something | Under the control that was pressed: error icon and the message in `label` size, `danger`, then the text button "Sign in again", as on home. The picture's "Try again" is the one exception: the signed-out message and "Sign in again" take the place of the picture's message, "Try again" goes, and focus moves to "Sign in again" ([Retry states (USE-148)](#retry-states-use-148)) |
| Tab out of date | Home's notice, taking the place of everything below the top bar |

### Copy

| Element | Text |
|---|---|
| Top bar action | Back |
| Browser tab title | Saved item |
| Title, note with none | Note |
| Title, image with none | Image |
| Metadata | Link · Saved 12 Nov 2026 at 14:05 |
| Metadata, not analyzed | Not analyzed |
| Token line | Added with Phone shortcut |
| Pending, status | Reading this page… / Reading this image… / Reading this note… |
| Pending, paragraph | The summary and tags will show here when it's done. That can take a few minutes. |
| Pending, text button | Check now |
| Pending, text button while asking | Checking… |
| Failed, status | Page couldn't be read / Image couldn't be read / Note couldn't be read (USE-207) |
| Failed, paragraph | Sentence 1 by kind and value, sentence 2 by kind and tags, and "Trying again won't help." for a final value: see [A link whose page can't be read (USE-207)](#a-link-whose-page-cant-be-read-use-207) |
| Failed, paragraph, link, no value | The link is saved, but the page couldn't be read. There is no summary, tags or page text. |
| Failed, paragraph, image, no value | The image is saved, but it couldn't be read. There is no summary, tags or text from it. |
| Failed, paragraph, note, no value | The note is saved, but it couldn't be read. There is no summary or tags. |
| Open link | Open link |
| Copy link | Copy link |
| Copy link, done | Copied |
| Copy link, not possible | Couldn't copy |
| Long address | Show full address / Show less |
| Address that cannot be opened | This address can't be opened from here. |
| Image, alt text | Saved image |
| Image, did not load | Couldn't show this image. |
| Image, try again | Try again |
| Image, full size | View full size |
| Full-size view, close button name | Close |
| Section labels | Your note / Summary / Tags / Text from the page / Text in the image |
| Under the summary | Written automatically. It may be wrong. |
| Long text | Show all / Show less / Loading… |
| Long text, rest did not load | Couldn't load the rest. Try again. |
| Not analyzed, link | Not analyzed. There is no summary, tags or page text, and search finds this only by its link and your note. (USE-54; was "Not analyzed, as you chose when saving. …") |
| Not analyzed, image | Not analyzed. There is no summary, tags or text from the image, and search finds this only by your note. (USE-54) |
| Not analyzed, note | Not analyzed. There is no summary or tags. (USE-54) |
| Could not load, heading | Couldn't load this item |
| Could not load, paragraph | Check your connection and try again. |
| Could not load, button | Try again |
| Signed out, message | You've been signed out. Sign in again to continue. |
| Signed out, action | Sign in again |

The failed and not-analyzed paragraphs change once the owner gives the item a title or tags (USE-50): see [Words that change with the owner's title and tags](#words-that-change-with-the-owners-title-and-tags).

### Headings, names and focus

- Headings: the title is the only `h1`. Each section label is an `h2`. The link block and the image block each start with a visually hidden `h2`, "Link" and "Image".
- Tab order follows the page: wordmark, "Back", then in page order "Check now", "View full size", "Show full address", "Open link", "Copy link", then each "Show all", then "Analyze this" (or "Open Settings" while it is paused, USE-61), then "Delete item" (USE-45). USE-50 (designed, not built) puts "Edit title and tags" straight after "Back". USE-57 (built and reviewed) adds the address a link led to, with its own controls after "Copy link"; see [its screen readers and focus](#screen-readers-and-focus).

| Control | Name a screen reader hears |
|---|---|
| Back | Back |
| Title | "Link: ", "Note: " or "Image: " before the title, as on a row |
| Open link | Open link to example.com in a new tab |
| Copy link | Copy link; then the status message "Link copied" |
| Show full address | Show full address, with its expanded state |
| The picture | Saved image |
| View full size | View full size |
| Show all, note | Show all of your note, with its expanded state |
| Show all, read text | Show all of the text from the page, or: of the text in the image |
| Try again, picture | Try again to show the image |
| Tags | A list named "Tags" |

- Status messages, polite, once each: "Link copied"; "Ready" when "Check now" or "Try again" finds the item ready; "Still reading" when "Check now" finds it still pending; the failed status words ("Page couldn't be read", or image, note) when "Check now" finds it failed with "Try again". A failed item with no "Try again" announces nothing: focus reads it (USE-207). Nothing saved, and no value's name, is ever placed in a status message.
- When the control that had focus is removed by the answer, focus moves: to "Check now" when the block becomes pending; to "Try again" when it becomes failed with "Try again"; to the status line and paragraph, one `div` with tabindex -1 and no visible outline, when it becomes failed with no "Try again" (a final value, or marked "don't analyze"; USE-207); to the title (h1, tabindex -1, no visible outline) when the item becomes ready; to the "can't be read" sentence when not_retryable removes the button.
- **Saved data is only ever a text node.** A name that includes saved data, such as the host in "Open link to example.com in a new tab" or the title after "Link: ", is built from the visible text plus visually hidden text inside the control. It is never put in `aria-label`, `title`, `alt` or any other attribute. The picture's alt text is the fixed "Saved image". Names made only of fixed words may use any means.
- The spinner does not turn when reduced motion is asked for.

### Top bar per page

The top bar is the same component everywhere, but what sits on its right is chosen by the page, not by the shared signed-in layout. The Save button belongs to home alone.

| Page | Left | Right |
|---|---|---|
| Home | Wordmark | Save (desktop only), then "Settings" |
| Settings | Wordmark | "Back" |
| Item, in every state: loaded, loading, could not load | Wordmark | "Back" |
| Page not found, signed in | Wordmark | Nothing |
| Share landing, every state (USE-22) | Wordmark | Nothing |
| Tab out of date | Wordmark | Nothing |

The not-found page has no "Back", because it must look the same whether a missing item or a mistyped address led to it, and no Save, because a control that does nothing must not be shown. Its own link "Go to your items" and the wordmark both lead home. A phone never shows the floating Save button anywhere but home.

### Sizes, text size and themes

- Every control is at least 44px tall: text buttons 44px, outlined buttons 48px, "Open link" at least 3.25rem.
- At 200% text everything wraps and buttons grow with their labels. The picture box does not change. The host wraps and is never cut off. Icons keep their size.
- At 320px nothing scrolls sideways, including a 2,048-character address and text with no spaces.
- Dark theme uses the same tokens; the picture sits on `sunken`. Not rendered.
- Nothing is said by colour alone: pending and failed each have an icon and words; "Not analyzed" has an icon and words.

### Desktop

Not rendered. From 768px the page sits in the same 640px centred column as home. "Open link" is as wide as its label, at least 12rem, left aligned. The picture box is at most 70% of the window height. The full-size view covers the whole window. Everything else is the same.

### Do not approximate

- Saved text is a text node. No markup, no links made from text inside a note, summary or page text, no highlighting, no rich preview, no embedded page.
- The address is text. The only link out of the app is the "Open link" button, and it exists only for `http` and `https`.
- The host line comes from parsing the address, shows the whole host, and is never shortened or prettified.
- The picture opens over the page, never in a new tab, and its link is never shown or copied by a control.
- Tags must not look pressable.
- Not found is the existing screen, identical in every case, top bar included.
- No control is shown that does nothing on the page it is on. Save shows on home only.
- No attribute ever carries saved data.
- The tab title never holds the item's title.
- No share control, and no control that marks an item "don't analyze". The one analysis control is "Analyze this" under the not-analyzed paragraph of a ready item (USE-61). No menu that would hold any of them. The one edit control is "Edit title and tags" under the header, for the title and tags only (USE-50, designed, not built). The one delete control is "Delete item" at the end of the page, as in [Delete an item](#delete-an-item-use-45).

### Not designed in this issue

Deleting an item (designed since in [Delete an item](#delete-an-item-use-45)); editing the note, title, summary or tags (the title and tags designed since in [USE-50](#correcting-an-items-title-and-tags-use-50)); marking an item "don't analyze" after saving (analyzing a not-analyzed item is designed in [USE-61](#analyze-this-use-61)); sharing; related items; tags as filters; a button that copies the note or the read text; a preview picture for links; the page updating by itself when an item becomes ready; returning to the item after signing in again.

### Open points for this issue

All six were accepted by the owner on 6 December 2026 as built.

- The fixed tab title keeps saved titles out of browser history, at the cost of every item tab reading "Saved item".
- A host outside ASCII is shown as `xn--…`. That is safe against look-alikes and unfriendly to real names in other scripts.
- "Written automatically. It may be wrong." under every summary.
- The picture is enlarged inside the app. Opening it in a new tab would be simpler and would put the picture's address in the address bar, where it could be opened as a page.
- A pending item is refreshed by "Check now" or by coming back to the tab, not by itself.
- The token line shows for revoked tokens too.

### Built in USE-21

The item page is built to this section. These are the places where the build differs from it or settles something it left open. Each needs the designer's review.

- **Token line.** Built as designed: "Added with " and the label, also when the token has since been revoked. An item whose token has been deleted shows no line, because deleting a token clears the record of what it added.
- **The address line shows the address as the browser reads it**, taken from the same parse as the host line and the button: the host in lower case and in its `xn--` form, and characters such as quotes in their percent-encoded form. An address that cannot be opened (one with a space in it, for example) is shown exactly as saved. "Copy link" copies what the line shows, so the address shown, the one opened and the one copied are always the same.
- **No "Try again" on a failed item.** [Trying again](#trying-again-separate-issue) was not built in USE-21. It is built since USE-33; see "Built in USE-33" there.
- **"Check now" that gets no answer** shows, under the button, the error icon and "Couldn't check. Check your connection and try again." in `danger`. This line was written by the team. "Still reading" and "Ready" are announced to screen readers and not shown.
- **The picture box is 4:3 until the picture arrives**, then takes the picture's shape, because the picture's size is not stored. A picture that cannot be shown keeps the 4:3 box with the placeholder icon, "Couldn't show this image." and a text button "Try again". When the answer says the person is signed out, the signed-out message and "Sign in again" show instead, with no "Try again" (USE-148).
- **The page asks once without a press why a picture did not load** (USE-130: a picture's failure carries no reason), so the account's limits, a session that ended and a missing picture each show their designed state; a picture that loads now is drawn from that same answer's bytes (a `blob:` address), so it is not downloaded, or counted, twice. After that only "Try again" asks.
- **Returning to a search.** Results are home rows and open their item. Going back shows the same query in the box, the same results, the scroll position and focus on the row that was opened, and a result whose item became ready while it was open shows that. Nothing new holds the query: home is the page Next.js keeps while an item is open, and the search is state inside it. It is never in the address or in storage, and nothing is sent on return. A search still in flight when a row is pressed is given up; on return the box holds the text and the rows that were on screen, and Enter searches again. A refusal that answers it meanwhile still shows, as the error block for that text (USE-116). Since USE-249 the same holds once the router has let home go: the search is held in the page's memory with home's rows, and Back shows it at once, at its place, with nothing sent ([Home made again with a search (USE-249)](#home-made-again-with-a-search-use-249)).
- **Wordmark on an item page.** It opens home as a new history step, with the search cleared and at the top of the list, as the wordmark on home does. "Back" and the browser's back button keep the search. Home is the page Next.js keeps while an item is open, so the press is noted in memory and home clears its search when it shows. Going back past the item afterwards shows "Recent", not the old search, because the search was cleared. The search box is not on the item page and "/" does nothing there.
- **Home on return.** The rows, the loaded pages, the scroll position and focus come back as designed, and a row whose item became ready while it was open shows that. Thumbnails on home are not asked for again on return; since USE-130 they come from the browser's cache.
- **Not found.** The screen is the one in [Built in USE-18](#built-in-use-18), with the wordmark alone in the top bar. The tab title stays "Saved item · Tuckaway".
- "Checking…" shows for at least 600ms, so a press is always seen to do something.
- Out of date: the notice replaces the page. The top bar shows the wordmark alone, and the floating Save button is not shown.

## Search (USE-20)

One search box at the top of home. While it holds a query, the results take the place of the "Recent" list on the same screen. There is no separate search page, no filters, no history and no suggestions.

### Decisions

- **Where the box lives.** On home, 12px below the top bar, inside the same 16px margins as the list, on phone and desktop alike. It is not in the top bar on desktop: the top bar already holds Save and "Settings", and a box that changes place between widths has to be found twice. It is not sticky; it scrolls away with the page.
- **Searching happens while typing.** A search starts 400 ms after the last keystroke once the box holds at least two characters. A newer search gives the earlier one up. Its request isn't cut off, so a refusal in its reply for search's limits still holds (USE-116), but only an answer to the text now in the box is shown. Enter, or the search key on a phone keyboard, searches at once with one character or more. A query equal to the one already answered is not sent again.
- **Results replace the list in place.** The section label and the rows change; nothing else on the screen moves. Clearing the box brings the "Recent" list back exactly as it was, with every page already loaded, without fetching it again.
- **Why a row matched is said in words, on its own quiet line, only when the row does not already show it.** No highlighted words, no excerpt, no icon, no colour.
- **The query is never stored and never in the address.** It lives in the page's memory, for one account, and comes back with home on a step back or forward through history, whether the router kept home or let it go (see [When rows become links](#when-rows-become-links-use-21) and [Home made again with a search (USE-249)](#home-made-again-with-a-search-use-249)). A reload, a sign-out, an account change, "This tab is out of date" or the wordmark drops it, and so does clearing the box. Once the router has let home go, a link to home, such as Settings' "Back", shows the box empty.

### Layout

Top to bottom on home, when the library has items: top bar; search box 12px below; section label 16px below the box; rows; then "Show more" (recent list) or the best-50 line (results); the Save button as on home.

Search adds nothing to the top bar and does not move the Save button. On a phone the Save button floats over results as it does over the list, and the same 6rem bottom padding and focus rule apply (USE-184).

### Search box

Replaces the earlier **Search box** entry in Components.

| Part | Spec |
|---|---|
| Field | A text field: at least 3.25rem tall (52px), `surface` fill, 1px `border-strong` border, 6px radius, `body` text (16px), colour `foreground` |
| Magnifier | 20px icon, colour `muted`, 16px from the left edge, 12px before the text. Decorative, hidden from screen readers. It never changes into a spinner |
| Placeholder | "Search everything you've saved" in `body-sm` (15px) and `muted`, a size below the typed text (USE-185). From 320px wide at the default text size it shows whole, with 6px to spare. When it doesn't fit, as at 200% text on a narrow phone, it ends in an ellipsis ("Search ever…") and never wraps: the field has `text-overflow: ellipsis`. While the box has focus, the browser draws no ellipsis, so a placeholder that doesn't fit whole isn't shown until the box loses focus. A container query on the box hides it at any text size when the box is narrower than 13.5rem plus 68px: the placeholder's width in `body-sm`, the box's 66px of padding and border, and 2px to spare. A typed query wider than the box also ends in "…" while the box isn't focused. The magnifier and the text keep their places |
| Clear button | Shown whenever the box holds any character. A 20px cross icon in `muted` inside a 44 by 44px button, 4px from the right edge, vertically centred. Accessible name "Clear search". The field's text stops 48px from the right edge while it shows |
| Focus | The field's border becomes 2px `accent`. The clear button shows the usual 2px `accent` outline with 2px offset |
| Name | A visually hidden label "Search everything you've saved". The placeholder is not the label |
| Landmark | The box and its clear button sit in a `search` landmark |
| Attributes | `maxlength` 200, `enterkeyhint="search"`, `autocomplete="off"`, `autocapitalize="none"`. Spell checking stays on, because search does not correct spelling. If `type="search"` is used, the browser's own clear button and decoration are hidden |

The box is never disabled and never shows an error border. It is not focused when home opens, so a phone keyboard does not cover the list.

When the box shows:

| Home state | Search box |
|---|---|
| Loading, first visit | A skeleton block in its place: 52px tall, full width, 6px radius, `sunken`, not focusable |
| Empty library | No search box, as before |
| Loaded | Shown |
| Could not load | Shown, above "Saved in this visit" and the error block. Searching still works if the search request does |
| First item saved into an empty library | The box appears with the list |

### States

| State | Section label | Below it |
|---|---|---|
| Box empty, or only spaces, or one character not yet submitted | Recent | The home list, unchanged. Stitch: Search - Box empty |
| Searching | See "Searching" below | What was on screen stays |
| Results, 1 to 50 and no more | "1 match" or "12 matches" | The rows, best match first. No "Show more". Stitch: Search - Results |
| Results, more than 50 matched | Best 50 matches | 50 rows, then the best-50 line 16px below the last row. Stitch: Search - Best 50 |
| No matches | none | The no-matches block. Stitch: Search - No matches |
| Error | none | The error block. Stitch: Search - Error |
| Signed out | none | The signed-out block |
| Tab out of date | none | The out-of-date notice from home. The query and any results are dropped |

The section label is the same element and style as "Recent": an `h2` in `caps`, uppercase, 0.06em letter spacing, weight 500, colour `muted`, hairline below.

**Searching.** Not rendered. Nothing changes for the first 300 ms of a request, so a fast answer never flickers. After that the section label reads "Searching…", and whatever was on screen (the recent list, the previous results, the no-matches block or the error block) stays below it at full strength, not dimmed. If no label was on screen, "Searching…" appears in the label's place, 16px below the box. There is no spinner and no skeleton. The region holding the rows is marked busy for assistive technology. An answer to a query that is no longer in the box is thrown away.

**Results.** Each row is the home item row, with its status, "Not analyzed", time and thumbnail exactly as on home. Pending and failed items appear with their home status. Order is the server's; do not re-sort. No score, rank number or kind grouping.

**No matches.** 32px below the box, left aligned: heading in `heading` (Newsreader 22px, an `h2`); 12px below, a paragraph in `body-sm`, `muted`; 12px below, a second paragraph in the same style; 8px below, a text button "Clear search" (`accent`, standalone, not underlined, at least 44px tall). No illustration and no icon. The query is not repeated in the text; it is in the box directly above.

**Error.** Same position and type as no matches: heading; 12px below, a paragraph in `body-sm`, `muted`; 20px below, an outlined button "Try again", 44px tall, as wide as its label; 4px below, the text button "Clear search". The heading is `foreground`, not `danger`: the block replaces the content and is not a field error. Previous results are removed, because they do not answer what is in the box. "Try again" sends the same query. It shows no busy label and isn't a **Busy button**: its press puts focus in the box first ([Keyboard and focus](#keyboard-and-focus)), and it is then `disabled` while the query is in flight, so focus can't land on a button that is about to go. Typing a different query also searches again. Every failure other than signed out shows this block, including no connection and a reply the app cannot read.

**Signed out.** Not rendered. Follows the home signed-out pattern. 32px below the box: error icon and the message in `label` size, colour `danger`; directly below with no gap, the text button "Sign in again" (`accent`, `label` size, weight 500, at least 44px tall, left aligned, not underlined, a link to `/sign-in`). Previous results are removed. The query stays in the box; it is not carried through sign-in.

**Meaning search off, capped or failing.** There is no state for this. The screen is identical: no banner, no badge, no disabled look, no different wording, and no count of how results were found.

### Why a row matched

A third line in the row, under the metadata line with a 2px gap: `meta` size (13px), colour `muted`, plain text, no icon. It wraps. It is part of the row's text, so a screen reader reads it after the metadata.

Rules, applied in this order:

1. If the match includes the title, show no line. The title is on screen.
2. Otherwise collect the reasons in this order: note, description, text, link.
3. Drop a reason when the row's title is that same text: a note shown by its own opening words drops "note"; a link shown by its address drops "link".
4. If one or two reasons remain, show "Found in" and their wording, two joined by "and". If more than two remain, show the first two.
5. If no field matched and the meaning flag is set, show "Similar in meaning".
6. Otherwise show no line. The meaning flag is ignored whenever a field matched.

| Reason from the server | Wording |
|---|---|
| note | your note |
| description | the description |
| description, on a row that is pending, failed or marked "Not analyzed" (USE-50, designed, not built) | your tags |
| text, on a link | the page text |
| text, on an image | the text in the image |
| text, on anything else | the saved text |
| link | the link. Since USE-57 this covers a match in the saved address or in the address it led to; the wording stays. See [Search reason](#search-reason) |

Examples: "Found in your note", "Found in the page text", "Found in your note and the description", "Found in the text in the image and the link", "Similar in meaning". With USE-50: "Found in your tags", "Found in your note and your tags".

### Copy

| Element | Text |
|---|---|
| Placeholder and field label | Search everything you've saved |
| Clear button, accessible name | Clear search |
| Section label, searching | Searching… |
| Section label, one result | 1 match |
| Section label, 2 to 50 results | 12 matches |
| Section label, more than 50 matched | Best 50 matches |
| Best-50 line, `body-sm`, `muted` | These are the 50 best matches. More items matched, so add a word to narrow it down. |
| No matches, heading | No matches |
| No matches, first paragraph | Try fewer words or a different spelling. Search doesn't fix typing mistakes. |
| No matches, second paragraph | Pictures saved without a note can only be found once they've been described. A picture marked "Not analyzed" is never described, so add a note when you save one. |
| No matches and error, text button | Clear search |
| Error, heading | Search didn't work |
| Error, paragraph | Check your connection and try again. |
| Error, button | Try again |
| Signed out, message | You've been signed out. Sign in again to search. |
| Signed out, action | Sign in again |
| Reason line | Found in …, or: Similar in meaning (see the table above) |

The words are "match" and "matches" throughout, never "results" or "hits".

### Keyboard and focus

- **Typing** searches after the 400 ms pause. Focus stays in the box; results never take focus.
- **Enter** searches at once. On a device whose main pointer is coarse (a touch screen) the box is then blurred so the on-screen keyboard closes and the results show. Otherwise focus stays in the box. Enter never submits a form or changes the address.
- **Escape** in the box clears it when it holds text and keeps focus there. With the box empty, Escape does nothing.
- **Clear button** and **"Clear search"** empty the box, bring back the list, scroll to the top and put focus in the box.
- **The wordmark** on home, while a query is showing, does the same as "Clear search". On an item page it opens home with the search cleared, at the top; "Back" keeps the search.
- **"Try again"** sends the same query and puts focus in the box, so focus is never left on a button that is about to go.
- **"/"** on desktop puts focus in the box when focus is not in a field and no dialog is open. It is not advertised on screen.
- Tab order: wordmark, Save (desktop), top bar action, search box, clear button, then the content below, then Save (phone). Each row is two stops: its link, then its Delete (USE-214).
- Saving while a query is showing does not change the results and does not clear the box. The new item is at the top of "Recent" when the search is cleared.

### Screen readers

A visually hidden polite status region, separate from the visible label, is written to once each time a search settles. It never contains the query. Nothing is announced while typing or while a request is in flight. A delete from the results (USE-214), from a row or on the item page, empties it, which is not read out, so it never holds a count the count line no longer shows; with more than 50 matched it keeps its words, which stay true.

| When | Announcement |
|---|---|
| Results, one | 1 match |
| Results, 2 to 50 | 12 matches |
| More than 50 matched | Best 50 matches shown. More items matched. |
| No matches | No matches |
| Error | Search didn't work |
| Signed out | You've been signed out |
| Search cleared | Search cleared. Showing recent items. |

The same text twice in a row is still announced. The error and signed-out blocks do not also use an alert role, so nothing is read twice.

### Sizes, text size and themes

- Every target is at least 44px: the clear button is 44 by 44px inside the box, text buttons are 44px tall.
- At 200% text: the box grows taller with its text (height in rem). The magnifier and cross icons stay 20px, the clear button stays 44 by 44px, and the space kept for them stays 48px on each side, all in px, so the room for typing does not shrink. The placeholder may be cut off sideways, as on other fields; the reason line, the section label and the best-50 line wrap; thumbnails keep 56px.
- At 320px wide nothing scrolls sideways. "Found in the text in the image and the link" wraps to two or three lines beside a thumbnail.
- Dark theme uses the same tokens: the box is `surface` on `background` with a `border-strong` border; `muted` text on both is above 4.5 to 1. Not rendered.
- Nothing in search is conveyed by colour alone: the reason is words, the error is a heading and words, signed out is an icon and words.
- Nothing animates, except a swiped row settling open or closed (USE-214).

### Desktop

Not rendered. From 768px the box, label and rows sit in the same 640px centred column as home, the box at the column's full width. Save is in the top bar as on home. The only addition is the "/" key. The no-matches and error blocks stay left aligned in the column.

### When rows become links (USE-21)

- A result row opens its item like any home row. The whole row is the hit area, including the thumbnail and the reason line. The link's name is the kind and the title. The reason line is row text read after the metadata and is not part of the name, the same as the status on home.
- Leaving for an item and coming back must return to the same results at the same scroll position, so the query and its results are then kept in memory across that one step. Still never in the address and never in storage. Since USE-249 they are kept for the life of the page, so this holds after any number of pages in between ([Home made again with a search (USE-249)](#home-made-again-with-a-search-use-249)).
- Rows left on screen during "Searching…" stay usable; each is a real item.

### Do not approximate

- No highlighting, bold or excerpt of matched words, and no markup built from the query, a title, a note or an address. All of them are text nodes.
- The query never appears in the address, in storage, in a log, in an announcement or in a title. `autocomplete="off"` stays.
- No sign of how a result was found beyond the reason line, and no sign at all when meaning search is not running.
- No "Show more", paging or automatic loading in results.
- The 300 ms wait before "Searching…" shows, and the 400 ms pause before a search starts, are both kept.
- The content on screen is never dimmed or replaced by skeletons while searching.
- The reason line is words in `muted`; it is never a chip, a badge or an icon.

### Decided

- Searching while typing when a model is set, although each pause sends the text typed so far to the embedding provider: accepted by the owner on 6 December 2026, as built. Searching only on Enter was the alternative. Settings says that searches are sent (see [The line about searching](#the-line-about-searching-use-55)).

### Open points for this issue

- Whether "Similar in meaning" should be shown at all.
- The browser's back button does not go from results to the list, because the query is not in the address. Back from an item does return to the results. A history step without the query could be added later.

### Built in USE-20

Built as specified above. Notes from the build, for the designer's review:

- The add control now comes after the list in the document, so the phone Save button is last in the tab order, as the order above gives it. On desktop Save is in the top bar as before.
- With one character in the box and no Enter, the list stays as "Recent" and nothing is announced.
- The box's side padding and its focus-border pixel are counted in px, because the icons beside the text do not grow with text size. At 320px wide with 200% text about nine characters fit. Nothing scrolls sideways.
- Once "Searching…" is showing, it stays until a reply for the newest query settles (results, no matches or the error). It does not go back to the old count while typing goes on. Rows stay as they are and nothing extra is announced.
- That "Try again" puts focus in the box is tested on the function the button calls. The wiring of that function to the real button is checked by hand only; automated page tests are USE-35.
- With the fake embedding model, a word can come back as "Similar in meaning" for an unrelated item by chance. That is the stand-in model, not the screen.
- Looked at in Chrome against a production build, dark theme: box empty, results with each reason line, best 50, no matches, error and "Try again", clearing by the button, Escape, the wordmark and "/", desktop width, 390px and 320px wide in a frame, 200% text. Not seen in a browser, covered by render tests only: "Searching…", signed out, the out-of-date notice over a search, the light theme, a real phone keyboard, a screen reader.

## Android share and install (USE-22)

On Android, Tuckaway is installed from Chrome and then appears in the system share sheet. Saving is two taps: Share, then Tuckaway. The app opens on a small landing page that saves at once and says so. Nothing on that page has to be pressed for the save to happen.

Stitch: Share - Saved, link; Share - Not saved, offline; Share - Signed out; Settings - Privacy and install. All phone width, light theme. The other states are in the tables below.

These screens do not depend on how the share reaches the app; that is the architect's plan (in USE-22: a service worker keeps the share on the phone and the page at `/share` saves it). They depend only on what the page must know: what was shared, whether it may save without asking, whether the server confirmed the save, and, if not, which of the failures below happened.

### What gets saved

| Shared | Saved as |
|---|---|
| A link: the share's URL field holds one `http://` or `https://` address | A link, that address |
| Text holding exactly one `http://` or `https://` address and maybe other words (many apps share "Page title https://…") | A link, that address. The other words are not saved |
| Any other text, including an address without `http://` or `https://` | A note, the whole text, as the add sheet does |
| One image, JPEG, PNG or WebP | An image, made smaller on the phone and with its location removed before upload, as the add sheet does |
| Anything else | Nothing. See "Wrong type" |

- **The other words beside a shared link are dropped** (designer's recommendation). They are usually the page title, which the item gets anyway when it is read, or a line the other app adds ("Shared from …"). Putting them in the note would show words the owner never wrote under "Your note". The architect's plan keeps them as the note. Dropping them was decided by the owner on 6 December 2026.
- The "don't analyze" value is the owner's setting (USE-25). There is no switch on this page: a switch would add a step, and the item is saved before anyone could reach it.

### Layout

One page, phone first. It is a page of the signed-in app, so it uses the app's top bar, fonts and tokens.

| Element | Measurement and style |
|---|---|
| Top bar | As in Components. Wordmark only (a link home); nothing on the right |
| Status line | 48px below the top bar. 20px icon, 8px gap, words in `label` weight 500. Colour per state below. Icon and words both carry the state |
| Heading | 8px below. `heading` (Newsreader 22px, 500), `foreground`. The page's `h1` |
| Paragraph | 12px below, only in states that have one. `body-sm`, `muted` |
| Item block (saved) | 24px below. Hairline, one item row, hairline. The row is home's item row, with no side padding |
| "What was shared" block (the states that list it) | 24px below. Hairline, section label "What was shared" in `caps` `muted`, 8px, the content, hairline. A link or text: the plain text, `body-sm` `foreground`, wrapping anywhere, at most 6 lines then an ellipsis. An image: a 56px preview (the phone's own copy, never fetched) with "1 image" beside it, 12px gap |
| Privacy line (saved) | 16px below the item block. 16px icon, 8px gap, `meta` `muted` |
| Primary button | 24px below. Full width, only in states that offer one |
| Outlined button | 12px below the primary, or 32px below the privacy line. Full width, 48px |
| Side margins | 24px on a phone, as the empty state and sign-in; none from 768px, inside the 640px column |

There is no Save button, no search box and no list. The page never moves on its own: it does not go to home after a delay and does not try to close itself. The system Back gesture returns to the app the person shared from, which is the "no further tap" in the issue.

### States

| State | Status line (icon, words, colour) | Heading | Paragraph | Block | Buttons |
|---|---|---|---|---|---|
| Saving | spinner, "Saving…", `foreground` | Saving to Tuckaway | Image only: "Made smaller and location removed before upload." | What was shared | None |
| Saved | check-circle, "Saved", `foreground`. Stitch: Share - Saved, link | Saved to Tuckaway | None | The item row, with its status: pending ("Reading this page…") or ready with "Not analyzed" | Outlined "Go to your items" |
| Not saved, offline | error, "Not saved", `danger`. Stitch: Share - Not saved, offline | This wasn't saved | Your phone is offline. Connect to the internet, then tap Try again. | What was shared | Primary "Try again", outlined "Go to your items" |
| Not saved, no answer | error, "Not saved", `danger` | This wasn't saved | Tuckaway couldn't be reached. Check your connection and try again. | What was shared | Primary "Try again", outlined "Go to your items" |
| Not saved, server error (5xx) | error, "Not saved", `danger` | This wasn't saved | Something went wrong on our side. Try again. | What was shared | Primary "Try again", outlined "Go to your items" |
| Not saved, refused for now (409, or a 429 without a code that [Limits](#limits-use-100-use-101-use-102-use-116-use-189) covers) | error, "Not saved", `danger` | This wasn't saved | Tuckaway couldn't save it just now. Try again. | What was shared | Primary "Try again", outlined "Go to your items" |
| Not saved, refused (other 4xx) | error, "Not saved", `danger` | This can't be saved | Tuckaway refused it, and trying again won't help. | What was shared | Outlined "Go to your items" only |
| Too large, image | error, "Not saved", `danger` | This image is too large | Nothing was saved. Images can be up to 4 MB after they are made smaller, and this one can't be made small enough on this phone. | What was shared | Outlined "Go to your items" only |
| Too long, text | error, "Not saved", `danger` | This is too long to save | Nothing was saved. A note can be up to 10,000 characters and a link up to 2,048. | What was shared (first 6 lines) | Outlined "Go to your items" only |
| Wrong type | error, "Not saved", `danger` | This can't be saved | Tuckaway saves links, text and images in JPEG, PNG or WebP. What was shared is none of these, so nothing was saved. | None | Outlined "Go to your items" only |
| Several images | error, "Not saved", `danger` | One image at a time | Nothing was saved. Share each image on its own. | "3 images" with the first preview | Outlined "Go to your items" only |
| Nothing came through | error, "Not saved", `danger` | Nothing to save | The other app didn't send anything Tuckaway can save. Try sharing it again. | None | Outlined "Go to your items" only |
| Check before saving | share icon, "Not saved yet", `foreground` | Save this to Tuckaway? | Nothing is saved until you choose Save. If you didn't share this, choose Discard. | What was shared, then the "before" privacy line | Primary "Save", outlined "Discard" |
| Discarded | None | Discarded | Nothing was saved. | None | Outlined "Go to your items" |
| Signed out during the save | padlock, "Not saved", `foreground`. Stitch: Share - Signed out shows the layout; the words are these | This wasn't saved | You've been signed out. Sign in again, then check it before saving. | What was shared | Primary "Sign in again" |
| Signed in to another account meanwhile | error, "Not saved", `danger` | This wasn't saved | You're signed in to a different account now. Reload, then check it before saving. | None | Primary "Reload" |
| The share has expired or was handled already | error, "Not saved", `danger` | Nothing to save | This share has expired or was already handled. If you still want it, share it again from the other app. | None | Outlined "Go to your items" |
| Tuckaway wasn't ready (the share never reached the page) | error, "Not saved", `danger` | This wasn't saved | Tuckaway wasn't ready to receive it. Open Tuckaway once from your home screen, then share it again. | None | Outlined "Go to your items" |

- **"Saved" only after the server confirmed** the item, and for an image only after the upload and the item both succeeded. Never before, never guessed. If the page is left before the answer, nothing on screen has said "Saved".
- **Which "Not saved" shows** follows the add sheet's rules (Home, "Which error shows"), with offline told apart by the browser's own offline signal before the request is sent.
- **"Try again"** repeats the same save with the same id, so it can never make two items. It shows only while the shared content is still held on the phone. If it is gone, the state shows without it and the paragraph ends "Share it again from the other app." instead of its last sentence.
- **When the page saves without asking, and when it asks.** In the installed app on an Android phone, straight after a share from the share sheet, it saves at once: Saving, then Saved. Anywhere else it shows "Check before saving": in a browser tab, in an installed window on a computer, after a sign-in, after "Try again" on the worker's offline page, after a reload, and when another website opened the page. The rule is the architect's (USE-212, decision 187, threats 98 and 194). It replaces the rule of 6 December 2026 (USE-22). Asking before every share would make capture three taps.
- **Check before saving.** "What was shared" shows a link as its host in `label` weight 500, `foreground`, with the full address below it in `meta` `muted`, wrapping anywhere, at most 6 lines; a note as its text; a picture as a preview on `sunken`, full width, at most 240px tall, never cropped. Below the block, 16px, the "before" privacy line (see below). "Save" goes to Saving. "Discard" deletes the held share and shows Discarded. Leaving the page without choosing saves nothing. Every word on this screen is true whether or not the person shared anything: another website can open it with its own content, and the page can't tell that from a real share (threat 271, USE-213). Nothing on it, in the label above what was shared, or in the share line on the sign-in pages says the person shared something.
- **Signed out on arrival.** The page is never drawn: the app sends the person to sign-in, which shows one more line (below). After signing in they come back to this page, which then asks first, by the rule above. Nothing is saved to any account before that. What was shared is never put into an address; only the share's id travels through sign-in.
- **The worker's offline page.** When the phone is offline the page above cannot load at all, so the service worker answers with a page of its own. It is the "Not saved, offline" state, drawn without the app: same layout, the wordmark as plain text, no icons (the status line is the words "Not saved" alone, in `danger`, which is still words and not colour alone), no web fonts (Georgia for the heading, the system sans for the rest), the colour tokens in its one style block for both themes. Its one action is "Try again", a link styled as the primary button, which loads the same share again. No "Go to your items", because home cannot load offline either.
- **Too large.** A file the phone cannot decode because of its size, or one still over 4 MB after shrinking (10 MB before USE-101; the number follows `MAX_FILE_BYTES`, the owner's decision 116 of 9 December 2026). Shared screenshots are far below either limit.
- **Wrong type** includes GIF, HEIC, video, PDF and any other file. The manifest should offer Tuckaway only for links, text and the three image types, so this state is rare; it remains for apps that label files wrongly.

### The saved item and the privacy line

The row is exactly home's item row (Components). A just-shared link has no title yet, so the row's title is the address without `https://`, in `muted`, as for any pending row. It links to the item page.

| Owner's setting (USE-25) | Row status | Privacy line icon and words |
|---|---|---|
| Off, link | Reading this page… | info icon: "It will be sent to an AI provider to describe it for search. To stop this for new items, use Settings." |
| Off, image | Reading this image… | info icon: same sentence |
| Off, note | Reading this note… | info icon: same sentence |
| On, any kind | Ready, then crossed-eye icon and "Not analyzed" | crossed-eye icon: "Not analyzed, as set in Settings. It was not sent to an AI provider." |

Before saving, in "Check before saving", the line is in the future: setting off, info icon, "If you save it, it will be sent to an AI provider to describe it for search."; setting on, crossed-eye icon, "It won't be analyzed, as set in Settings."

"Settings" in these lines is an underlined text link to `/settings` (it sits inside a line of text). Both lines are true to README "Where saved content goes": what is sent is the item, and an item marked "don't analyze" is sent to no provider. Neither line says anything about search queries.

### Copy

| Element | Text |
|---|---|
| Browser tab title | Save · Tuckaway (never anything shared) |
| Status words | Saving… / Saved / Not saved |
| Headings | Saving to Tuckaway / Saved to Tuckaway / This wasn't saved / This can't be saved / This image is too large / This is too long to save / One image at a time / Nothing to save |
| Block label | What was shared |
| Image line | 1 image / 3 images |
| Buttons | Try again / Go to your items / Save / Discard / Sign in again / Reload |
| Sign-in page, when it was reached from a share | One more line, 8px below the heading "Sign in", `body-sm` `muted`: "Sign in to see what was shared. Nothing is saved until you choose Save." |
| Button while trying | The page returns to "Saving"; the button is gone while it saves |

All paragraphs are in the States table, word for word.

### Focus and announcements

- On arrival, focus goes to the `h1` (tabindex -1, no visible outline), so a screen reader starts at the heading.
- The status line is a polite status region. It announces "Saving…" and then "Saved." once each. It never contains anything that was shared.
- Every "Not saved" state is announced once through an alert: the heading and the paragraph. Focus stays on the `h1`, whose text has changed. "Try again", when shown, is the next stop.
- "Try again" returns the page to "Saving"; focus goes to the `h1`.
- Tab order: wordmark, the item row (saved), the "Settings" link in the privacy line, then the buttons in page order. In "Check before saving", "Save" comes before "Discard".
- "Discard" moves focus to the `h1` "Discarded", and "Nothing was saved." is announced politely.
- The shared text and the item title reach a screen reader as text nodes only, never through an attribute, as everywhere else.
- Reduced motion: the spinner is the still clock icon.

### Phone, desktop, 320px and 200% text

- **Phone.** As above. Buttons sit in the page flow, not pinned to the bottom, so the keyboard and the system bars never cover them.
- **Desktop.** The page is reached mostly by a share on Android, but it must still work in a desktop browser: from 768px it sits in home's 640px centred column, its content flush with the column edges and the wordmark, as on the item and not-found pages. Buttons stay full width of the column.
- **320px wide.** Nothing scrolls sideways. A 2,048-character address with no spaces wraps anywhere in "What was shared" and stops at 6 lines.
- **200% text.** Status line, heading and paragraph wrap; the status icon stays 20px and aligns with the first line. Buttons grow taller with their labels. The row's thumbnail and preview stay 56px. The privacy line wraps under its icon's indent.
- **Dark theme.** Tokens only; nothing special.

### Install guidance

Chrome on Android offers installation itself. The app adds a way to find it, in two places, and nothing that interrupts.

**Placement (designer's decision).** Variants considered:

| Variant | Where | Verdict |
|---|---|---|
| A | A dismissible line above the search box on home, until installed or dismissed | Not taken. Pushes the search box down on the screen people use most, every visit until dismissed |
| B | Settings only | Not taken alone. New owners would rarely find it, and two-tap capture is the point of the app |
| C | Settings section always, plus one line in home's empty state | **Taken.** The empty state is where a new owner looks for how to start; settings is where anyone looks later. Home with items stays a search box and a list |

**Settings section "Save from other apps".** Stitch: Settings - Privacy and install. Section label in `caps` with a hairline, as the others. Its content depends on where the page is open:

| Where | Paragraph (`body-sm`, `muted`) | Control |
|---|---|---|
| Android, Chrome offers installation now | Install Tuckaway on this phone to save links and screenshots from any app's Share menu, in two taps. | Outlined button, 48px, full width on a phone, 20px install icon: "Install Tuckaway". It opens Chrome's own install prompt |
| Android, the prompt is not available (already dismissed, another browser) | To save from any app's Share menu, install Tuckaway: in Chrome, open the menu (the three dots) and choose "Install app" or "Add to Home screen". | None |
| Installed and open from the home screen | Tuckaway is installed on this phone. To save something, tap Share in any app, then Tuckaway. | None |
| Just installed in this visit | Installed. Open Tuckaway from your home screen, then share to it from any app. | None, focus moves to this paragraph and it is announced politely |
| iPhone or iPad | On iPhone and iPad, save from other apps with a Shortcut and a capture token. See Capture tokens below. | None |
| Desktop | Saving from other apps' Share menu works on Android. Open Tuckaway in Chrome on your phone to install it there. | None |

- If the person dismisses Chrome's prompt, the button stays while Chrome still offers it, and is replaced by the second row's text when Chrome stops offering it.
- Whether Chrome also shows its own small install bar is the developer's call; the design works either way.
- Since USE-107, the section ends with the link "All the ways to save" to `/guide`.

**Home empty state line.** Since USE-107 the install guidance on home is row 1 of the guide.

### Manifest, app name and icon

| Field | Value |
|---|---|
| `name` | Tuckaway |
| `short_name` | Tuckaway (8 letters, fits under a launcher icon and in the share sheet) |
| `description` | Save it now, find it later. |
| `id`, `start_url`, `scope` | `/` |
| `display` | `standalone` |
| `background_color` | `#FAF7F2` (`background`, light). Android draws the launch screen from it and the icon |
| `theme_color` | `#FAF7F2`. In the page, `<meta name="theme-color">` is `#FAF7F2` for light and `#1A1714` for dark, by `prefers-color-scheme` |
| `orientation` | Not set |
| `icons` | 192 and 512 px PNG, `purpose: "any"`; 512 px PNG, `purpose: "maskable"`; optionally a one-colour 512 px PNG, `purpose: "monochrome"`, for Android's themed icons. Plus a 180 px `apple-touch-icon` and a favicon from the same artwork |
| `share_target` | The architect's plan. For the design: it offers links, text and images in JPEG, PNG and WebP, and lands on the page above |

All icon files ship with the app. Nothing is loaded from another site.

**The icon is candidate 1, decided by the owner on 6 December 2026.** Two candidates were offered, both flat, in the Quiet Paper colours, original to Tuckaway:

| | Candidate | Drawing |
|---|---|---|
| 1 (designer's recommendation) | Tucked page | A full-bleed `#2F5D50` square. In the middle a plain page shape in `#FAF7F2`, its lower-right corner folded under along a diagonal so a small triangle of the page is hidden. Says "tucked away" without a word, and stays readable at 48px |
| 2 | Serif t | A full-bleed `#2F5D50` square with a lowercase "t" in Newsreader 500, `#FAF7F2`, drawn as an outline shape (Newsreader is under the SIL Open Font License). Ties to the wordmark; plainer |

For either: the motif sits inside the centre 80% circle of the maskable icon (radius 40% of the side), so no launcher mask cuts it. The "any" icon is the same artwork on the full square. The monochrome icon is the motif alone. Candidate 1 was the artwork until USE-73 replaced it with the logo, see [Logo (USE-73)](#logo-use-73).

### Do not approximate

- "Saved" never shows before the server confirmed the save, and the page never shows it for something lost.
- No typing and no switch before saving, and in the installed app straight after a share, no confirmation step either.
- No auto-redirect and no auto-close after saving.
- The "Not saved" paragraph says what happened and what to do, word for word.
- What was shared is plain text, never rendered, never in an address, a tab title, an attribute or a status message.
- The privacy line under a saved item, in both versions.
- Status as icon plus words, never colour alone.

### Open points

- The icon: candidate 1, decided by the owner on 6 December 2026; replaced by the logo in USE-73.
- The words beside a shared link: dropped, decided by the owner on 6 December 2026.
- Whether every share must be confirmed (threat 94 in the architect's plan): not needed, decided by the owner on 6 December 2026. The design supports both.
- "Check before saving", "Discarded", the expired, not-ready and account-changed states, the sign-in line and the worker's offline page are specified in words only, not rendered.

### Built in USE-22

- Built: every state in the table, the sign-in line, the worker's offline page, the "Save from other apps" settings section, the home empty-state line, the manifest and the theme colours. Looked at in desktop Chrome, dark theme, on a production build.
- **Words beside a link are dropped**, as recommended here; decided by the owner on 6 December 2026. Text with two or more `http(s)` addresses is saved whole as a note, per the "exactly one" rule above.
- **The icon is candidate 1**, decided by the owner on 6 December 2026 and no longer a placeholder, drawn by `scripts/make-icons.mjs`. USE-73 replaced it with the logo and removed the script. The monochrome icon, the 180 px `apple-touch-icon` and the favicon followed in USE-43.
- **The privacy line under a saved item** follows the server's reply: "Not analyzed, as set in Settings" when the reply says the item is not analyzed, otherwise the info line with both sentences. Until USE-25 it read only the first sentence, because "To stop this for new items, use Settings." would have pointed at a switch that did not exist; USE-25 put it back.
- **A picture that cannot be used** (QA round 1): one that is not really a JPEG, PNG or WebP gets "Wrong type"; one too large to decode, such as 30,000 by 30,000 pixels, or that the phone otherwise cannot redraw, gets "Too large".
- **"Several images"** shows "2 images" (the count) with no preview: the worker keeps no file of a refused share.
- **The worker's offline page** has no "What was shared" block.
- **The rest of the icon set (USE-43).** From the same artwork, by `scripts/make-icons.mjs`, until USE-73: the monochrome icon (512 px, the page alone in `#FAF7F2` on transparent, `purpose: "monochrome"`), the 180 px Apple touch icon (the full square, `src/app/apple-icon.png`) and the favicon (the full square at 16, 32 and 48 px, `src/app/favicon.ico`), which replaces the old one in the browser tab.
- **"Discarded"** has no status line; its heading sits 56px below the top bar.

## Don't analyze by default (USE-25)

One setting, "Don't analyze new items", decides how every new item starts: from the add sheet, the Android share and a capture token alike. It changes nothing already saved.

Stitch: Settings - Privacy and install (switch on), and Home - Add sheet, don't analyze by default.

### Settings page order

| Order | Section (an `h2`, styled as a section label) | Issue |
|---|---|---|
| 1 | New items | USE-25 |
| 2 | Save from other apps | USE-22 |
| 3 | Import | USE-24, see [Screenshot import](#screenshot-import-use-24) |
| 4 | Export | USE-46, see [Export](#export-use-46) |
| 5 | Limits | USE-102 (space USE-101, reading notice USE-100), see [Limits](#limits-use-100-use-101-use-102-use-116-use-189) |
| 6 | Capture tokens | USE-17 |
| 7 | Sign-in | USE-49, see [Authenticator app second step](#authenticator-app-second-step-use-49) |
| 8 | Account | USE-17 |

40px between sections, as between "Capture tokens" and "Account" today. "New items" sits 24px below the page heading, where "Capture tokens" sat. If USE-25 ships before USE-22, "Save from other apps" is simply absent.

### The setting

The Switch component (Components) as a settings row: the whole row is the touch target, at least 56px tall, label left, switch right, helper text below the label. 16px below the section label's hairline. No hairline under the row.

| Element | Text |
|---|---|
| Section label | New items |
| Switch label | Don't analyze new items |
| Helper, line 1 | New items are never sent to an AI provider, and search finds them only by their link and your note. |
| Helper, line 2 (4px below) | Replaced in USE-54: see [Turning "Don't analyze" on stops waiting items](#turning-dont-analyze-on-stops-waiting-items-use-54). Was "This changes only items you save from now on." |
| While saving the change | Line 2 reads "Saving…" |
| Announced after it is saved | Setting saved. |
| Could not save | Couldn't change this setting. It is still off. Check your connection and try again. (or "It is still on.") |
| Could not load | Couldn't load this setting. Check your connection and try again. |
| Could not load, button | Try again |
| Signed out while changing | You've been signed out. Sign in again to continue. / Sign in again |

- **Off by default.**
- **The change is saved the moment the switch is pressed.** There is no Save button.
- **The switch shows what the server holds, never a hope.** On press the thumb moves and the row is busy (`aria-busy`, line 2 reads "Saving…", further presses ignored). When the server confirms, line 2 returns and "Setting saved." is announced politely. If it fails, the thumb moves back, and the error shows 8px below the row with an error icon in `label` size, `danger`, announced as an alert. The error says which way the setting still is, so nobody believes their saves are private when they are not.
- **Loading.** The page arrives with the setting known. If it could not be read, a `sunken` bar 56px tall stands in for the row while loading, and the could-not-load line with an outlined "Try again" replaces it on failure. The add sheet and the share page do not depend on this page: the server applies the stored setting to every save.
- **Focus** stays on the switch throughout. The switch's accessible name is its label; its description is helper line 1. When "Try again" after "Couldn't load this setting." succeeds, focus moves to the switch that replaces it.
- Turning it off shows nothing extra: line 2 already says only new items change.

### The line about searching (USE-55)

The setting keeps items away from the AI provider, not searches. So an owner never reads it as covering search too, the section says so. The owner accepted on 6 December 2026 that searches are sent (threat 27) and chose this line.

| Element | Text |
|---|---|
| Line about searching | This doesn't cover searching: what you type in the search box is sent to the AI provider to find items by meaning. |

- **Shown only when the deployment has an embedding model set**, which is when search sends what is typed. With no embedding model, one set wrongly, `SEARCH_DAILY_EMBED_CAP=0` or `AI_DAILY_CEILING_PER_USER_USD=0`, search runs by keyword alone and the line is not shown: nothing typed leaves the app's own server then. The line stays while one user is held back for the day (their count cap or ceiling reached, or the account out of credit): it says how search normally works.
- **Place:** a paragraph in the "New items" section, 8px below the row (below the could-not-save error when one shows), aligned with the row's text: 16px side margins on a phone, the column's edge from 768px. `meta`, `muted`, as the helper lines.
- **Shown whatever the setting is:** on, off, while saving, and when the setting could not be read, because it is about search and not about the setting. It is not drawn while the page itself is still being read.
- **Screen readers** reach it in reading order, after the row, as part of the section. It is not added to the switch's description and is not announced: it never changes while the page is open.
- **320px and 200% text:** it wraps as the helper lines do; nothing beside it.

### The add sheet's default

Stitch: Home - Add sheet, don't analyze by default.

| Owner's setting | Sheet's "Don't analyze" switch on a new draft | Helper, line 2 (under the existing helper, `meta` `muted`) |
|---|---|---|
| Off | Off | None, as today |
| On, switch untouched | On | On because of your setting for new items. |
| On, owner turned the switch off for this item | Off | This item will be analyzed. Your setting stays on. |

- The existing helper, "Never sent to AI. Search will only match what you typed.", is unchanged.
- **A kept draft** (the sheet was closed with something in it) keeps its own switch only if the owner touched it. An untouched switch follows the setting as it is when the sheet opens again, so changing the setting in this visit is never undone by an old draft.
- After saving with the switch on, the row is ready with "Not analyzed", as today. With it off, pending, as today.
- Turning the sheet's switch off never changes the setting. Nothing in the sheet links to settings.
- The switch keeps its sizes at every text size; only the label and helper lines grow and wrap.

### Other routes

- **Android share:** the saved item shows "Not analyzed" and the crossed-eye privacy line (see [Android share and install](#android-share-and-install-use-22)). With the setting off, the info line gets back its second sentence, "To stop this for new items, use Settings.", with "Settings" as the underlined link; USE-22 left it out because the switch did not exist yet. "Check before saving" reads the setting for its "before" line ("It won't be analyzed, as set in Settings." when on).
- **Capture token:** no screen. The item appears on home as ready with "Not analyzed".
- **The item page** said "Not analyzed, as you chose when saving." USE-54 makes that untrue for items the setting stopped while they waited, so the paragraph is now neutral: see [Turning "Don't analyze" on stops waiting items](#turning-dont-analyze-on-stops-waiting-items-use-54).

### Phone, desktop, 320px and 200% text

- **Phone:** as above, 16px side margins.
- **Desktop:** from 768px the 640px column, as the rest of settings. The switch stays at the right edge of the column.
- **320px and 200% text:** the label and helper lines wrap; the switch keeps 52 by 32px and stays top-aligned with the label's first line, never pushed off the edge. When the text column would be narrower than 160px, the switch moves above the label, left aligned.

### Do not approximate

- The label "Don't analyze new items", off by default.
- Helper line 1 word for word. It must not say or suggest that searches are private: README "Where saved content goes" says a search query is sent whatever is marked.
- The line about searching word for word, shown when and only when an embedding model is set, whichever way the setting is.
- The switch never shows "on" unless the server holds "on"; a failed change says which way it still is.
- The add sheet's switch starts at the setting and can be turned off for one item without touching the setting.

## Screenshot import (USE-24)

The owner picks hundreds of existing screenshots at once and imports them. Each one is made smaller and has its location removed on the device, then goes to the app, which stores it, as a single image save does (since USE-101; before, straight to storage). The architect's plan is in USE-24 ("Agent notes: architect's plan"); this section covers what the screens show and say.

Stitch: Import - Start, Import - Running, Import - Paused, connection lost, Import - Finished with failures, Import - Interrupted import found, Import - Continue last import, Home - Importing, folded. All phone width, light theme. The other states are in the tables below, in words.

### Where it starts

| Place | What shows | Why |
|---|---|---|
| Settings, section "Import" (third, see [Settings page order](#settings-page-order)) | Paragraph in `body-sm` `muted`: "Bring in screenshots you already have, hundreds at a time." Then an outlined button, 48px, full width on a phone and as wide as its label from 768px, 20px images icon: "Import screenshots". It is a link to `/import` | Always findable, where owners look for one-off tasks |
| Settings, same section, while this device holds an unfinished import | The paragraph reads "Your last import didn't finish: 143 of 400 saved." and the button reads "Continue import". While the app still keeps the import page (USE-149), "Continue import" shows it: a kept import, paused, carries on with "Resume", without choosing the images again. | So the interrupted import is not lost behind a screen nobody revisits |
| Home's empty state | Row 3 of the guide (USE-107). | A new owner with an empty library is the person import is for. It leaves with the empty state |
| Home, while imported images wait to be read | The import row (below). It is a link to `/import` | |

Not in the add sheet: the sheet is for one thing at a time, and a second image button there would add a choice to every save. Not in the top bar.

### Page layout

`/import`, a page of the signed-in app. Phone, 16px side margins; from 768px, home's 640px centred column.

| Element | Measurement and style |
|---|---|
| Top bar | As in Components. Right action: "Back", as on the item page: a step back in history, or home when there is no history |
| Status line (all states but Start and Chosen) | 24px below the top bar. 20px icon, 8px gap, words in `label` weight 500. Colour per state below. Icon and words both carry the state |
| Heading | 24px below the top bar, or 8px below the status line. `heading`, the page's `h1` |
| Paragraph | 12px below. `body-sm`, `muted` |
| Progress bar (Running, Paused, Interrupted) | 16px below. New component, see below |
| Counts (Running, Paused, Finished) | 12px below the bar. New component, see below |
| Notes | 16px below. Quiet lines: 16px icon, 8px gap, `meta` `muted`, 8px between lines |
| Switch (Start, Chosen) | 24px below the paragraph. The settings-row Switch (Components), at least 56px tall |
| Buttons | 24px below the last element above. Phone: stacked, full width, 12px apart, primary first. From 768px: side by side, as wide as their labels plus 20px side padding, 12px apart, left aligned |
| Lists (failures) | 32px below the buttons. Section label in `caps` `muted` with hairline below, as "Recent" on home, then rows |
| Bottom padding | 40px plus the safe area |

There is no Save button and no search box on this page.

### New components

**Progress bar.** 8px tall, full width, 4px radius (fully rounded at this height), track `sunken`, fill `accent` while running and `border-strong` while paused or interrupted. The height is fixed in px. Fill against track: 6.4 to 1 light, 7.5 dark (running); 3.2 light, 3.8 dark (paused). It is decorative: `aria-hidden="true"`, no `role="progressbar"`, because screen readers announce every change of a progress bar and an import changes it hundreds of times. The counts beside it carry the same information as text. The fill never animates; with "reduce motion" nothing changes, since nothing moves.

**Counts.** Three equal columns in a `dl`. Each: the number in Geist 22px (1.375rem) weight 500, tabular figures, `foreground`; the label 4px below in `meta` `muted`. A count of failures above zero is in `danger` with a 16px error icon after the number, so it is not colour alone. The exception is the Reading block's "Not read" (USE-207): those images are saved, so its number stays `foreground`, with a 16px info icon in `muted` after it above zero. When a column would be narrower than 88px (320px screens at large text, or 200% text), the counts become rows: label on the left in `body-sm`, number on the right in `body` weight 500, hairlines between, as in "Import - Continue last import". The numbers are not a live region (see Announcements).

**File row.** A flat row in a failure list, not a link, with no thumbnail: 14px top and bottom padding, hairline between rows. Line 1: the file name in `body-sm`, `foreground`, Geist (it is not a title the owner wrote, so not the serif), wrapping anywhere (`overflow-wrap: anywhere`), at most 3 lines then an ellipsis. Line 2, 4px below: 16px error icon and the reason in `meta`, `danger`. See [File names are untrusted](#file-names-are-untrusted).

**Import row** (home). Specified under [Home during an import](#home-during-an-import).

### Start

Stitch: Import - Start (setting off, switch off).

| Element | Text |
|---|---|
| Browser tab title | Import · Tuckaway |
| Heading | Import screenshots |
| Paragraph | Bring in screenshots you already have, hundreds at a time. Each one is made smaller and has its location removed on this device before it is uploaded. |
| Switch label | Don't analyze |
| Switch helper, line 1 | Never sent to AI. Search won't find these images; they will only be in your list. |
| Switch helper, line 2, owner's setting on and switch untouched | On because of your setting for new items. |
| Switch helper, line 2, owner's setting on and switch turned off | These images will be analyzed. Your setting stays on. |
| Note, switch off (info icon) | If you import them, they will be sent to an AI provider to describe them for search. |
| Note, switch on (crossed-eye icon) | They won't be sent to an AI provider. |
| Note, imported images still waiting to be read from earlier imports (spinner, `pending`) | 292 imported images are still being read. |
| Primary button, 20px images icon | Choose images |
| Line under the button, `meta` `muted`, 8px below | JPEG, PNG or WebP. Up to 1,000 at a time. |
| Could not read the owner's setting | In place of the switch and the button: "Couldn't load your setting for new items. Check your connection and try again." in `label` `danger` with an error icon, then an outlined "Try again" 12px below |
| An earlier import's record on this device could not be read (written by the team for QA's finding, for the designer's review). Under the paragraph, in an alert region, error icon, `label` `danger` | An earlier import on this device couldn't be read, so it can't be carried on. The images it saved stay in Tuckaway. |

- **The switch** follows USE-25's rule for the add sheet: it starts at the owner's "Don't analyze new items" setting, and turning it off here never changes the setting. Its value is fixed for the whole batch the moment the import starts (the architect's plan stores it on the import), so after Start it becomes a read-only note (see Running).
- **Helper line 1 says search won't find them.** An image that is not analyzed has no title, no note and no description, so nothing in it can match a search. Saying only "Never sent to AI" here would let an owner import 500 screenshots they can never find. This differs from the add sheet's helper on purpose: there the owner can type a note.
- **"Choose images"** opens the system picker for many files (`multiple`, accepting `image/jpeg`, `image/png`, `image/webp`). If the picker is cancelled, nothing changes and focus returns to the button.
- **Loading.** The page arrives with the owner's setting known, as settings does. Until the device's own record of an unfinished import has been read (fast, local), a `sunken` block 52px tall stands in for "Choose images", so the page never shows Start and then jumps to "Interrupted". Two things differ on a page the app kept (USE-149). A link to it shows the page's loading state while the server answers, as on arrival (the heading and a grey block), and then the page as it was left; Back and Forward show it at once. And a page kept on Start reads the record again without the loading block, so when another tab left an import meanwhile, Start can show for a frame or two before "Your last import didn't finish". The same goes for images chosen and a summary, which give way to "Continue your last import" and "Your last import didn't finish" then (see "Interrupted import found"). A kept import, and images chosen again to carry one on, show as they were left until the record is read, and give way to the page as on arrival if the import can't be carried on (see "A kept import waits for Resume"). Going through the loading block on every return would flicker in the common case, where nothing changed.

### Chosen, before starting

Same page; the button and its line are replaced by a summary. Not rendered: it is Start with this block.

| Element | Text |
|---|---|
| Summary line, `body` weight 500, `foreground`, focus moves here (tabindex -1) | 400 images chosen |
| Some are not usable by their type, `meta` `muted` | 3 of them aren't JPEG, PNG or WebP and will be skipped. |
| Primary button | Import 400 images (the usable count) |
| Outlined button | Choose again |
| None usable, error icon, `label` `danger` | None of these can be imported. Choose JPEG, PNG or WebP images. |
| More than 1,000, error icon, `label` `danger` | You chose 1,240 images. Import up to 1,000 at a time: choose fewer, such as one folder or one month. |
| Primary button while the import is being created (`aria-disabled`, keeps focus) | Starting… |
| The import could not be created: error icon, `label` `danger`, in an alert region above the buttons | Couldn't start the import. Check your connection and try again. |

- With none usable or more than 1,000, there is no primary button; "Choose again" is the only action, as a primary button.
- The switch stays above and can still be changed. The note under it follows it.
- "Choose again" opens the picker; if cancelled, the current choice stays.
- Nothing has been uploaded or created yet. Leaving the page loses nothing.
- The count uses each file's declared type. A file whose bytes turn out to be something else fails during the import with "Not a JPEG, PNG or WebP image".

### Running

Stitch: Import - Running (light, phone).

| Element | Text |
|---|---|
| Status line (spinner, `pending`) | Importing… |
| Heading | Importing 400 screenshots |
| Counts | Saved / Left / Couldn't import |
| Note, phone (16px phone icon) | Keep this screen open. If you switch apps or lock the phone, the import waits until you come back. |
| Note, desktop (16px window icon) | Keep this tab open. You can use other tabs meanwhile. |
| Note, batch analyzed (info icon) | These images will be sent to an AI provider to describe them for search. |
| Note, batch not analyzed (crossed-eye icon) | Not analyzed. These images aren't sent to an AI provider, and search won't find them. |
| First button, outlined | Pause |
| Second button, outlined | Cancel import |
| List label, retryable failures | Couldn't upload · 9 |
| List label, failures that won't succeed | Can't be imported · 3 |

- **Counts.** "Saved" counts files whose item was confirmed by the server. "Left" counts files not yet saved and not failed, including the ones being prepared or uploaded now. "Couldn't import" counts files marked failed after their retries. Saved + Left + Couldn't import = the number of usable files chosen. The screen redraws the counts and the bar at most every 250ms.
- **A file is only "saved" after the server confirmed its item**, as everywhere else ("Saved" is never shown before the server confirmed).
- **The two failure lists** appear when they get their first row, retryable first. Rows are added at the bottom, so the rows above never move. Each list shows its first 50 rows, then an outlined list-row button "Show all 312", whose accessible name includes the list ("Show all 312 that couldn't be uploaded"). No failure is announced one by one (see Announcements).
- **Leaving during an import.** "Back" and the wordmark open a confirmation (the Sheet as an alert dialog) instead of leaving. Heading "Leave the import?", paragraph "143 of 400 are saved and stay in Tuckaway. To import the rest later, open Import and choose the same images again.", primary "Keep importing" (focus starts here), outlined "Leave". "Leave" stops the import; the device keeps its record, so Import shows "Interrupted" next time. The browser's own Back, a reload and closing the tab cannot be asked about; the device's record covers them the same way. Since USE-149, coming back to Import while the app still keeps the page (it keeps the last few pages, hidden) shows the import paused, with "Resume", however it was left and whether it was running, paused or waiting for the connection. It never carries on by itself when shown again (see "A kept import waits for Resume"). "Interrupted" shows once the app has let the page go, and after a reload or a closed tab. A confirmation open when the page is left closes, as its safe button does.
- **A screen wake lock** is held while running and released when paused or finished. Nothing is shown if the browser refuses it.

### Paused, stopped and the other interruptions

The status line, heading, paragraph and buttons change; the counts and lists stay. The first button is the same element in every state (Pause, Resume, Try now), so keyboard focus is never lost when the state changes. Below 768px it is a primary button in every paused state and outlined while running. From 768px it is outlined in every state, beside "Cancel import".

| State | Status line (icon, words, colour) | Heading | Paragraph | First button | Second button |
|---|---|---|---|---|---|
| Paused by the owner | pause icon, "Paused", `foreground` | Import paused | 143 of 400 saved. Nothing more is uploaded until you resume. | Resume | Cancel import |
| Connection lost (offline, or 3 files in a row lost their connection). Stitch: Import - Paused, connection lost | cloud-off icon, "Paused", `foreground` | Connection lost | 143 of 400 saved. The import carries on by itself when you're back online. | Try now | Cancel import |
| Signed out | padlock icon, "Paused", `foreground` | You've been signed out | 143 of 400 saved. Sign in again, then open Import and choose the same images to carry on. | Sign in again (a link to `/sign-in`) | None |
| Signed in to another account meanwhile | error icon, "Stopped", `danger` | Import stopped | This tab is signed in to a different account now. Nothing more was uploaded. Reload to continue as that account. | Reload | None |
| Cancelled by the owner | stop icon, "Stopped", `foreground` | 143 of 400 imported | You stopped the import. The other 245 weren't imported. | Go to your items (primary) | Import more |

- **Cancel import** asks first, as an alert dialog: heading "Stop this import?", paragraph "143 images are saved and stay in Tuckaway. The other 245 won't be imported.", primary "Stop import", outlined "Keep importing" (focus starts here). Stopping drops the device's record: a cancelled import is not offered again. In this dialog and in the Cancelled paragraph, "the other N" is the Left count; files that already failed are in the lists. With nothing saved, both name the import's images instead (USE-91).
- **Cancel stops uploads, not reading.** Images already saved are still read, as the architect's plan says (owner question 7). The cancelled state shows the Reading block (Finished) for them.
- **Account changed:** the counts and lists go, along with every file name, because they belong to the other account. Only the status, heading, paragraph and "Reload" remain.
- **Signed out** works because the device's record survives signing in again as the same account. See [Decided](#decided-use-24).

### Finished

Stitch: Import - Finished with failures.

| State | Status line | Heading | Paragraph | Buttons |
|---|---|---|---|---|
| All saved | check-circle, "Done", `foreground` | 400 screenshots imported | None | Primary "Go to your items", outlined "Import more" |
| Some failed, some can be retried | check-circle, "Done", `foreground` | 388 of 400 imported | 12 couldn't be imported. They are listed below. | Primary "Try 9 again", outlined "Done" |
| Some failed, none can be retried | check-circle, "Done", `foreground` | 397 of 400 imported | 3 can't be imported. They are listed below. | Primary "Done" |
| None saved | error, "Not imported", `danger` | Nothing was imported | None of the 400 images could be saved. They are listed below. | Primary "Try 400 again" when any can be retried, outlined "Done" |

**Reading block**, under the paragraph, only when the batch is analyzed:

| Element | Text |
|---|---|
| Section label | Reading |
| Counts | Read / Waiting (16px clock icon, `pending`) / Not read (the number in `foreground`, as Read's is; above zero, a 16px info icon in `muted` after the number; never `danger` or the error icon, USE-207) |
| Line under the counts, while any wait | Leave this screen open to read them faster. If you close it, the rest are read in the background, more slowly. |
| Line once none wait, all read | All 388 are read. |
| Line once none wait, any not read (USE-207) | Reading is done. The 3 not read are saved in your list; open one to see why. |
| Batch not analyzed, instead of the block (crossed-eye note) | Not analyzed. They're in your list now; search won't find them. |

- "Try 9 again" uploads only the failed files that can succeed (connection, server, refused), with their own item ids. Wrong type and too large are not retried. The page returns to Running.
- "Done" and "Go to your items" go home and drop the device's record of this import, as the architect's plan asks. "Import more" drops it and reads the device's record, as on arrival: Start, or "Your last import didn't finish" when another tab left an import unfinished meanwhile, even one declined earlier on this page (USE-149). After "Done" or "Go to your items", Import reads the device's record next time, as on arrival, even while the app still keeps the page (USE-149). A summary left any other way (the wordmark, Back, a link) shows again as it was while the app keeps the page, unless another tab left an import unfinished meanwhile: then "Your last import didn't finish" shows in its place, as on arrival.
- The Reading counts come from the server's check every 30 seconds while the page is open (the architect's plan). Images that were saved but couldn't be read show as "Not read" (USE-207): they are saved, so the count follows the row rule, with no red and no error icon, and a label that names the count as "Read" and "Waiting" do. It never starts with "Couldn't", which on this screen means a file that was never saved. Those items are ordinary failed items on home, each with "Try again" on its item page where another try could work. The line once none wait names no reason.
- When any wrong-type failure is in the list, one note under "Can't be imported" (info icon): "Photos saved as HEIC, as iPhones do by default, can't be imported. Screenshots can."
- **A count of 1 (USE-82).** Every counted string on the import page takes the singular for 1: "Importing 1 screenshot", "1 screenshot imported", "The other 1 wasn't imported.", "1 couldn't be imported. It is listed below." (and the same after "can't"), "1 of 2 is saved and stays in Tuckaway." when leaving, and "1 of 3 images was saved on 6 Dec." for an interrupted import. "None of the 1 images…" becomes "The 1 image couldn't be saved. It is listed below.", and "All 1 are read." becomes "The 1 image is read." (on screen and when announced). With images not read, the line is "Reading is done. The 1 image not read is saved in your list; open it to see why." for one, and "Reading is done. The 3 not read are saved in your list; open one to see why." for more (USE-207). On "Continue your last import", with one image that wasn't in it, the switch's helper is "It joins this import and follows its choice: analyzed." and the note when it can't join ends "Import it on its own afterwards."

**Lines without a number, for one image (USE-83, USE-88).** These lines speak of the images in the plural without giving a count. When the count each one follows is exactly 1, they take the singular. With 2 or more they are unchanged.

| Line | With one image | Count it follows |
|---|---|---|
| Switch helper, line 1 | Never sent to AI. Search won't find this image; it will only be in your list. | The Import button's |
| Switch helper, line 2, owner's setting on and switch turned off | This image will be analyzed. Your setting stays on. | The Import button's |
| Note, switch off | If you import it, it will be sent to an AI provider to describe it for search. | The Import button's |
| Note, switch on | It won't be sent to an AI provider. | The Import button's |
| Chosen, none usable | This image can't be imported. Choose JPEG, PNG or WebP images. | Images chosen |
| Continue, none were in the last import: heading | This image wasn't in your last import | Images chosen |
| Its paragraph | Choose the same images to carry on, or start a new import with this one. With a last import of one image: "Choose the same image to carry on, or start a new import with this one." | "The same image": the last import's images. "This one": images chosen |
| Continue, all saved already: heading | This image is imported already | Images chosen |
| Reading block, batch not analyzed | Not analyzed. It's in your list now; search won't find it. | Saved |
| Line under the Reading counts, while any wait | Leave this screen open to read the waiting image faster. If you close it, the image is read in the background, more slowly. | Waiting |
| Running, Paused, Connection lost, Signed out: analyze note | This image will be sent to an AI provider to describe it for search. | The import's images |
| The same, not analyzed; also on "Your last import didn't finish" and Continue | Not analyzed. This image isn't sent to an AI provider, and search won't find it. | The import's images |
| "Your last import didn't finish" and Continue: analyze note | This import is analyzed: its image is sent to an AI provider to describe it for search. | The import's images |
| Note before starting, an estimate | With your daily AI limit, reading this image may take about 2 days. It goes on by itself after the upload, and what you save meanwhile is still read. ("several days" and "and the 5 imported images still waiting" the same way) | The images to import |
| Note before starting, reading turned off | Reading is turned off, so this image won't be described. It'll be in your list. | The images to import |
| Note before starting, AI credit run out | Reading is paused: this Tuckaway's AI credit has run out. This image is read once credit is added. | The images to import |
| Reading block, estimate line | With your daily AI limit, the waiting image may take about 2 days. | Waiting |
| "Your last import didn't finish": paragraph | The 1 image you chose on 6 Dec wasn't saved. To import it, choose the same image again. | The import's images |
| Its last sentence, with 2 or more images | The one already saved is skipped. | Saved |
| Its primary button | Choose the same image | The import's images |
| Its line under the buttons | None: left out, since nothing was saved | The import's images |
| "Discard this import?": paragraph | The 1 image in it won't be imported. | The import's images |
| Signed out: paragraph | 0 of 1 saved. Sign in again, then open Import and choose the same image to carry on. | The import's images |
| "Leave the import?": paragraph | The 1 image isn't saved yet. To import it later, open Import and choose the same image again. | The import's images |

- "The Import button's" count is the number on Chosen's "Import 1 image". On Start before any images are chosen, and in Chosen when none are usable or more than 1,000 are chosen, there is no Import button. The four lines then stay plural, because they speak of whatever is chosen next. With 2 chosen and 1 usable they take the singular, because only that one is imported.
- Kept plural on purpose: "Choose JPEG, PNG or WebP images." (the next choice can be any number). "Choose the same images" follows the last import's images, as the button of that name does: singular only when that import holds one image. With one image left of several it stays plural, because the owner chooses them all again and the saved ones are skipped; "the other 1" stays, as in "The other 1 won't be imported."
- "The import's images" is the batch's total, the number in "Importing 1 screenshot"; on Continue, plus the images that join through "Also import…". "The images to import" is the note's count: the Import button's on Chosen, Continue's count, and frozen while uploading. The Reading block's estimate line follows its Waiting count, not every imported image waiting, which only sets the days.
- An interrupted import of one image always has 0 saved, so its lines are written whole. Imports of 2 or more with 0 saved have their own lines (USE-91, below).
- Unchanged with one image: the USE-54 stopped note (it describes groups) and home's import row line 3, "The rest may take about 2 days" (line 2 gives "the rest" its meaning, and "may take" reads the same for one).
- The Reading line follows Waiting, not Saved: "them" and "the rest" were the images still waiting.

**When nothing is saved (USE-91).** A line that speaks of saved images takes these words when the count it follows is 0. With 1 or more saved, the lines above and below are unchanged. Nothing-saved lines name the images ("The 400 images…"); they never say "the other", "the rest", "the ones already saved" or "the 0 images".

| Line | Saved 0, 2 or more images | Saved 0, 1 image | Count it follows |
|---|---|---|---|
| "Your last import didn't finish": paragraph | The 400 images you chose on 6 Dec weren't saved. To import them, choose the same images again. | As in USE-88: The 1 image you chose on 6 Dec wasn't saved. To import it, choose the same image again. | Saved, then the import's images |
| Its line under the buttons | None: left out | None: left out | Saved |
| "Discard this import?": paragraph | The 400 images in it won't be imported. | The 1 image in it won't be imported. | Saved, then the import's images |
| "Stop this import?": paragraph | The 400 images aren't saved yet. They won't be imported. | The 1 image isn't saved yet. It won't be imported. | Saved, then the import's images (not Left) |
| "Leave the import?": paragraph | The 400 images aren't saved yet. To import them later, open Import and choose the same images again. | As in USE-88: The 1 image isn't saved yet. To import it later, open Import and choose the same image again. | Saved, then the import's images |
| Cancelled: paragraph | You stopped the import. The 400 images weren't imported. | You stopped the import. The 1 image wasn't imported. | Saved, then the import's images (not Left) |
| "Continue your last import": paragraph | You chose 400 images. None of them were saved last time. | You chose 1 image. It wasn't saved last time. | Already saved, then images chosen |

- "Stop this import?" and Cancelled follow the import's images when nothing is saved, so files that already failed are counted: with none saved, none are imported.
- Kept as tallies with 0 saved: the Paused, Connection lost and Signed out paragraphs ("0 of 400 saved. …"), the Cancelled heading ("0 of 400 imported"), the announcements, and Settings' "Your last import didn't finish: 0 of 400 saved."

### Interrupted import found

Stitch: Import - Interrupted import found, and Import - Continue last import.

Opening `/import` when this device holds an unfinished import of the signed-in account (any file not saved, not failed for good). A page the app kept reads the record again in the cases listed under the tables (USE-149), and shows this screen when it finds one:

| Element | Text |
|---|---|
| Status line (pause-circle, `foreground`) | Not finished |
| Heading | Your last import didn't finish |
| Paragraph | 143 of 400 images were saved on 6 Dec. To import the other 257, choose the same images again. The ones already saved are skipped. |
| Progress bar | Paused colour, at the saved share |
| Note | The batch's analyze note, as in Running ("This import is analyzed: its images are sent to an AI provider to describe them for search." or the not-analyzed one) |
| Primary button, images icon | Choose the same images |
| Outlined button | Discard this import |
| Line under it, `meta` `muted` | Discarding keeps the 143 images already saved. |

After choosing, the matching result (by name, size and last-modified time, per the architect's plan):

| Element | Text |
|---|---|
| Heading | Continue your last import |
| Paragraph | You chose 412 images. 143 were saved last time and are skipped. |
| Summary rows (label left, number right), at every width, hairlines above, between and below, as in Import - Continue last import | To import / Already saved, skipped / Not in the last import |
| Switch, only when some are not in the last import, off by default | Label: "Also import the 12 that weren't in it". Helper: "They join this import and follow its choice: analyzed." (or "not analyzed") |
| Primary button | Import 257 images (269 with the switch on) |
| Outlined button | Choose again |
| None of the chosen images were in it | Heading "None of these were in your last import", paragraph "Choose the same images to carry on, or start a new import with these.", primary "Choose again", outlined "Start a new import" (drops the old record, keeps its saved images, and goes to Chosen with these) |
| All of them already saved | Heading "These are all imported already", paragraph "Nothing is left to import from your last import.", primary "Done" |

The analyze note is the interrupted one, as above.

Written by the team for the 1,000-file limit (threat 109), for the designer's review: when the chosen files that were not in the last import would take it past 1,000, the switch is not offered, and an info note says "The 12 that weren't in it can't join: an import holds up to 1,000 images. Import them on their own afterwards."

- **Discard this import** asks first: heading "Discard this import?", paragraph "The 143 images already saved stay in Tuckaway. The other 257 won't be imported.", primary "Discard", outlined "Keep it" (focus starts here).
- Only the signed-in account's record is ever read or shown. The record expires after 7 days (architect's plan); after that, Import shows Start.
- The batch's "don't analyze" cannot be changed here. It is set when the import starts, and since USE-54 turning on "Don't analyze new items" also turns it on for the rest of the import (see [Turning "Don't analyze" on stops waiting items](#turning-dont-analyze-on-stops-waiting-items-use-54)).
- **Pages the app keeps (USE-149).** The app keeps the last few pages, hidden, and shows the same page again on Back, Forward or a link. Such a page shows as it was left while it holds the person's place, except as the points below say: images chosen, images chosen again to carry an import on, an import (shown paused) or an import's summary. Otherwise it reads the device's record again, as on arrival: on Start, on this screen, after an import a limit stopped, and after "Done" or "Go to your items". It shows this screen when the record holds an unfinished import, and Start when it doesn't.
- **Another tab's import comes first** (reviewed by the designer in USE-149). Another tab of the same account may leave an import unfinished, as when it is closed part of the way. So images chosen and a summary read the record too when shown again, and give way when it holds another unfinished import: images chosen go to "Continue your last import", matched with it, and a summary to this screen. "Import more" reads the record as on arrival, and "Import 400 images" on Chosen reads it before anything starts: with an unfinished import there, the images chosen go to "Continue your last import" instead. So images chosen again carry on an import left unfinished on this device instead of being imported again. Two tabs that choose the same images at the same time can still start two imports of them, and those images are then stored twice.
- **An import declined here, or discarded in another tab (reviewed by the designer in USE-149).** An import the person chose not to carry on in this page ("Start a new import", "Discard this import") is not offered again while the page stays open, even if another tab still running it writes its record back. Once the page has been left and shown again, after "Import more", or when it gives way from a kept import, it reads the record as on arrival, as Settings does, and offers that import when its record is there. The other way round, a page kept on an import (left running, paused or waiting for the connection, or showing a summary with "Try 9 again") or on "Continue your last import" carries that import on only while this device still holds its record. If another tab discarded or finished it meanwhile, the page shows what the record holds, as on arrival: this screen for another unfinished import, or Start. Until the record is read, the page shows the import as it was left and uploads nothing. "Import 257 images" on "Continue your last import" reads the record before anything starts, in the same way.
- **A kept import waits for Resume** (the owner's decision, 11 Dec 2026; USE-149). Shown again, a kept import never carries on by itself: it shows "Import paused", with "Resume", whatever paused it. After the record is written as the page is hidden, no new upload starts and nothing more is written until "Resume" passes three checks. They are made on every press, in this order: this device hasn't signed out since the page started the import; the server says this tab is still signed in as this account; and the device holds the import's record, read just then. "Try now", "Try 9 again" and the carry-on when the connection comes back make the same checks. While they run, the button reads "Checking…", for at least 600ms, as on the item page. When the server says another account or signed out, the page shows "Import stopped" or "You've been signed out", as above. When the server doesn't answer, the checks go on, as the export's Save does. When another check fails, the page shows what the record holds, as on arrival, with a line under the paragraph that is also said. After a sign-out the line is "Your import of 400 screenshots stopped when you signed out. Anything it saved stays in Tuckaway." When the record is gone, it is "Your import of 400 screenshots ended in another tab. Anything it saved stays in Tuckaway." A record that can't be read also fails the check, and the page shows the line for a record that can't be read. Where this device has nowhere reliable to keep the record (no storage, or storage that fails when read), or the page never managed to write it, as for a new import that started while the page was hidden, the record can't say whether another tab ended the import: then the third check is skipped, and the first two are still made (the coordinator's decision for USE-149's last round). Before it shows a kept import again, the page makes the two checks on the device and gives way in the same way. An import carried on from "Continue your last import" always has a record, the one just read, so its third check is always made. A summary of an import stopped with "Stop import", and an import stopped by another account, show as they were left.
- **Nothing is uploaded from a page that isn't shown** (the coordinator's decision for USE-149's last round). Images are uploaded only after a press on the page while it is shown: "Import 400 images", when the page is still shown as the import starts, or "Resume", "Try now", "Try 9 again" and the carry-on when the connection comes back, once their checks pass. Leaving the page and a sign-out on this device stop new uploads at once. Another account signed in stops them once the page learns of it, when an upload is refused, at the reading check or at "Resume"; the server stores nothing sent before that. Uploads already on their way, at most two, finish and are counted, as after Pause. A page left while "Import 400 images" reads "Starting…" shows the import paused, with "Resume", when it is shown again, as a kept import does. A sign-out on this device while an import runs on screen stops it before its next upload, and the page shows what the record holds, as on arrival, with the line "Your import of 400 screenshots stopped when you signed out. Anything it saved stays in Tuckaway." The line is also said, in that screen's status region, and focus goes to the `h1`. The same when the server turns an upload or the reading check away first: after a sign-out on this device the page never shows "You've been signed out" or "Import stopped", since the import can't be carried on by choosing the same images. One exception: after "Sign out everywhere", an upload or a reading check refused before the sign-out finishes can still show "You've been signed out", since the page can't yet tell that this device signed out.
- **A record that can't be read** is deleted only by a read after which the page shows the line for it, on Start, Chosen or this screen; Resume's check is one of those reads. If the read before Import on Chosen finds one, the line shows and nothing starts; the next press starts the import. A summary shown again, and the settings line, leave such a record for the import page.

### Failure reasons

One line each, in the file row's line 2.

| Reason (architect's code) | Line | Retried by "Try again" | List |
|---|---|---|---|
| `unsupported_type` | Not a JPEG, PNG or WebP image | No | Can't be imported |
| `too_large` | Too large, or this device couldn't open it | No | Can't be imported |
| `failed` (no usable answer) | Connection lost while uploading | Yes | Couldn't upload |
| `server` (5xx) | Something went wrong on our side | Yes | Couldn't upload |
| `refused` (409, a 429 without a code that [Limits](#limits-use-100-use-101-use-102-use-116-use-189) covers, and other refusals that can pass later) | Couldn't be saved | Yes | Couldn't upload |
| `rejected` (400 and other refusals that the same request would get again) | Couldn't be saved | No | Can't be imported |

`signed_out` and `account_changed` are not per file: they pause or stop the whole import (table above).

### File names are untrusted

Anyone can name a file anything, including markup, direction-changing characters and very long strings. A file name can also say something private (a person, an app, a place).

- Drawn as a text node only, inside `<bdi>`, never in an attribute (`title`, `aria-label`, `alt`), never in the tab title, an announcement, an address, a log, or anything sent to the server.
- For display only, control characters (C0, C1) and direction formatting characters (U+200E, U+200F, U+061C, U+202A to U+202E, U+2066 to U+2069) are each shown as U+FFFD (�). The device's record keeps the name unchanged, for matching.
- It wraps anywhere and stops at 3 lines with an ellipsis. There is no tooltip with the full name (that would be an attribute).
- Names are never shown on home, in search or on an item: they never reach the server.
- QA names to try: `<img src=x onerror=alert(1)>.png`, a name with U+202E before "gnp.exe", a 255-character name with no spaces, an Arabic name, a name with emoji and zero-width joiners.

### Home during an import

Variants considered (Stitch: Home - Importing, folded; Home - Importing, every row):

| Variant | What shows | Verdict |
|---|---|---|
| A. Every row | Each imported image is its own pending row, "Image · Reading this image…" | Not taken. 400 identical rows push everything else, including a link saved a minute later, 400 rows down behind "Show more". Home stops being a place to find things for hours |
| B. One import row | Pending imported images are folded into one row at the top of "Recent"; each image appears as its own row once it is read | **Taken** (designer's recommendation, accepted as the coordinator's decision). Home stays usable, the import's progress is visible, and a link saved during the import is the second row and fills in as usual |
| C. A line above the search box | A banner under the top bar | Not taken. Moves the search box, the thing home is for |

**Import row** (variant B):

| Part | Spec |
|---|---|
| Geometry | The item row's: 16px side padding, 14px top and bottom, at least 64px, hairline below |
| Line 1 | "Reading 292 imported images", Geist `body` weight 500, `foreground` (app text, so not the serif) |
| Line 2 | spinner (clock icon with reduced motion), then "96 of 388 read · Imported today" in `meta`, `pending`. The time follows home's wording ("Imported 2 hours ago", "Imported yesterday", "Imported 3 Dec") |
| Line 3 (USE-56) | When reading the waiting images is expected to go past today: "The rest may take about 2 days", in `meta`, `muted`. See [11 and 12. Home, the import row](#11-and-12-home-the-import-row) |
| Right | 56px `sunken` square, 6px radius, 20px stacked-images icon in `muted` |
| Target | The whole row is a link to `/import`, as item rows are. Accessible name: line 1; then line 2 is read |
| Position | Always the first row under "Recent" while any imported image waits to be read |
| Counts | From the server, when home loads: images waiting, and the total of the imports they belong to. Home does not refresh it on its own: waiting rows fill in by themselves since USE-336, but this row's counts don't |
| Gone | When nothing imported waits. Each image is already in the list as its own row from the moment it is read, at its place by save time |

- **Only pending imported images fold.** Read ones are ordinary rows; ones the worker could not read are ordinary failed rows. Images imported with "Don't analyze" are ready at once and never fold.
- **Search is not folded.** Pending images have nothing to match yet, so they rarely appear in results anyway.
- **"Show more"** pages through the list without the folded images.
- **The folded row meets the issue's "imported images appear in the list as pending"** (the coordinator's decision; see [Decided](#decided-use-24)).

### Announcements

Screen readers must hear progress without being flooded. One polite status region (visually hidden, always present) and one alert region on the page; nothing else on the page is live.

| Moment | Region | Text |
|---|---|---|
| Import starts | status | Import started: 400 images. |
| Each quarter saved (25%, 50%, 75%), at most one every 30 seconds; a quarter reached sooner is skipped | status | 200 of 400 saved. (plus " 3 couldn't be imported." when above zero) |
| Paused by the owner / resumed | status | Import paused. / Import resumed. |
| Connection lost | alert, once | Connection lost. 143 of 400 saved. The import carries on when you're back online. |
| Back online, carrying on | status | Import resumed. |
| Signed out | alert, once | You've been signed out. 143 of 400 saved. |
| Account changed | alert, once | Import stopped. This tab is signed in to a different account now. |
| Finished | status | Import finished. 388 of 400 imported, 12 couldn't be. |
| Retry starts | status | Trying 9 again. |
| Every image read (checked while the page is open) | status, once | All 388 are read. With any not read: "Reading is done. The 3 not read are saved in your list; open one to see why." (USE-207), the same text as on screen |
| Cancelled | status | Import stopped. 143 saved. |

- **Never announced:** each file saved, each file failed, each count change, the bar, the Reading counts as they change, any file name.
- The visible counts are plain text a screen reader user can read at any time by moving to them.
- Announce the same text twice in a row (two pauses) by emptying the region first, as the copy result does on settings.
- Announcements are queued: each stays in its region at least 1.5 seconds before the next replaces it, so none is lost when two moments come together (finished and all read).
- When the connection returns, the alert region is emptied.
- Numbers are written as on screen (1,000). "Import stopped. 143 saved." gives the count once uploads already under way have ended.
- Shown again, a kept import that was running or waiting for the connection says "Import paused." once (USE-149). So does one the page was left with while "Import 400 images" read "Starting…", instead of "Import started: 400 images.".
- "Try now", or the connection coming back, while the browser is still offline: once the checks end, the "Connection lost" alert is said again, with the counts as they are (USE-149).

### Focus

- On arrival, focus goes to the `h1` (tabindex -1, no visible outline), as on the share page.
- Shown again by Back, Forward or a link: focus goes to the `h1`, as on arrival (USE-149).
- After the picker returns files, focus goes to the summary line ("400 images chosen") so it is read. Cancelled picker: focus returns to the button that opened it.
- Start, Retry and "Import 257 images": focus goes to the `h1` "Importing 400 screenshots".
- Pause, Resume, Try now and a connection change: focus stays on the first button, whose label changes ("Checking…" while Resume's checks run). When the checks fail, focus goes to the `h1` of the screen shown (USE-149).
- Finished, Stopped, Signed out, Account changed: focus goes to the `h1`, whose text has changed.
- Each confirmation is an alert dialog: focus starts on the safe button and returns to the control that opened it when it closes without acting.
- "Show all 312" moves focus to the first newly shown row.
- Tab order: wordmark, "Back", the switch (before start), the buttons in page order, then the failure lists.

### Phone, desktop, 320px and 200% text

- **Phone.** As above. Buttons are in the page flow, never pinned, so system bars and the keyboard cannot cover them. Only one hand is needed: the main button sits in the lower half after the counts on a 390 by 844 screen.
- **Desktop.** 640px column. Buttons side by side. The desktop note replaces the phone note. Picking 200 or more files at once works with the system picker (Shift or Ctrl/Cmd click); drag and drop is not part of this issue.
- **320px.** Counts become rows (see Counts). File names wrap anywhere; nothing scrolls sideways. The status line wraps under its icon's indent.
- **200% text.** Heading, paragraph, notes and buttons grow and wrap; the counts become rows; the bar stays 8px; icons stay their size and align with the first line. The switch follows USE-25's rule (moves above its label when the text column would be under 160px).
- **Dark theme.** Tokens only. Check on the real screen: the bar's `accent` `#8FC7B4` on `sunken` `#2E2924`; paused `#8C8275` on `#2E2924` (3.8 to 1, above the 3 to 1 needed for a non-text graphic); failure counts in `danger` `#F2A69E`.

### Do not approximate

- No progress bar role and no live region on the counts. Announcements only as in the table.
- No file name in an attribute, a title, an announcement, a log or a request.
- "Saved" counts only server-confirmed items.
- Helper line 1 of the switch says search won't find unanalyzed images.
- The batch's analyze choice is fixed at start and shown as a note afterwards; it is never shown as a switch that can be changed mid-import.
- Leaving with the app's own controls asks first; "Keep importing" is the default.
- Cancel and Discard say that saved images stay.
- No thumbnails, previews or object URLs of chosen files anywhere on this page (memory on phones, architect's plan).
- Home folds pending imported images into one row, always first, and never folds anything else.
- A kept import never carries on by itself when shown again, and nothing is uploaded until Resume's checks pass (USE-149).
- Nothing is uploaded from a page that isn't shown, or after this device has signed out, whatever started the upload (USE-149).

### Decided (USE-24)

- **Home's import row counts as "imported images appear in the list as pending"** (the coordinator's decision, 6 Dec 2026). Variant B is built.
- **When the device's import record is cleared** (the coordinator's decision, 6 Dec 2026): only on an explicit "Sign out" and when a different account signs in. Signing in again as the same account after the session ended keeps the record, so "Sign in again, then open Import and choose the same images to carry on" works. The 7-day expiry and dropping the record on "Done", "Import more", "Stop import" and "Discard" stay as above. This replaces the architect's plan's "the sign-in page clears every manifest". "Sign out" leaves a marker in the browser before it clears, so a tab still importing writes no record back afterwards; an ended session alone leaves no marker.
- **At most 1,000 files per import, and the free storage** (threat 109; the owner's decision, 6 Dec 2026). The limit holds however the import grows, carrying on included, and the server refuses a 1,001st image. The optional storage estimate line is not built.
- **The check that starts reading runs** (threat 104; the owner's decision, 6 Dec 2026). The Reading line is the one in Finished.
- **Imported images are dated by the import** (the owner's decision, 6 Dec 2026).

### Awaiting decisions (USE-24)

Every design question above is decided. The AI spending ceiling (USE-38) is built; how it shows on the import page is under "AI spending ceiling (USE-38)" below.

## AI spending ceiling (USE-38)

Each day the AI spending of each account stops at its own ceiling. Since USE-100 all accounts also share a daily AI limit for the whole app (decided by the owner on 9 December 2026); see [Limits](#limits-use-100-use-101-use-102-use-116-use-189). At the ceiling nothing is lost: saves still work at once, and items wait to be read until the next day (00:00 UTC). Separately, when the Tuckaway's AI account runs out of credit, reading pauses for everyone until credit is added. The architect's plan is in USE-38 ("Agent notes: architect's plan"). This section covers what the owner sees.

Stitch: Home - Reading paused, daily limit, and Import - Reading paused. Both phone width, light theme. The other states are in the tables below, in words.

### Decisions

- **Home: one quiet notice under the search box, not a banner above it.** The search box does not move (home's rule since USE-24's variant C). The notice explains why rows wait, and it disappears when reading can start again.
- **The word is "reading".** The app already says "Reading this page…" and "Reading 292 imported images". The notice says reading is paused, not "AI budget" or "quota".
- **The person's own use is shown, as an amount of money against their own limit.** "$0.30 of your $0.30" is what the ceiling is. Prices and other accounts are never shown.
- **Search shows nothing.** This follows Search's existing rule, "Meaning search off, capped or failing: there is no state for this" ([States](#states-1) under Search). Results come back by keyword in the same shape, with no banner, badge or different wording.
- **Nothing to press.** Waiting is the only action, and it needs nobody. The notice has no button, no link and no close button.
- **Motion stops while paused.** Pending rows on home show the still clock icon in place of the spinner, as with "reduce motion". The wording is unchanged. A spinner would say that something is happening when nothing is. When only imports are paused (`"imports"`, USE-56), only the import row shows the clock: everything else is still read.

Variants considered for home:

| Variant | What shows | Verdict |
|---|---|---|
| A. Notice under the search box | Two lines above "Recent" | **Taken** (designer's recommendation). Visible without scrolling, says why every pending row waits, leaves search where it is |
| B. In each pending row | "Waiting until 1:00 tomorrow" in place of "Reading this page…" | Not taken. The same sentence repeated on every pending row, with no room for the amount, and nothing on rows below the fold |
| C. Banner above the search box | A full-width line under the top bar | Not taken. Moves the search box, as variant C of USE-24 would have |

### When the notice shows

The server reads the account's verdict with the user's own session (`ai_budget_for_me`) and sends `{ spentUsd, ceilingUsd, paused, resumesAt }` with home and with `GET /api/items`, as the plan says. Home shows the notice when `paused` is not null and either:

- the account has at least one pending item (folded imported images count), or
- `paused` is `"credit"` or `"app"` (USE-100): every signed-in user is told, whether or not something waits, because search also turns to keywords.

| `paused` | Meaning | Notice |
|---|---|---|
| null | Reading can go on | None |
| `"user"` | This account reached its own daily limit | User, below |
| `"off"` | The daily limit is set to 0, so reading never starts | Off, below |
| `"credit"` | The Tuckaway's AI account has run out of credit | Credit, below |
| `"imports"` (USE-56) | This account's use today has reached 80% of its limit, and is under 100%: imported images wait, everything else is still read | Imports, shown only while imported images wait. See [Big imports leave room for new saves (USE-56)](#big-imports-leave-room-for-new-saves-use-56) |
| `"app"` (USE-100) | Everyone's use together has reached the app's daily limit | [Limits](#limits-use-100-use-101-use-102-use-116-use-189), section 5 |
| `"app_imports"` (USE-100) | Everyone's use together has reached 80% of the app's daily limit: imported images wait | [Limits](#limits-use-100-use-101-use-102-use-116-use-189), section 5, shown only while imported images wait |

**Two additions to the plan's contract.** `"off"`: the server sends it when the per-user ceiling is 0. With `"off"`, `resumesAt` is null. Without it, a ceiling of 0 would show "paused until 1:00 tomorrow" every day, for ever. `"credit"` (the owner's decision of 6 December 2026): the AI provider said the account cannot pay; `resumesAt` is null, since no time lifts it. The order is off, credit, app, user, app_imports, imports (USE-56, USE-100).

Not shown: while home is loading (skeleton), in the empty state (there is nothing pending, and nothing to search), in "Couldn't load your items", and in "This tab is out of date". While the search box holds a query, the notice stays where it is, so nothing jumps under the person's thumb as they type.

When `resumesAt` passes while the page is open, the notice goes and the spinners come back, without an announcement. Items still wait for the worker's next run; their rows say "Reading this page…" as usual.

If the pause ends sooner (USE-69), home doesn't know until it reads the status again: at its next ask while a row waits (USE-336), on reload, on "Show more" or when home is shown again (USE-154). The import page knows at its next check, within 30 seconds. Until then the notice stays on screen. The words are written to stay true while it does: the time is a limit ("at the latest"), and line 2 says the pause can end sooner.

### Notice layout

| Part | Spec |
|---|---|
| Position | 16px below the search box. The "Recent" section label follows 20px below the notice |
| Side margins | Phone 16px. From 768px it lines up with the section label: 12px inside the 640px column |
| Box | None. No fill, no border, no hairline, no shadow |
| Icon | 20px outline pause-circle, `pending`, top-aligned with line 1. `aria-hidden` |
| Gap | 8px between icon and text |
| Line 1 | `label` (Geist 14px weight 500), `pending` |
| Line 2 | 4px below line 1. `meta` (Geist 13px), `muted` |
| Off | The icon is the crossed-eye icon in `muted`; line 1 is in `foreground` |

Contrast: `pending` on `background` 6.7 to 1 light, 9.3 dark; `muted` 5.6 and 6.9. The notice has no controls, so there is no touch target. At 200% text and at 320px, both lines wrap under the text's own indent and the icon stays beside line 1.

### Copy

| Case | Line 1 | Line 2 |
|---|---|---|
| User | Reading is paused until 1:00 tomorrow at the latest | Today's AI use: $0.30 of your $0.30 daily limit. The pause can end sooner if this Tuckaway's limit is raised. What you save is kept and read after that, with nothing for you to do. |
| Off | Reading is turned off | This Tuckaway's daily AI limit is $0, so new items aren't described. They're kept, and you can find them by their link and your note. |
| Credit | Reading is paused: this Tuckaway's AI credit has run out. | What you save is kept and read once credit is added. |

**The time.** `resumesAt` is an instant (the next 00:00 UTC). It is shown in the browser's own time zone and clock style: `Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })`. So "1:00" in London in summer is "1:00 AM" with a US English browser, and "20:00 today" in New York. The day word is "today" when `resumesAt` falls on the browser's current calendar day and "tomorrow" when it falls on the next. It is never further away, so there is no third case. The word "midnight" is never used: it is midnight only where the clock matches UTC. Since USE-69 the time is followed by "at the latest". Midnight UTC is the latest the pause can last. The pause ends sooner if this Tuckaway's limit is raised or its AI prices are lowered, at the next worker run after the new settings are live. Reading then starts at the first worker run, which comes every 15 minutes, or sooner when a save starts a run. The words never give a time when reading starts again, and never say "not before".

**Before the browser's clock is known.** Home's first render on the server does not know the browser's time zone (home's relative times have the same limit). The server renders line 1 as "Reading is paused", and the browser adds " until 1:00 tomorrow at the latest" when it takes over. The server never renders "at the latest" on its own. The credit case has no time, so the server renders it whole. The line grows at its end, so the notice rarely changes height. Never render the time in UTC.

**The amounts.** US dollars, written "$" then the number, never "US$" or a currency word. Two decimals ("$0.30", "$1.00"). When the ceiling is not a whole number of cents, such as 0.005, use as many decimals as the ceiling needs, up to 4, for both amounts. The limit is shown exactly as set: the setting takes at most four decimal places, and a finer one is refused as a wrong setting (USE-81). Round today's use **down** (decided by the owner on 8 December 2026, USE-80): one token under $0.30 shows "$0.29 of your $0.30", and one token under a limit of 0.3001 shows "$0.3000 of your $0.3001". So while the limit is not reached, today's use is always shown below the limit, and once it is reached, at or above it. Spending can pass the ceiling a little (threat 110); show it as it is: "$0.32 of your $0.30 daily limit". Do not clamp it.

**The credit case has no amount and no time.** The words are the owner's (6 December 2026). It uses the pause icon in `pending`, as the user case does. Credit comes back when someone adds it, so the notice names no day.

### Screen readers

- The notice is not a live region. It is present when home loads and is read in page order, after the search box and before "Recent". When an answer brings it while home is open (USE-336), its pause is announced once per visit, in the import page's words for it.
- It is plain text in a `div`: two `p` elements. It is not a heading, so the page's heading outline does not change.
- The icon is hidden; the words carry the state.
- The amounts are text: "$0.30" is read as an amount by screen readers in English.

### Import page

The import page learns the verdict from its check reply (the plan's import check), which already runs every 30 seconds while Finished or Cancelled shows the Reading block. The page that first loads `/import` also gets the verdict with the server render, as home does. Uploads are never paused: saving is not an AI call.

Stitch: Import - Reading paused (Finished, all saved, analyzed batch, user case).

**Reading block** (Finished and Cancelled, analyzed batch). The counts stay. The line under the counts, "Leave this screen open to read them faster…", is replaced while paused by a notice with the home notice's layout (icon, line 1, line 2), 12px below the counts:

| Case | Line 1 | Line 2 |
|---|---|---|
| User | Reading is paused until 1:00 tomorrow at the latest | Today's AI use: $0.30 of your $0.30 daily limit. The pause can end sooner if this Tuckaway's limit is raised. The 292 waiting are read after that by themselves. You can close this screen. |
| Off | Reading is turned off | This Tuckaway's daily AI limit is $0, so the 292 waiting won't be described. They're in your list. |
| Credit | Reading is paused: this Tuckaway's AI credit has run out. | What you save is kept and read once credit is added. |

- "292" is the Waiting count and changes with it. With one waiting: "The 1 waiting is read after that by itself." (user) and "… so the 1 waiting won't be described. It's in your list." (off).
- "You can close this screen" replaces the old line's advice to keep it open, which is wrong while paused: keeping it open reads nothing faster.
- When a later check says reading can go on, the old line comes back.
- The Waiting count keeps its clock icon. Nothing turns `danger`: waiting is not a failure.
- Since USE-56, the user case ends its second sentence with the estimate when there is one ("… are read after that by themselves, which may take about 2 days."), and `"imports"` has its own case. See [7. Reading block, imports paused](#7-reading-block-imports-paused).

**Start page.** The note about earlier imports reads, while paused, with the pause-circle icon in `pending` in place of the spinner: "292 imported images are waiting. Reading is paused until 1:00 tomorrow at the latest." (credit: "292 imported images are waiting. Reading is paused: this Tuckaway's AI credit has run out.") Off: "292 imported images are waiting. Reading is turned off.", with the crossed eye, icon and words both in `muted`, as the off case on home is not amber (the owner's decision of 6 December 2026).

**Running.** No change. Uploads go on at the ceiling, and the page has no verdict until the first check after the uploads end.

**Home's import row** while paused: the still clock icon in place of the spinner, as for every pending row. Wording unchanged: "96 of 388 read · Imported today". Under `"imports"` (USE-56) the import row is the only row with the clock.

**Announcements** (the import page's status region, see [Announcements](#announcements)):

| Moment | Region | Text |
|---|---|---|
| A check first reports a pause in this visit | status, once | Reading paused until 1:00 tomorrow at the latest. (or "Reading is paused: this Tuckaway's AI credit has run out." or "Reading is turned off.") |
| A later check reports reading can go on | none | |

### Phone, desktop, 320px, 200% text and dark theme

- **Phone.** As above. The notice sits in the top third of a 390 by 844 screen, above the first row.
- **Desktop.** The 640px column; the notice lines up with "Recent" and the row titles (12px inside the column). The Reading block's notice follows the import page's column.
- **320px and 200% text.** Lines wrap; the icon stays 20px and top-aligned with line 1; nothing scrolls sideways. At 200%, line 2 is about 11 lines and home's whole notice about 16 (before USE-69 added its sentence, about 8 and 12). With only the text doubled, they are about 9 and 13 (before, 6 and 9). Measured in Chrome in the USE-69 design review, with the column set to 320px and the root font size doubled, which doubles the padding too. That is accepted, because it is the one place that says why rows wait.
- **Dark theme.** Tokens only: `pending` `#E0B565` and `muted` `#A99F92` on `#1A1714`. Check on the real screen.

### Do not approximate

- The notice never shows a price, a token count or another account. The credit case shows no amount and no time.
- The time is in the browser's time zone, with "today" or "tomorrow" worked out from the browser's calendar. Never "midnight", never UTC, never a time rendered on the server.
- Search looks the same at the ceiling as off it.
- No button, link, close control, fill colour, warning triangle or `danger` colour on the notice. Waiting is not an error.
- The search box does not move.
- The AI limits never block or slow saving, and saving never warns about them. The item, daily and space limits do refuse saves: see [Limits](#limits-use-100-use-101-use-102-use-116-use-189). "Saved" means what it always meant.
- Spinners stop while paused; the still clock icon stands in.
- The time is always followed by "at the latest". Never "not before", "from", "at", "by" or any other word that gives a time when reading starts again.
- No button, link or hint that tells the person to raise the limit. Only whoever runs this Tuckaway can raise it, and no screen has a control for it.

### Not designed in this issue

- **The item page** of a pending item while paused: designed in [Limits](#limits-use-100-use-101-use-102-use-116-use-189), section 5.
- **A wrong budget setting** (the plan's `ai_config` path). Items wait with no notice, as under USE-37 today. A deployer sees it in the logs.
- **Showing today's use when not paused**, for example in settings. Not asked for.
- **Warning before a large import** that it will take several days at the ceiling, and pausing imports early (at 80% of the ceiling) so that new saves are still read: designed and built in USE-56, see [Big imports leave room for new saves (USE-56)](#big-imports-leave-room-for-new-saves-use-56).
- **Messages to the owner** when a ceiling is reached: out of scope in the issue.

### Awaiting the owner's decision

- **The wording "limit"** in the copy where the settings and documents say "ceiling". "Limit" is the plainer word for the owner; the developer keeps "ceiling" in code and documents.

### Built in USE-69

Items held at the whole daily limit keep their place and are read at the next worker run after the limit is raised or a price lowered, not only after midnight UTC. Only words changed on screen, built to the tables above and to states 7 to 10 and "Words that are always true" under USE-56. Places the build settles, for the designer's review:

- **" at the latest" is part of the time itself**, so it appears wherever the time does, in both the `"user"` and the `"imports"` pause, and never without a time: not on the server's render, and not when `resumesAt` is missing.
- **The new sentence is in line 2 on the server's render too**, since line 2 has no time.

## Big imports leave room for new saves (USE-56)

Imported screenshots are now read only until the owner's AI use for the day reaches 80% of their daily limit. The last 20% is kept for everything else they save, which is still read up to the whole limit. So a big import is read over several days, a share each day, with nothing for the owner to do. Before an import that won't all be read today, the import page says how many days it may take. While imports wait at 80%, the import page and home say so, without suggesting that anything went wrong. The owner decided on 6 December 2026 that imports stop at 80% of the user's limit and that the owner is told before a large import. The architect's plan is in USE-56 ("Agent notes: architect's plan"); its section 6 lists the twelve states covered here, and the numbers in the headings below are its state numbers.

Designed for the recommended answers to the plan's three questions, which the owner chose on 7 December 2026 ("go with recommended", decisions 87 to 89, recorded on USE-56):

1. Decision 87: the estimate comes from the owner's own tokens per described item over the last 7 days, with a typical screenshot until 20 items are described.
2. Decision 88: a held import keeps its place and is checked again by every run, so it goes on as soon as there is room.
3. Decision 89: the remaining risks (threats 105, 110, 171 and 172) are accepted, so every estimate says "about".

The words below stay true under the other answer to question 1. Under the other answer to question 2, a limit raised during the day would take the notice away while imports still wait for the next day, which is the plan's reason for not recommending it.

Stitch: Import - Chosen, may take several days; Import - Finished, reading, may take about 2 days; Import - Reading paused for imports; Home - Imports paused, other saves still read; Home - Imports paused, dark; Home - Imports paused, estimate in line 2 (variant, not taken). All phone width and light theme unless marked. The other states are in the tables below, in words.

Copy in the tables is exact. Its numbers are examples: 400 chosen, 292 waiting, $0.24 of $0.30, about 2 days.

### Decisions

- **One way to say how long: days, after "may" and "about".** Every estimate is "about a day", "about 2 days" or, with no number, "several days", and always follows "may". It never names a date, a weekday or a clock time for when reading ends. The estimate can be off, the limit and the prices can change during the day, and imports get only what other saves leave under 80%.
- **Before starting, a note, not a step.** The owner can always start. The note sits between the chosen count and the buttons, and the Import button carries it as its description. There is no checkbox, no second confirmation and no change to the button.
- **The 80% pause is a fourth case of the USE-38 notice**, with its layout, icon and colour, and it is ranked last: `"off"`, then `"credit"`, then `"user"`, then `"imports"`.
- **Under `"imports"`, only the import row's spinner stops.** Everything else is still read, so its spinner keeps turning. A still clock on a link saved a minute ago would say it waits when it doesn't.
- **On home, the `"imports"` notice shows only while imported images wait.** With only other items waiting, nothing that waits is paused.
- **The only clock time shown is when the pause ends**: the end of the limit's day, shown as USE-38 shows it. Nothing ever says when reading will end.
- **Amounts only where the USE-38 notice already shows them**: in the notice, as "Today's AI use: $0.24 of your $0.30." Never in the note before starting, the estimate line or the import row.
- **"Large" is 150 images** (designer's decision). It is used only when the page could not read the status, and so has no estimate. At the daily limit of $0.30 (the default until USE-117) and the default prices, a typical screenshot costs about $0.0016, so 80% of the limit reads about 150 a day; at the default of $0.10 since USE-117 it reads about 50.
- **Reading turned off, or the AI credit run out, is said before starting** (designer's choice for the plan's state 3). Otherwise 400 images would be uploaded to be described, and nothing would say why none of them will be.
- **The note stays while uploading** (designer's choice for state 5), word for word. "Keep this screen open" under Running is then never read as "for days".
- **On home, the estimate is a line of its own** in the import row:

| Variant for the import row | Verdict |
|---|---|
| A. A third line, "The rest may take about 2 days", in `muted` | **Taken** (designer's recommendation). Line 2 keeps its two facts, the forecast is set apart from the status by its colour and place, and it wraps on its own |
| B. Added to line 2: "96 of 388 read · Imported today · about 2 days to go". Stitch: Home - Imports paused, estimate in line 2 (variant, not taken) | Not taken. Line 2 wraps at 390px and splits "2" from "days", and the forecast takes the status colour as if it were the status |

### The estimate

Worked out in the browser from the reply's `importPace` and a waiting count, with the plan's `daysLeft(waiting, pace)`: the UTC days after today that the waiting images need, 0 when they fit in today's room.

- **Shown** only when `importPace` is present and `daysLeft` is 1 or more.
- **The number** is `daysLeft` itself, read as days from now: today's room is already in it. 1 reads "about a day"; 2 or more reads "about 2 days", the number written as elsewhere ("about 1,250 days"). There is no upper bound and no rounding: a limit that reads one image a day makes 1,000 images "about 1,000 days", which is what the owner needs to know.
- **A no-break space** joins the number and "days", so they never fall on different lines.
- **Worked out again** for every page drawn and every check. Never stored, and never counted down.

| Place | Waiting count |
|---|---|
| Chosen | The usable images chosen, plus the imported images still waiting from earlier imports, as read when the page loaded (none when that read failed) |
| Continue your last import | The images to import now (with "Also import the 12 that weren't in it" when it is on), plus the imported images still waiting, this import's saved ones included |
| Running, Paused, Connection lost | Not counted again: the note from the moment the import started |
| Reading block (Finished, Cancelled) | Every imported image still waiting, this import's and earlier ones', since earlier ones are read first. See [For the developer and the architect (USE-56)](#for-the-developer-and-the-architect-use-56) |
| Home, the import row | The number in its line 1 |

### 1 to 4. Before starting: Chosen, and "Continue your last import"

Stitch: Import - Chosen, may take several days.

**Where.** Chosen: 12px below the summary line ("400 images chosen"), or below the "aren't JPEG, PNG or WebP" line when it shows; the alert region and the buttons follow as today. Continue your last import: 8px below the analyze note, before the buttons. "Your last import didn't finish", before the images are chosen again, has no note. The note uses the page's Note style: 16px icon, 8px gap, `meta`, the icon top-aligned with the first line.

| Case | Icon and colour | Text |
|---|---|---|
| State 1: an estimate | clock, `muted` | With your daily AI limit, reading these may take about 2 days. It goes on by itself after the upload, and what you save meanwhile is still read. |
| State 1, earlier imports still waiting | clock, `muted` | With your daily AI limit and the 292 imported images still waiting, reading these may take about 5 days. It goes on by itself after the upload, and what you save meanwhile is still read. |
| State 2: no estimate because the status could not be read, and a waiting count of 150 or more | clock, `muted` | With your daily AI limit, reading these may take several days. It goes on by itself after the upload, and what you save meanwhile is still read. |
| State 2, earlier imports still waiting | clock, `muted` | With your daily AI limit and the 292 imported images still waiting, reading these may take several days. It goes on by itself after the upload, and what you save meanwhile is still read. |
| State 3: `paused` is `"off"` | crossed eye, `muted` | Reading is turned off, so these won't be described. They'll be in your list. |
| State 3: `paused` is `"credit"` | pause-circle, `pending` | Reading is paused: this Tuckaway's AI credit has run out. These are read once credit is added. |
| State 4: not analyzed. The switch is on, or the import being continued is not analyzed or was stopped by the setting (USE-54) | | No note |
| Anything else: everything fits today, no estimate while the status was read, or fewer than 150 while it was not | | No note |

- With one earlier image: "the 1 imported image still waiting".
- **Which case.** Checked in this order: not analyzed, `"off"`, `"credit"`, an estimate, the status unknown with 150 or more, none. Under `"user"` and `"imports"` the estimate case applies as usual. Today's room is 0 then, so the estimate already starts from the next day.
- **"The status could not be read"** means the page has no `budget` at all. With a `budget` and no `importPace`, either `paused` says why (`"off"` or `"credit"`, above), or an image costs nothing and the limit never holds imports back. Neither gets the "several days" note.
- **The note follows the choices.** Turning "Don't analyze" on removes it, and turning it off brings it back. In Continue, "Also import the 12 that weren't in it" changes the count, so the number can change.
- **Nothing is asked of the server** when files are chosen. The page uses the `budget`, `importPace` and earlier imports' count it loaded with.
- **Not a step.** "Import 400 images" and "Choose again" are unchanged, and the Import button starts the import at once.
- **Screen readers.** The primary Import button's description (`aria-describedby`) is the note, so it is heard at the moment of choosing. The summary line keeps describing only the "aren't JPEG, PNG or WebP" line, as today. The note is not a live region.

### 5. While uploading

- Running, Paused (by the owner) and Connection lost show the note of states 1 to 4 word for word, as it stood when the Import button was pressed. It is the last of the notes under the counts, 8px after the analyze note.
- It is not worked out again during the uploads, even when a check answers meanwhile: it says what was true when the import started.
- It is not shown in Signed out or Account changed. In Finished and Cancelled the Reading block takes over, and the note does not come back for the rest of the visit, also after "Try 9 again".
- After a reload, the page shows "Your last import didn't finish". Once the same images are chosen again, Continue works the note out afresh.

### 6. Reading block, reading goes on

Stitch: Import - Finished, reading, may take about 2 days.

In Finished and Cancelled, for an analyzed batch not stopped by the setting, while Waiting is above 0, `paused` is null and there is an estimate:

| Element | Text |
|---|---|
| Line under the counts (unchanged) | Leave this screen open to read them faster. If you close it, the rest are read in the background, more slowly. |
| New line, 4px below, `meta`, `muted`, no icon | With your daily AI limit, the rest may take about 2 days. |

- Each check (every 30 seconds) updates it quietly. It is never announced.
- It goes when the rest fit in today. Once none wait, both lines give way to "All 388 are read.", as today, or to the line for images not read (USE-207).

### 7. Reading block, imports paused

Stitch: Import - Reading paused for imports.

Under `"imports"`, while any image waits, the line under the counts is replaced by the notice, 12px below the counts, in the layout of the USE-38 notice ([Notice layout](#notice-layout)):

| Element | Text |
|---|---|
| Line 1 (`label`, `pending`, after the 20px pause-circle in `pending`) | Reading imported images is paused until 1:00 tomorrow at the latest |
| Line 2 (`meta`, `muted`) | Imported images are read up to 80% of your daily AI limit, so what you save is still read. Today's AI use: $0.24 of your $0.30. The pause can end sooner if this Tuckaway's limit is raised. The 292 waiting are read after that by themselves, which may take about 2 days. You can close this screen. |

- One waiting: "The 1 waiting is read after that by itself, which may take about a day."
- With no estimate, ", which may take about 2 days" is left out.
- **The time** is worked out and drawn exactly as for the USE-38 notice (its Copy, "The time" and "Before the browser's clock is known"): the browser's own time zone and clock style, "today" or "tomorrow" from the browser's calendar, and on the server's render line 1 stops at "Reading imported images is paused".
- **The amounts** follow the USE-38 rules: two decimals, or as many as the limit needs up to four, never clamped; the limit shown as set (at most four places, USE-81) and today's use rounded down, so below the limit while it is not reached (USE-80).
- **The `"user"` case gains the same estimate**, so the page says how long the wait may be whatever pauses it: "Today's AI use: $0.30 of your $0.30 daily limit. The pause can end sooner if this Tuckaway's limit is raised. The 292 waiting are read after that by themselves, which may take about 2 days. You can close this screen." `"off"` and `"credit"` have no estimate and are unchanged.
- The Waiting count keeps its clock icon, and nothing turns `danger`.
- When a later check says reading goes on, the lines of state 6 come back.

### 8. Start page, the note about earlier imports

Under `"imports"`, with the pause-circle in `pending` in place of the spinner, as for the USE-38 pause:

| Waiting | Text |
|---|---|
| 292 | 292 imported images are waiting. Reading them is paused until 1:00 tomorrow at the latest. |
| 1 | 1 imported image is waiting. Reading it is paused until 1:00 tomorrow at the latest. |

On the server's render it reads "292 imported images are waiting. Reading them is paused." and the browser adds " until 1:00 tomorrow at the latest" before the full stop. Under `"user"`, `"off"` and `"credit"`, and with no pause, the note is unchanged.

### 9. Announcements

| Moment | Region | Text |
|---|---|---|
| A check first reports a pause in this visit, and it is `"imports"` | status, once | Reading imported images paused until 1:00 tomorrow at the latest. |
| The pause lifts, or later becomes another kind | none | |

- One pause announcement per visit, whatever its kind, as in USE-38. After the `"imports"` one, a later `"user"` changes the notice on screen and says nothing.
- As built for USE-38, the check also runs while images upload, so the announcement can come while Running shows. The notice itself appears with the Reading block. That is accepted: it is said once, and it is true.
- The estimate, and every change to it, is never announced.

### 10. Home, the notice

Stitch: Home - Imports paused, other saves still read; Home - Imports paused, dark.

Shown when `paused` is `"imports"` and imported images wait, so the import row is there. With only other items waiting there is no notice: they are still read. It is not shown where the USE-38 notice isn't: while loading, in the empty state, in "Couldn't load your items" and in "This tab is out of date". Layout and place: the USE-38 [Notice layout](#notice-layout).

| Element | Text |
|---|---|
| Line 1 | Reading imported images is paused until 1:00 tomorrow at the latest |
| Line 2 | Imported images are read up to 80% of your daily AI limit, so what you save is still read. Today's AI use: $0.24 of your $0.30. The pause can end sooner if this Tuckaway's limit is raised. They're read after that, with nothing for you to do. |

- The time, the server's render and the amounts are as in state 7 above.
- When the time passes with home open, the notice goes and the import row's spinner comes back, with no announcement, as in USE-38.
- The notice has no estimate: the import row has it.

### 11 and 12. Home, the import row

| Part | Spec |
|---|---|
| Line 2's icon | The still clock while `paused` is `"imports"`, `"user"`, `"off"` or `"credit"`. Otherwise the spinner (the clock with "reduce motion"), as today |
| Every other pending row | Under `"imports"`, its spinner, as with no pause. Under `"user"`, `"off"` and `"credit"`, the still clock, as in USE-38 |
| Line 3 (new) | Shown when there is an estimate for the row's waiting count. 4px below line 2, from the left edge of the text (under line 2's icon), `meta`, `muted`, no icon, and no full stop, like the row's other lines: "The rest may take about 2 days" (for one day, "The rest may take about a day") |
| Accessible name | Unchanged: line 1. Lines 2 and 3 are read after it |
| Height | One more line, about 22px at the default text size |

### Words that are always true

| Words | Why they stay true |
|---|---|
| "may take about 2 days", "may take several days" | An estimate, said as one. It names no date and no end time, so an estimate that is off, a limit or price changed during the day, or other saves using the room cannot turn it into a broken promise. It is worked out again on every view and check |
| "Imported images are read up to 80% of your daily AI limit" | The rule itself. "Up to": imports get what other saves leave under 80%, which can be nothing |
| "what you save is still read", "what you save meanwhile is still read" | Other saves keep the whole limit. While the `"imports"` notice shows, today's use is under 100%; at 100% the `"user"` notice replaces it |
| "paused until 1:00 tomorrow at the latest" | 1:00 is the end of the limit's day (00:00 UTC) in the browser's time. Today's use cannot go down before then, so under the current limit and prices the pause cannot last longer. It can end sooner if the limit is raised or a price is lowered, at the next worker run after that (USE-69). Home doesn't check again by itself, so "at the latest" keeps the line true when it is read after the pause has ended. It says when the pause ends at the latest. It never says when reading starts, which is at the first worker run after the pause, or when reading ends |
| "The pause can end sooner if this Tuckaway's limit is raised" | "Can", not "will": a raise that still leaves today's use at the limit ends nothing. "This Tuckaway's limit", because whoever runs the deployment sets it, and no screen has a control for it. Lower prices can end the pause too. They are not named, because the notice never talks about prices |
| "are read after that by themselves", "They're read after that, with nothing for you to do" | After the pause, with no action from anyone. No time and no pace is promised |
| "It goes on by itself after the upload" | Reading runs in the background whether the page is open or not |

### Phone, desktop, dark, 320px and 200% text

- **Phone, 375px and 390px.** The note before starting takes three or four lines, and "Import 400 images" follows it directly, in the lower half of the screen for one hand; at 390 by 844 the note and both buttons are on screen together once images are chosen. Home's notice line 1 takes two lines, and the import row's line 3 one line.
- **Desktop.** The 640px column. The buttons sit side by side, and the note keeps the column's width. Home's notice lines up with "Recent", 12px inside the column.
- **320px.** Everything wraps under its own indent. Icons keep their size (16px in notes and rows, 20px in the notice) and stay top-aligned with the first line. Nothing scrolls sideways. Line 1 of home's notice takes two or three lines.
- **200% text.** Notes, notices and row lines grow and wrap, and the icons keep their size. At 320px and 200%, home's notice is about 21 lines (about 17 before USE-69 added its sentence). With only the text doubled, it is about 17 (before, 13). Measured in Chrome in the USE-69 design review, with the column set to 320px and the root font size doubled, which doubles the padding too. That is accepted, as the USE-38 notice's height was: it shows only while imported images wait at 80%, and it is the one place that says why the import row waits.
- **Dark theme.** Tokens only. Stitch: Home - Imports paused, dark.

### Accessibility

- **Contrast.** `muted` on `background` is 5.6 to 1 light and 6.9 dark; `pending` is 6.7 and 9.3. On the import row's hover fill (`sunken`), `muted` is 5.1 and 5.5, and `pending` 6.1 and 7.5.
- **Nothing by colour alone.** The pause-circle, the clock and the crossed eye always come with words.
- **No new controls**, so no new touch targets and nothing new to focus. Focus moves exactly as today.
- **No new motion.** Under any pause the still clock stands in for a spinner that has stopped.
- **Not live:** the notes, the notices, the estimate line and line 3. The one announcement is in state 9.
- **The Import button's description** is the note (states 1 to 4).

### Do not approximate

- Estimates only as "about a day", "about 2 days" or "several days", always after "may". Never a date, a weekday or a clock time for when reading ends, never a countdown, and never a pace such as "150 a day".
- A no-break space between the number and "days".
- The only clock time is the latest the pause can end, worked out as for the USE-38 notice and always followed by "at the latest". Never "midnight" or "UTC", and never a time drawn on the server.
- No price, token count or cost of an image. Amounts only in the notice: "Today's AI use: $0.24 of your $0.30."
- No `danger`, error icon or warning triangle, and no "failed", "stopped", "error" or "limit reached", in any of these states.
- Under `"imports"`, only the import row's icon becomes the clock, and home's notice shows only while imported images wait.
- The order is `"off"`, `"credit"`, `"user"`, `"imports"`.
- The note before starting never blocks, asks or changes the Import button.
- "Large" is 150, counted as in [The estimate](#the-estimate), and applies only when the status could not be read.
- While uploading, the note is the one shown at the start, word for word.

### For the developer and the architect (USE-56)

- **The Reading block's count.** Its estimate counts every imported image still waiting, since earlier imports are read first. The import check's reply counts this import only, so it must also carry the account's waiting imported images (the `waiting` of `import_backlog`) next to `importPace`. Confirmed in the plan's Revision 2: `importsWaiting` sits at the top level of the check's reply, beside `pending` and `budget`.
- **The words** go in `src/lib/budget/notice.ts`, beside the USE-38 words: the `"imports"` case of `noticeText`, `backlogNote` and `pauseAnnouncement`, the estimate added to the `"user"` case on the import page, and the note before starting, the estimate line and the row's line 3.
- **"Large"** is decided by `budget` being null, not by `importPace` being null (states 1 to 4).

### Not designed in this issue

- **The item page** of an imported image that waits. It says "Reading this image…", as under USE-38.
- **Settings** shows nothing new: its "Import" section is unchanged.

### Decided by the owner (USE-56)

- The plan's three questions, decided on 7 December 2026 as recommended: decision 87, the estimate's basis; decision 88, held imports keep their place and are checked again by every run; decision 89, the remaining risks in threats 105, 110, 171 and 172 are accepted.

### Awaiting the owner's decision (USE-56)

- The word "limit" for "ceiling" (the open point under USE-38) applies to these words too.

### Built in USE-56

Built to this section. These are the places where the build settles something the section left open. Each needs the designer's review.

- **Home's import row estimate comes from the counts home loaded with, or was last shown again with (USE-154).** The row does not refresh on its own, so neither does line 3; a "Show more" reply's status does not replace the pace it was drawn from.
- **The Reading block's estimate starts with the first check.** The count it needs (`importsWaiting`) comes only in a check's reply, so in the moment between Finished and that reply there is no estimate line.
- **While uploading, the note goes if the setting stops the batch's analysis** (USE-54). The stopped note then says nothing more is read, and a note about days of reading would contradict it.
- **A batch the server made "don't analyze" when it started** carries no note into the upload, whatever the switch showed.
- **Continue's count** is the images uploaded when Import is pressed: those to import, plus "the 12 that weren't in it" when that switch is on and they fit.
- **Whole images, rounded up.** A day's 80% and today's room are counted in whole images, each rounded up, because the worker lets through the last image that starts under the line (threat 110). So the estimate can be short by that one image a day, which "about" covers.

## Delete an item (USE-45)

The owner deletes one saved item from its item page, or from its row on home or in search results (USE-214, see [Delete from a row (USE-214)](#delete-from-a-row-use-214)), after one confirmation. The item, its stored file, the owner's note, and everything made from it (summary, tags, read text, search data, any waiting job) go. There is no undo and no trash; both are out of scope in USE-45. The architect's plan for the mechanics is in USE-45; this section covers what the screens show and say, and names the places where it depends on that plan.

Stitch: Item - Link, ready, Delete at the end; Item - Delete confirm; Item - Delete failed; Item - Delete confirm, pending, dark; Home - After delete; Home - Row delete button (variant, not taken). All phone width. The other states are in the tables below, in words. Deleting from a row (USE-214) has no Stitch render; the screenshots of its mock are on USE-214.

### Where Delete lives

| Variant | What shows | Verdict |
|---|---|---|
| A. End of the item page | One "Delete item" button, the last thing on the page, after a hairline. Stitch: Item - Link, ready, Delete at the end | **Taken** (designer's recommendation). The owner sees what they are deleting before they delete it. Failed and pending items are reached here anyway. It sits far from "Open link", "Try again" and "Check now", so a thumb going for those cannot land on it |
| B. A button on every home and search row | A 44px trash icon on the right of each row. Stitch: Home - Row delete button (variant, not taken) | Not taken. A row is one link (USE-32); a second target in it breaks that, puts a destructive control next to the thing people tap most, adds a red icon to every row of a calm list, and at 320px or 200% text takes width from the title. It also takes the thumbnail's place |
| C. Swipe a row | Swipe a row toward its start (left) to reveal a red Delete over its end | **Taken in USE-214** by the owner's decision of 21 December 2026, after this section first turned it down as hidden, easy to trigger while scrolling one-handed, and needing a second way in for keyboards and screen readers. [Delete from a row (USE-214)](#delete-from-a-row-use-214) answers each: the swipe only reveals and the confirmation comes before any delete, a swipe starts only on a clearly sideways movement, and the same Delete follows each row's link for keyboards, screen readers and switches |
| D. A "more" menu in the item page's top bar | A menu beside "Back" holding Delete | Not taken. A menu with one entry hides its only action, and the top bar's right side is "Back" on every page but home |

Deleting several items at once is out of scope. If it comes, a selection mode on home is the place for it, not a control on every row.

### The Delete control

After the last block of a loaded item page (the read text and its "Show all", the not-analyzed line, or whatever block is last for that kind and status): a 1px `border` hairline with 20px above and below, then the button. 40px plus the safe area below it.

| Part | Spec |
|---|---|
| Component | **Button, outlined danger** (new, see [Components](#components)) |
| Label | "Delete item", with a 20px trash icon before it |
| Size | 48px tall, as wide as its label plus 16px side padding, left aligned, at every width |
| Shown | In every state of a loaded item: ready, pending, failed, not analyzed, and an image whose picture could not be shown |
| Not shown | Loading, Could not load, Not found, Tab out of date. No control that cannot work is shown |
| Tab order | Last on the page, after each "Show all" |

There is no visible heading over it. Its accessible name is its visible text, "Delete item", which is unique on the page.

### Confirm, not undo

One confirmation, as the issue asks. Undo was not taken: it would keep the item for some seconds after the screen said it was gone, which the issue rules out ("nothing of it is left"), and a private screenshot deleted by mistake is better caught before than after. The confirmation is the revoke confirmation's pattern: the Sheet as an alert dialog, focus starting on "Cancel".

### The confirmation

Stitch: Item - Delete confirm (focus on "Cancel"). From 768px it is the 480px dialog, as every sheet is.

Contents, top to bottom:

| Element | Measurement and style |
|---|---|
| Header row | Heading on the left, close button on the right |
| Item title | 12px below. `title` (Newsreader 17px, weight 500), `foreground`, at most two lines then an ellipsis. The same title as the page's `h1`, with the same fallbacks (the host for a link, "Note", "Image"). Opened from a row (USE-214), the row's own title instead, as the row shows it. A text node only, with its own reading direction |
| Paragraph | 8px below. `body-sm`, `muted`. By kind, below |
| Pending line | Only while the item is pending. 8px below. 16px clock icon (never spinning), `meta`, `muted` |
| Provider line | Only for an item not marked "don't analyze". 8px below. 16px info icon, `meta`, `muted`. See [Decisions](#decisions-use-45) |
| Error area | Empty until a failure. 24px below the last line, then 12px above the danger button. Error icon and the message in `label`, `danger`. An alert region |
| Danger button | 24px below the last line (or 12px below the error). **Button, danger**, full width |
| Outlined button | 12px below. 48px tall, full width |

| Element | Text |
|---|---|
| Heading | Delete this item? |
| Paragraph, link | The link, your note, and any summary, tags and page text are deleted from Tuckaway. This can't be undone. |
| Paragraph, image | The image file, your note, and any summary, tags and text read from it are deleted from Tuckaway. This can't be undone. |
| Paragraph, note | The note and any summary and tags are deleted from Tuckaway. This can't be undone. |
| Pending line | It's still being read. Reading stops, and nothing from it is kept. |
| Provider line | If it was sent to an AI provider to be read, that provider's copy isn't deleted. |
| Danger button | Delete |
| Danger button while working | Deleting… |
| Outlined button | Cancel |
| Close button, accessible name | Close |

- **"any"** keeps one sentence true for every status: a failed or pending item has no summary yet, and a "don't analyze" item never will.
- **The item's title is in the sheet** because on a phone the sheet covers the page, and the owner should see which item they are about to delete. It is not part of the dialog's description, so it is not read out on opening; a screen reader user reaches it by moving to it.
- "Cancel", the close button, Escape and a tap on the scrim close the sheet and change nothing.
- While the button reads "Deleting…", both buttons are `aria-disabled` and the sheet cannot be closed by any means. Stitch: Item - Delete confirm, pending, dark.

### Answers

| Answer | What shows |
|---|---|
| Deleted | The sheet closes and the page is left. See [After deleting](#after-deleting) |
| Not found: already deleted, in another tab or on another device | The same as Deleted. What the owner asked for is true, and the issue gives one "not found" answer for every reason |
| No usable answer | Sheet stays. Error area: "Couldn't delete this item. It is still saved. Check your connection and try again." The button reads "Delete" again. Stitch: Item - Delete failed |
| A server error (5xx) | Sheet stays. "Couldn't delete this item. It is still saved. Something went wrong on our side. Try again." |
| Signed out | Sheet stays. Error area: "You've been signed out, so this item wasn't deleted. Sign in again to continue." with the text button "Sign in again" directly below the message, as elsewhere |
| Tab out of date (signed in to another account meanwhile) | Home's out-of-date notice replaces everything below the top bar, and the sheet goes with it. Its paragraph gains a second sentence: "This item wasn't deleted." |

- **"It is still saved."** is in every failure, as "It is still active." is in a failed revoke: someone deleting something they regret saving must not believe it went.
- **The page never shows a half-deleted item.** The owner sees Deleted or a failure that says it is still saved. The architect's plan removes the file first and the item second; a storage failure, or a file still present when the item is deleted (`file_present`), is a 500 and leaves the item in place, so "It is still saved." is true. It shows the server-error text.
- **Not found must never stand for another account.** The delete request carries the account the page was drawn for (`X-Tuckaway-Account`, as the architect's plan has it), and an account change is answered as "out of date" before anything is looked up. Otherwise a tab now signed in as someone else would get "not found" for the first account's item and show "Deleted" while the item is still there.

### After deleting

- **From a row** (USE-214), the page is not left: see [After deleting from a row](#after-deleting-from-a-row). The deleted line and the search count are as below.
- **Leaving the item page.** When the owner came from home or from search in this visit, the page goes one step back in history, exactly as "Back" does, and home shows what it showed before, without the deleted row: the same loaded pages, query and scroll position, with nothing fetched again. When the page was opened directly (a new tab, a reload, a link), it replaces its own history entry with home, so the browser's Back does not land on the deleted address. In the first case the deleted address stays as a Forward step, and going Forward shows "Page not found", as the issue asks.
- **The deleted line on home.** Stitch: Home - After delete. 12px below the search box; the section label keeps its own 16px top space below it: 16px check-circle icon, 8px gap, "Item deleted." in `label` weight 500, `foreground`. Not a toast: no box, no close button, and it does not fade. It goes when the owner types in the search box, saves, presses "Show more", or leaves home. On the empty state (the last item was deleted) it sits 24px below the top bar, above the guide's "Save your first item" (USE-107), with the empty state's 24px side margins.
- **Search results.** The deleted row is removed from the results and the count line drops by one ("3 matches" becomes "2 matches") without searching again. If it was the only match, the "No matches" state shows. The deleted line sits under the search box as above.
- **Home's import row** is not refreshed by a delete, as it is not refreshed by anything else; its count is right at the next load.
- **Other tabs** that show the item keep showing it until they are reloaded or a press reaches the server; a press there that is answered "not found" shows "Page not found". A row for it on another tab's home opens "Page not found". Live updates are not designed.

### Deleting while something else is happening

| Situation | What happens |
|---|---|
| Pending: the item is still being read | Delete works the same. The confirmation shows the pending line. Whatever the worker finds afterwards is not kept (threat 92 and the architect's lock order) |
| "Check now" ("Checking…"), "Try again" ("Starting…") or "Show all" ("Loading…") is still waiting | "Delete item" still opens the confirmation. Once deleted, the page is left and late answers to those presses are ignored |
| Failed, including "This can't be read, and trying again won't help." | Delete works the same. It is the way out for an item that can never be read |
| Saved with "don't analyze" | Delete works the same; the provider line is not shown, because nothing was sent |
| An image whose file is missing, or whose picture could not be shown | Delete works the same, with the same words. "The image file … deleted" is true either way |
| An image still uploading | Its row is not a link, has no Delete and has no item page yet, so it cannot be deleted until it is pending |
| An imported image while its import is running on this device | Delete works the same from its item page. On the import page "Saved" still counts it, because it was saved. "Choose the same images" later skips it as already saved, since the device's record says so; the owner who wants it back saves it on its own. The Reading counts and "All 388 are read" count the import's items that still exist, since the server's check counts live items (architect's plan) |
| Home's import row | Not an item, so it has no delete. Deleting a whole import is deleting many items at once, out of scope |
| Offline | No offline state is designed yet. Pressing "Delete" offline gives the "check your connection" failure |

### A save refused because its id was deleted

The architect's plan keeps a content-free record of each deleted id, so a replayed save with that id (the add sheet trying again, a share saved again, an import resumed, a token client) is refused with 409 `id_conflict` instead of bringing the item back. The existing wording already fits and nothing new is written:

| Where | What shows |
|---|---|
| Add sheet | "Couldn't save this." (the `id_conflict` rule under [Built in USE-18](#built-in-use-18)) |
| Share landing | "This can't be saved" / "Tuckaway refused it, and trying again won't help." (refused, other 4xx) |
| Import | The file is listed under "Can't be imported" with "Couldn't be saved", and is not retried |

None of these says the item was deleted: the same answer is given for an id used by another account, so it reveals nothing.

### Focus and announcements

- **Opening.** Focus goes to "Cancel". The dialog is named by its heading and described by its paragraph, then the pending line and the provider line when shown. The item's title is not in the description.
- **Closing without deleting.** Focus returns to "Delete item", or to the row's Delete when the sheet was opened from a row (USE-214).
- **Deleting.** Focus stays on the danger button, which reads "Deleting…" and is `aria-disabled`.
- **Failure or signed out.** The message is announced from the alert region. Focus stays on the danger button, which reads "Delete" again. If the message pushes the button out of view (large text), the sheet scrolls so the button is in view.
- **Deleted, back to home or search in this visit.** Focus goes to the row that took the deleted row's place; if it was the last row, to the row above; if none is left, to the empty state's heading or the "No matches" line (tabindex -1, no visible outline). "Item deleted." is announced once from a polite status region.
- **Deleted, page opened directly.** Home loads fresh and focus goes to the deleted line (tabindex -1, no visible outline), which is read. It is not also announced, so it is heard once.
- **Deleted from a row** (USE-214). The page stays. Focus and "Item deleted." are as for "Deleted, back to home or search in this visit" above.
- **Never in an announcement or an attribute:** the item's title, its address, its note or anything else saved.

### Phone, desktop, 320px, 200% text and dark theme

- **Phone.** "Delete item" is reached by scrolling to the end of the page; with long text collapsed at 1,200 characters, the page stays a few screens long. The confirmation's buttons are in the lower half of the screen, in thumb reach.
- **Desktop.** From 768px the page is the 640px column; "Delete item" stays as wide as its label. The confirmation is the 480px dialog, 12px radius, 24px padding, buttons full width inside it, fading in as it rises 8px (moment 4), with a 1px `border` on all sides, as the other dialogs are built.
- **320px.** The title in the sheet wraps to two lines then ends with an ellipsis; long words break. Nothing scrolls sideways.
- **200% text.** The button and every line of the sheet grow; icons keep their size and align with the first line. When the sheet is taller than the screen less 24px, the whole sheet scrolls inside its frame, header row included, as every other sheet does, and focus on "Cancel" scrolls it into view. Buttons never clip their labels.
- **Dark theme.** Tokens only. Stitch: Item - Delete confirm, pending, dark (the first dark render in the project). The danger button is `#F2A69E` with a `#1A1714` label, 9.1 to 1. "Delete item" is `#F2A69E` on `#1A1714`, 9.1 to 1. Its border `#8C8275` is 4.7 to 1.
- **Not by colour alone.** "Delete item" has a trash icon and the word; failures have an error icon and words; the deleted line has a check icon and words.

### Do not approximate

- On the item page, "Delete item" is last on the page. On home and in search results, a row's Delete shows only when it is revealed: by a swipe, by keyboard focus, or on desktop by the pointer over the row (USE-214). Never in a menu, and never shown on every row at once.
- One confirmation, focus starting on "Cancel". No undo, no toast, nothing that fades.
- The paragraph says "This can't be undone." Every failure says "It is still saved."
- The item's title in the sheet is a text node, not in the dialog's description, an attribute or an announcement.
- "Already gone" looks like Deleted. An account change never looks like Deleted.
- After a delete on a page opened directly, the browser's Back does not return to the deleted address.
- Busy states are `aria-disabled`, keep focus, and the sheet cannot be closed while "Deleting…" shows.

### Decisions (USE-45)

- **The provider line** ("If it was sent to an AI provider to be read, that provider's copy isn't deleted.") is the designer's recommendation and stays, decided by the owner on 6 December 2026. It is true (threat 27) and belongs to "private by default, and visibly so", but it adds a line to every confirmation, and the right words depend on what the chosen provider keeps.
- **Backups.** The owner decided on 6 December 2026 that the confirmation mentions backups once they exist. Built in USE-47 (threats 26 and 144): while the deployment keeps backups, that is while `BACKUP_B2_BUCKET` and `BACKUP_AGE_RECIPIENT` are both set (`backupsKept()`, `src/lib/backups-kept.ts`, read by the item page on the server), each of the three paragraphs adds "Copies in backups are deleted within 35 days." before "This can't be undone." (`DELETE_BACKUPS_SENTENCE`, `src/app/(app)/items/[id]/delete-item.tsx`). A deployment with no backups says nothing about them, which is then true. **The words are approved.** They are the architect's plan's (USE-47, section 10). The designer's text for USE-47 (comment 266042b8) keeps them as they are, and the owner approved that text word for word on 20 December 2026 (question 159, comment 7abee168), with the privacy policy's version (B), which says the backups are running and replaces (A) on the day the first backup succeeds. (A), which says they are being set up, was approved on 18 December 2026 and published that day (USE-176, tuckaway-site#7).
- **Deleted imported images and "Choose the same images".** They are skipped as already saved. The alternative, importing them again, would bring back what the owner just deleted. Designer's recommendation: skip; decided by the owner on 6 December 2026.
- **Row delete (variant B)** is not taken. The owner may want it with a later selection mode. **Swipe (variant C)** was taken by the owner on 21 December 2026, with a way in without swiping (USE-214).

### Built in USE-45

Built as specified above, with these notes for review:

- **Components.** "Delete item" is the Button component's new `outlined-danger` variant, and the confirming button its new `danger` variant (`src/components/button.tsx`); the revoke sheet keeps its own copy of the danger style for now. The trash icon is new in `src/components/icons.tsx`. The sheet is in `src/app/(app)/items/[id]/delete-item.tsx`, a native `<dialog>` with `role="alertdialog"`, like the revoke sheet, with ids from `useId` because the router keeps left pages in the document.
- **What is described.** The dialog is described by the paragraph, then the pending line and the provider line when they show. The title is a `<bdi>` in a paragraph with no id.
- **Bottom space.** The item page's column keeps its existing 64px bottom padding below "Delete item" instead of 40px plus the safe area.
- **Deleted rows** are left out when home and search draw their rows; the rows held in memory keep the deleted one, with its picture's address, until home reads its rows again, because its place is what focus goes back to. The count line counts what is drawn; results whose only match was deleted show "No matches", whose heading takes the focus.
- **"Item deleted."** is one component for home's list, search results and the empty state. On the empty state it sits above the empty state's own 120px top space, not in place of it. It is cleared when home is left, by the list component that stays mounted, not when the line itself unmounts: QA found that deleting the last item swapped the list for the empty state as home was shown again and the line was lost (fixed in round 1).
- **A delete that half finished.** If storage removes an image's file after the route has stopped waiting, the page has already said "Couldn't delete this item. It is still saved. Something went wrong on our side. Try again." The item is still there, without its picture: its page shows the existing "Couldn't show this image." state, and "Delete item" finishes the delete. "It is still saved." stays true of the item; it is not true of the picture. No new state was designed for this.
- **Forward to a deleted item** shows "Page not found": the item page the router kept is replaced by it when shown again.
- **Checked in a browser** in QA and in design review (PR 44, head e2b5228): every status, every kind of sheet, every answer, and home after a delete from home, from search and opened directly, at 375px, 320px, 200% text and 1280px, in light and dark, by keyboard.
- **Decided by the owner on 6 December 2026** as above: the provider line (built as recommended) and "Choose the same images" skipping deleted imported images (unchanged behaviour: the device's record says they were saved).

## Delete from a row (USE-214)

Designed on 21 December 2026 against main at `acbd7e5`, for the owner's decision of 21 December 2026: swiping a row on home or in search results reveals a red "Delete", which opens the item page's one confirmation; people who can't swipe get another way in; there is no undo and no trash, and the item page keeps "Delete item". No Stitch render: the screenshots on USE-214 are of a mock built from the row's own classes and the app's tokens. Copy in quotes and tables is exact. [Delete an item (USE-45)](#delete-an-item-use-45) still holds for the confirmation, its answers and its busy state; this section says what differs when the confirmation is opened from a row.

### Decisions (USE-214)

- **Every row that is a link to its item has one Delete,** right after the row's link in the reading and focus order: on home, under "Saved in this visit", in search results, and for an item that can't be shown. The row is still one link that opens the item (USE-32). The Delete is a button beside the link, never inside it.
- **It shows only when revealed.** On a touch screen, by a swipe toward the row's start, or by keyboard focus. With a mouse or trackpad, while the pointer is over the row, or by keyboard focus. It is never shown on every row at once: variant B in [Where Delete lives](#where-delete-lives) stays not taken.
- **On a touch screen the Delete comes in over the row's end.** The row's content and its link stay where they are, so the start of the title and the metadata, which say which item it is, stay readable. The thumbnail is covered.
- **Nothing is deleted from the row.** The row's Delete opens the confirmation, which starts on "Cancel". There is no full swipe that deletes, no undo, no toast and no trash.

The way in without swiping:

| Variant | What it is | Verdict |
|---|---|---|
| A. A Delete after each row's link | The row's own Delete, hidden until revealed. Reached by Tab, by TalkBack's next item and by Switch Access's scan, and shown on desktop while the pointer is over the row | **Taken** (designer's recommendation). One control for every way in, in the place the swipe shows it, read right after the item it deletes. It costs one more Tab stop and one more TalkBack step per row |
| B. A long-press menu | Press and hold a row for a menu holding Delete | Not taken. In Chrome and the installed app a long press on a link opens Chrome's own link menu, and replacing it would take that menu from every row. TalkBack's double tap and hold is not reliably passed to a page as a long press. A keyboard has no long press, and on desktop it would mean replacing the right-click menu and its "Open in new tab". Nothing shows that it is there |
| C. A "more" button on every row | A second visible target on every row, opening a menu | Not taken. It is a control on every row all the time, which USE-45's variant B and USE-214 rule out |
| D. The Delete key on a focused row | A key that opens the confirmation | Not taken. Sighted keyboard users can't see it exists, and it does nothing for TalkBack or switches |

How the Delete is revealed on a touch screen:

| Variant | Verdict |
|---|---|
| A. The Delete comes in over the row's end | **Taken.** The title's start stays readable and the link does not move |
| B. The row slides toward its start and uncovers a Delete beneath it | Not taken. The start of the title, which says which item it is, slides off the screen |
| C. A Delete at the row's start, revealed by a swipe toward the end | Not taken. The end is where the right thumb rests, and a swipe toward the start is the usual way to reveal a row's action. Android's Back is at both edges either way |

### The swipe (touch screens)

Everything that is not a mouse or trackpad (`(hover: hover) and (pointer: fine)`) counts as a touch screen, as the owner's Android phone is. The swipe answers a touch or a pen, never a mouse.

| Moment | What happens |
|---|---|
| A touch starts within 24px of the screen's left or right edge | Never a row swipe. On a phone with gesture navigation it is Android's Back |
| A touch starts within 150ms after the page last scrolled | It only stops the list. It never becomes a swipe |
| The first 10px of movement | Decide the touch, once: a swipe when the movement so far is toward the row's start (left) and at least twice as far sideways as up or down. Anything else is a scroll or nothing, and the row does not move again during that touch |
| Swiping | The Delete comes in from the row's end edge, its leading edge under the finger, over the row's end. It stops at its full width: no further travel and no full-swipe action. The row's pressed fill goes |
| Let go with at least half of the Delete showing | The row opens: the Delete settles at its full width |
| Let go with less than half showing | The row closes: the Delete slides back out. A row is never left half open |
| A flick | Let go while moving at 0.5px per millisecond or faster, over the last 100ms: toward the start opens the row and toward the end closes it, however much shows |
| Settling | 150ms, ease-out, until USE-318 makes it 180ms `ease-arrive` (look A's moment 13). With reduced motion, at once |
| A second finger, or the system takes the touch | The swipe ends and the row closes |
| A touch that became a swipe | Never opens the item, even if it ends where it started |
| A tap (under 10px of movement) | Opens the item, as today |
| A long press | Whatever it does on any link today. Not a way in |

An open row is swiped closed the same way, toward its end.

### An open row

- **One at a time.** A swipe on another row closes the open one at once.
- **What closes it,** with the 150ms slide (at once with reduced motion):
  - a swipe toward the row's end, by the half-way and flick rules above;
  - a tap anywhere except its Delete. A tap on a row, the open one included, only closes it. A tap on another control (the search box, "Show more", "Settings", the wordmark) closes it and also does what that control does;
  - the page scrolling;
  - a search settling, home reading its list again, leaving home, or the page being hidden.
- **Redraws keep it open,** such as the times updating twice a minute.
- **Delete** opens the confirmation. The row stays open behind the scrim, so the owner sees which row the sheet is about, and closes when the sheet closes.
- **The floating Save button is not shown while any part of a row's Delete shows:** while a row is being swiped or is open, and on a touch screen while a Delete has keyboard focus. So it never covers the Delete. It comes back when the row closes. Both happen at once.
- **Android's Back** does what it does today. When home is shown again, no row is open.

### The Delete on a touch screen

| Part | Spec |
|---|---|
| Place | The row's end edge (right), the full height of the row above its hairline. Square corners, no shadow |
| Width | Its label plus 16px (1rem) on each side, and at least 88px. The label never wraps. Measured: 88px at the default text size, 150px at 200% |
| Content | 20px trash icon above "Delete", 4px apart, centred both ways |
| Type | `label` (14px), weight 500 |
| Colours | Fill `danger`. Icon and label `background`: 6.85 to 1 in light (`#FAF7F2` on `#A3271F`), 9.11 to 1 in dark (`#1A1714` on `#F2A69E`) |
| Pressed | The fill is 88% `danger` mixed with 12% `foreground`, as **Button, danger** has it: the label is then 7.75 and 9.67 to 1. It shows at once and goes at release. The Delete doesn't shrink as a button does (look A's moment 3): it is the row's own end, and a row doesn't move when pressed (moment 2) |
| Keyboard focus | A 2px `background` outline, 4px inside its edges: 6.85 and 9.11 to 1 against the fill. The usual `accent` ring can't be seen on red (1.0 to 1) |
| Closed | It stays at its place at the row's end, under the row's content, so a screen reader or a switch finds it there. It comes in over the content as the row opens |
| Target | At least 88 by 64px |

### The Delete with a mouse or trackpad

For a device whose main pointer is fine and can hover (`(hover: hover) and (pointer: fine)`), as in a desktop browser.

| Part | Spec |
|---|---|
| Place | The row's last part: 12px after the thumbnail, or after the text of a note, with the row's usual end padding after it. The space is kept on every row, shown or not, so nothing moves when it shows. A row with no Delete (an image still uploading, the import row) ends with the same 56px, left empty, so every thumbnail in the list lines up and an uploaded image's thumbnail stays put when its row turns pending |
| Size | 44 by 44px, 6px radius, in px: it does not grow with the text size |
| Shown | While the pointer is over the row, or while it has keyboard focus. Otherwise it is transparent, but still in the focus order and read by screen readers. It shows and goes at once |
| Look | 20px trash icon in `muted`, no fill: 5.08 to 1 on the row's `sunken` hover fill in light, 5.53 in dark. With the pointer on it, and pressed, the icon is `danger`: 6.22 and 7.35 to 1. It doesn't shrink when pressed (moment 3): at 44px a 98% shrink is under a pixel, and the dialog opens at the click |
| Keyboard focus | The usual 2px `accent` outline with a 2px offset |
| No swipe | A drag with a mouse drags the link, as today |

### Keyboard, screen readers and switches

- **Order.** Each row is its link, then its Delete. Tab goes from a row's link to its Delete, then to the next row's link.
- **Keyboard on a touch screen.** While the Delete has keyboard focus the row is open, at once and without the slide, and the Delete shows its focus ring. When focus leaves it, the row closes. Enter or Space opens the confirmation.
- **Keyboard with a mouse device.** The icon shows, with its ring, while it has focus.
- **Name.** "Delete" followed by the row's title, made of text inside the button: one visually hidden piece of text holds "Delete" and the title, as "Remove baking" is built on the edit sheet, and the "Delete" shown on a touch screen is hidden from screen readers, so the word is read once. For example "Delete Train times from the station board". For an item that can't be shown, "Delete This item can't be shown". Never an `aria-label`, a `title` or a description holding the title. The icon is hidden from screen readers.
- **TalkBack.** Sideways swipes are TalkBack's own gestures, so the row's swipe does nothing. Moving to the next item after a row's link and metadata reaches its Delete, read as "Delete Train times from the station board, button", and a double tap opens the confirmation. If Chrome gives the Delete the page's focus as TalkBack reaches it, the row opens as it does for a keyboard; if not, TalkBack's own outline marks the row's end. Either way the name says which item it deletes.
- **Switch Access.** The Delete is scanned after its row, at the row's end. Selecting it opens the confirmation, which shows the item's title. Switch Access's own swipe also opens the row.
- **Nothing is announced** when a row opens or closes.
- **Without swiping or assistive technology,** "Delete item" at the end of the item page is unchanged, one tap on the row away.

### The confirmation from a row

- **The item page's confirmation, unchanged:** the same heading, the paragraph by kind (with "Copies in backups are deleted within 35 days." while backups are kept), the pending line while the row is pending, the provider line unless the item was saved with "don't analyze", the buttons, the answers and the busy rules. Focus starts on "Cancel". From 768px it is the 480px dialog.
- **Its title line is the row's own title,** as the row shows it, so it matches what was swiped. For a link or a note saved without a title, that is the address or the note's first words, where the item page's sheet shows the host or "Note". For an item that can't be shown, it is "This item can't be shown", as [This item can't be read (USE-136)](#this-item-cant-be-read-use-136) has it.
- **Its lines are fixed when it opens,** from what the row knew then.
- **Back** closes it as Escape does, where Chrome passes Back to an open sheet. Nothing is deleted either way.

### Focus and announcements (USE-214)

| Moment | Focus | Announced |
|---|---|---|
| The row's Delete is pressed | "Cancel" | The sheet's name and description, as on the item page |
| Closed without deleting: "Cancel", "Close", Escape, a tap on the scrim, Back | The row's Delete. The row closes; with a keyboard it shows open again, because its Delete has keyboard focus | Nothing |
| Deleted | The link of the row now in its place; if it was the last row, the row above; if none is left, the empty state's heading or the "No matches" heading (tabindex -1, no visible outline) | "Item deleted." once, from the polite status region, also when the line already shows from an earlier delete. Nothing else: in search results, search's own status region is emptied, which is not read out, so it never holds a count the count line no longer shows; with more than 50 matched it keeps its words |
| A failure, or signed out | Stays on the sheet's "Delete", as on the item page | The message, from the sheet's alert region |
| Tab out of date | Home's out-of-date notice, with "This item wasn't deleted." | As today |
| The row left the screen while the sheet was open (a search settled behind it) | Home's heading "Saved items", as for any control that had focus and is gone (USE-188): hidden from view, focused by script only, with no outline, and the page doesn't move | After a delete, "Item deleted." |

Never in an announcement or an attribute: the item's title, its address, its note or anything else saved.

### After deleting from a row

- The sheet closes, sliding out as every sheet does (USE-332), and the row is gone at once: no navigation, no reload, no scroll, and no animation of the row. The rows below move up into its place. The list keeps its loaded pages, its query and its scroll position, and nothing is fetched again.
- **Home:** "Item deleted." shows 12px below the search box and goes by the rules in [After deleting](#after-deleting). With the last item gone, the guide's empty state shows with the line above it.
- **Search results:** the count drops by one ("3 matches" becomes "2 matches") without searching again; with no match left, "No matches" shows. The same line shows under the search box.
- **History** is not changed. Back goes where it went before.
- The import row is not refreshed and other tabs are not told, as after any delete.

### Rows with no Delete

| Row | Why |
|---|---|
| An image still uploading | Not a link and not saved yet. Its row gains the Delete when it turns pending |
| Home's import row, which folds the pending imported images into one row | Not an item. Deleting a whole import is deleting many items at once, which is out of scope |
| The skeleton while home loads, notices, the guide's rows, "Show more" and section labels | Not items |

Every other row has it: ready, pending, failed, not analyzed, an image whose picture is on hold, an item that can't be shown, a row saved in this visit, and the row home keeps on the Back from an item (USE-161).

### Lists that load or move

| Situation | What happens |
|---|---|
| Home is loading | No rows to swipe |
| A row is being swiped or is open when home reads its list again or a search settles | The swipe ends and the row closes, at once. Nothing is deleted |
| "Searching…" with the last results still on screen | Those rows can be swiped and deleted: each is a real item. If the results change behind an open confirmation, it stays open, and focus then goes as the table above says |
| "Show more" is loading | The rows above can be swiped. New rows arrive below and move nothing |
| The list is still moving after a flick | A touch only stops it (the 150ms rule) |

### Right to left

- The app's pages are left to right (`lang="en"`). The rules are written in start and end: the Delete sits at the row's end (right) and the swipe goes toward its start (left). A right-to-left page would mirror both.
- A title in a right-to-left script, such as Arabic or Hebrew, changes nothing: the swipe and the Delete follow the page, never the title, and the title keeps its own direction in its `<bdi>`. Its first words sit at the right end of its text, so on a narrow screen the open Delete can cover them; the confirmation shows the title.
- The 24px edge rule holds at both edges.

### Reduced motion

- The Delete still follows the finger while it moves: that is the owner's own movement, like scrolling.
- When the finger lifts, the row opens or closes at once, without the 150ms slide.
- In every mode, keyboard focus opens and closes a row at once, and the desktop icon, the floating Save button and a deleted row show and go at once. The sheet and its scrim fade in and out over 100ms with no slide, as every sheet does (USE-332).

### Phone, desktop, 320px, 200% text and dark theme

- **412px:** the open Delete is 88px wide and 324px of the row stays uncovered: the start of the title and the metadata.
- **320px:** the same 88px, with 232px uncovered. Nothing scrolls sideways.
- **320px with 200% text:** the Delete grows with its label to 150px and the label stays whole; the icon stays 20px; 170px of the row stays uncovered. The row is as tall as its text, and the Delete as tall as the row. Nothing scrolls sideways. The confirmation is as in USE-45.
- **Desktop:** the 640px column, with the 44px icon in its kept space. No swipe.
- **Dark theme:** tokens only. The Delete is `#F2A69E` with a `#1A1714` icon and label, and a `#1A1714` focus ring inside it.
- **Not by colour alone:** the Delete has the word and the trash icon; the desktop icon is a trash shape with its name.

### Do not approximate (USE-214)

- A swipe only reveals. The row's Delete only opens the confirmation, which starts on "Cancel". No full-swipe delete, no undo, no toast, nothing that fades.
- The touch rules: the 24px edges, the 150ms after a scroll, the first 10px at least twice as sideways as up or down and toward the start, no row movement in a touch that became a scroll, half way or a flick when the finger lifts, never left half open, one row open at a time.
- While a row is open, a tap on any row only closes it.
- The Delete comes in over the row's end. The row's content and its link do not move.
- The floating Save button is hidden while a row is open.
- The Delete's icon and label are `background` on `danger`, with a `background` focus ring inside it.
- Its name is "Delete" and the row's title, as text inside the button. No `aria-label`, `title` or description with saved text, and nothing saved in an announcement.
- An image still uploading, the import row, the skeleton and notices have no Delete.
- On desktop the Delete shows only for the row under the pointer or with keyboard focus, in a space kept on every row.
- After a delete from a row the page stays: no navigation, no reload, no scroll.

### For the developer (USE-214)

- `DeleteItem` (`src/app/(app)/items/[id]/delete-item.tsx`) draws "Delete item" and its sheet together. A row needs the sheet alone, opened by the row's Delete, with focus going back to it when the sheet closes without deleting. The words stay in that file.
- From a row, the sheet needs the id, the kind, the status, whether the item was saved with "don't analyze", whether it can be shown, and the row's title. Rows carry `notAnalyzed` only for ready items today, while the server reads `skip_ai` for every row. Whether backups are kept comes from the server with home and search, as it does with the item page.
- After a delete from a row, the rules for rows deleted in this visit apply as they are (`useSeen`, `deletedNoticeFor`), and "Item deleted." is the existing `DeletedLine`.
- No server or stored-data change is expected. If one turns out to be needed, stop and ask the architect.

## Delete your account (USE-105)

Designed on 16 December 2026 against main at `73d550e`. No Stitch render. Settings gains one block in the Account section. The flow is a page laid out as the export and import pages are, with USE-31's code field, and it ends on the sign-in page with a done line in USE-48's pattern. Every state is specified below in words, from the tokens in this file. Copy in tables and quotes is exact.

### Decisions (USE-105)

* **A page, not a sheet.**

| Variant | What shows | Verdict |
| -- | -- | -- |
| A. A page, `/delete-account`, reached from Settings | The export offer, what goes, then the code, on one page with its own address | **Taken** (designer's recommendation). The public deletion page and the Play listing can link to it, and after sign-in `next` lands on it. The person switches to their email app and back for the code, which a page survives as the USE-49 sheet does. "Download everything" leaves and Back returns. At 200% text the list of what goes would be a long scroll inside a sheet |
| B. A sheet over Settings, in views, as USE-49's turn-on | The same content in three views | Not taken. It has no address to link to, and the export link would close it |

* **Two steps: read and ask for a code, then enter it.** The code is the confirmation the issue asks for. There is no third "Are you sure?" after it.
* **The export comes first on the page.** It is the one thing that can't be done afterwards.
* **What goes, and when, is said before the code is asked for.** It is in the same words the privacy policy uses (USE-99): "at once", and images "within about a day" (USE-89's sweep).
* **"Delete account" in Settings is the outlined danger button,** as "Delete item" is at the end of an item page. It is the last control on the Settings page.
* **The code is a new code from the email, every time.** Nothing typed before counts, and the session alone is not enough. A borrowed phone that is signed in can't delete the account without the person's email.

### 1. Settings: the Account section

After "Sign out everywhere", in the Account section, last on the page:

| Element | Measurement and style | Text |
| -- | -- | -- |
| Paragraph | 32px below "Sign out everywhere". `body-sm`, `muted`, 16px side margins as the account row | Delete your account and everything in it. You can download a copy first. |
| Button (a link to `/delete-account`) | 12px below. **Button, outlined danger**, 48px tall, with a 20px trash icon, as wide as its label plus 16px side padding, left aligned, at every width | Delete account |
| Bottom padding | 40px plus the safe area, as before, now below this button |  |

* It shows in every state of the page that shows the Account section: loaded, loading, and while the token list or the authenticator app's state couldn't be read. It is a link and reads nothing. It is gone with everything else when the tab is out of date.
* **Tab order:** after "Sign out everywhere", last on the page.
* **Accessible name:** "Delete account", unique on the page. The icon is hidden.

### 2. The page

`/delete-account`, a page of the signed-in app, laid out as the import page is: 16px side margins on a phone, the 640px column from 768px, and 40px plus the safe area at the bottom. Top bar: the wordmark, and "Back" on the right, a step back in history, or Settings when there is no history. Browser tab title: "Delete account · Tuckaway". A signed-out visitor is sent to sign-in and comes back here after it, through the app-code step when the authenticator app is on.

**View 1, before the code.**

| Element | Measurement and style | Text |
| -- | -- | -- |
| Heading, the `h1` | 24px below the top bar. `heading` | Delete your account |
| Paragraph | 12px below. `body-sm`, `foreground` | This deletes your Tuckaway account and everything in it. It can't be undone, and nobody can bring it back. While the deployment keeps backups (USE-47, A7): "This deletes your Tuckaway account and everything in it. It can't be undone." |
| Section label | 32px below. `caps`, `muted`, hairline below. Not a heading | Keep a copy |
| Export line | 16px below. `body-sm`, `muted` | Download everything you've saved first if you want to keep it. After your account is deleted, there is nothing to download. |
| "Download everything" | 12px below. **Button, outlined**, 48px tall, with a 20px download icon. Full width on a phone, as wide as its label from 768px. A link to `/export`, as in Settings | Download everything |
| Section label | 32px below. `caps`, `muted`, hairline below. Not a heading | What is deleted |
| Lines | 16px below, 12px apart. Each has a 16px icon aligned with its first line, an 8px gap, and the text in `body-sm` `foreground`. A `ul` | See the lines table |
| Code line | 24px below the last line. `meta`, `muted` | We'll email a code to {address}. Your account is deleted only when you enter it. |
| Error area | Empty until a failure. 12px above the primary button. The shared error line: 16px error icon, `label`, `danger`. An alert region | See view 1's answers |
| Primary button | 24px below the code line (or 12px below the error). **Button, primary**, full width on a phone | Email me a code / Sending… |
| "Cancel" | 12px below. **Button, outlined**, 48px tall. A link to Settings | Cancel |

| Line | Icon | Text |
| -- | -- | -- |
| Items | list | All {n} of your items, with their images, notes, titles, tags and summaries. One: "Your 1 item, with its image, note, title, tags and summary." None: "You have no saved items." Count not known: "All your items, with their images, notes, titles, tags and summaries." |
| Tokens and settings | key | Your capture tokens and settings. A device that saves with a token stops at once. |
| Sign-in | phone | Your sign-in. Every device is signed out, this one included. |
| When | clock | Everything goes at once, except images, which are removed from storage within about a day. |
| AI providers | info | Anything already sent to an AI provider to be read can't be called back. |
| Backups, only while the deployment keeps backups (USE-47) | clock | Copies in backups are deleted as the backups expire, within {N} days. |

* `{n}` is the account's item count from `my_limits()` (`items`), with thousands separators. `{address}` is the signed-in address, as page text in a `bdi`, as "Signed in as" shows it.
* **The primary button is not the danger colour.** It sends a code, and nothing is deleted by it. The danger button comes in view 2, where deleting happens.
* **"Download everything"** leaves for the export page. The browser's Back, or the export page's "Back", returns here to view 1.

| Answer to "Email me a code" | What shows |
| -- | -- |
| Sent | View 2 |
| A code was sent less than a minute ago, and this session signed in with an email code (`amr` `otp`) less than 60 seconds before the press | View 1 stays. The primary button is `aria-disabled` and reads "Email me a code in 0:48", counting down as m:ss in tabular figures from the seconds the sign-in service gave, then "Email me a code"; focus stays on it. The error area shows an info line, not an error (16px info-circle icon, 8px gap, `label` in `foreground`, as the text field's info answer): "You signed in with a code from your email less than a minute ago, and a code works only once. You can ask for a new one when the wait ends. Nothing was deleted." When the wait ends, a polite status region says once: "You can ask for a code now." Pressing the button after the wait works as "Sent" and leads to view 2 |
| A code was sent less than a minute ago in any other case (from another tab, or before a reload) | View 2. "Send a new code" counts down what is left of the minute. That code is still usable, so "We sent" is true |
| The email service is busy, the hour's emails are used up, or the security check refused (USE-103) | Error area: "Couldn't send a code right now. Nothing was deleted. Wait a few minutes, then try again." |
| No usable answer | "Couldn't send a code. Nothing was deleted. Check your connection and try again." |
| A server error | "Couldn't send a code. Nothing was deleted. Something went wrong on our side. Try again." |
| Signed out | "You've been signed out, so nothing was deleted. Sign in again to continue." The text button "Sign in again" goes directly below the message, as elsewhere, and brings the person back here after sign-in |
| Account changed | Home's out-of-date notice replaces everything below the top bar. Its paragraph gains "No account was deleted." |

* **Security check (USE-103; designer, 17 December 2026).** When the browser sent no token, view 1 and view 2 show the security check's own answers in the error area instead of the busy words: see [Security check (USE-103)](#security-check-use-103), section 4.

**View 2, the code.** It replaces everything below the top bar's hairline. The page does not change address. The browser's Back and the top bar's "Back" leave the page, as from view 1.

| Element | Measurement and style | Text |
| -- | -- | -- |
| Heading, the `h1` | 24px below the top bar | Enter the code from your email |
| Paragraph | 12px below. `body-sm`, `foreground` | We sent a 10-digit code to {address}, in an email called “Your Tuckaway sign-in code”. It works for 10 minutes. Enter it to delete your account and everything in it. With the authenticator app: We sent a 10-digit code to {address}, in an email called “Your Tuckaway sign-in code”. It works for 10 minutes. Enter it, and the code your authenticator app shows now, to delete your account and everything in it. |
| Code field | 16px below. USE-31's code field, unchanged in every rule: one field in the `code` style, spaces and invisible characters removed, no `maxlength`, `inputmode="numeric"`, `autocomplete="one-time-code"` | Label "10-digit code" |
| Warning line | 16px below the field (or its error). 20px warning-triangle icon, 8px gap, `body-sm` weight 500, `foreground`, as the token warning | This can't be undone. |
| Error area | Empty until a request fails. 12px above the danger button. An alert region | See view 2's answers |
| Danger button | 24px below the warning line. **Button, danger**, full width on a phone | Delete account / Deleting… |
| "Send a new code" | 12px below. **Button, outlined**, 48px. The sign-in code step's wait and words: "Send a new code in 1:00" counting down as m:ss in tabular figures, then "Send a new code", then "Sending…" | Send a new code |
| "Cancel" | 12px below. **Button, outlined**, 48px. A link to Settings | Cancel |

| Answer to "Delete account" | What shows |
| -- | -- |
| Not 10 digits | Field error: "Enter the 10-digit code from the email." Focus goes to the field |
| Wrong or expired | Field error: "That code is wrong or has expired. Your account wasn't deleted." Focus goes to the field |
| Busy | The field's notice (clock icon, `pending`, the field not marked): "Sign-in is busy right now, so your code wasn't checked. Your account wasn't deleted. Wait a few minutes, then try the same code again." Focus goes to "Delete account" |
| Deleted | A full load of the sign-in page with the done line (section 3) |
| A server error | Error area: "Couldn't delete your account. Nothing was deleted. Something went wrong on our side. Send a new code, then try again." |
| Signed out | Error area: "You've been signed out, so your account wasn't deleted. Sign in again to continue." The text button "Sign in again" goes below it, as in view 1 |
| Account changed | Home's out-of-date notice, with "No account was deleted." |
| No usable answer | The page asks for the session once, as USE-48 does. Still signed in: "Couldn't delete your account. Nothing was deleted. Check your connection, then try again." Signed out: the sign-in page loads with the unconfirmed line (section 3). Still not known: "Couldn't reach Tuckaway, so it isn't known whether your account was deleted. When you're back online, reload this page to see." |

* **"Your account wasn't deleted." or "Nothing was deleted." is in every failure,** as "It is still saved." is in a failed item delete. Someone deleting an account must never believe it went when it didn't.
* **While "Deleting…" shows,** all three buttons are `aria-disabled`, a second press sends nothing, the top bar's "Back" does nothing, and focus stays on the danger button. Leaving by the browser's Back can't be stopped. The server finishes or doesn't, and the next page load shows which.
* **The code stays in the field** after a busy notice or a request that failed. When the field next takes focus, its text is selected.
* **Switching to the email app and back** keeps the view, the code typed and the countdown. Nothing acts on the page becoming hidden.

### 3. After deleting

**This device.** The clean-up that "Sign out" does (the import records, the share inbox and the marker), then a full load of `/sign-in`.

**The done line on sign-in.** USE-48's line, in its place (24px below the tagline and 24px above "Sign in"), with no box, no close button and no fading:

| Part | Text and style |
| -- | -- |
| Line 1 | 16px check-circle icon, 8px gap, "Your account is deleted." in `label` weight 500, `foreground` |
| Line 2 | "Its images are removed from storage within about a day. Every device is signed out." in `meta`, `muted` |

**The unconfirmed line** (the reply was lost, and the session is gone):

| Part | Text and style |
| -- | -- |
| Line 1 | 16px info-circle icon, 8px gap, "You're signed out." in `label` weight 500, `foreground` |
| Line 2 | "Your account may have been deleted just before the connection was lost. If you sign in and it wasn't, Delete account is still in Settings." in `meta`, `muted` |

* **Shown once, from a mark only the server can set.** Neither line comes from a parameter in the address. A link anyone can make must never show "Your account is deleted." (see assumption A6). It goes when "Send code" or "Continue with Google" is pressed, and a reload shows the plain page.
* **Other tabs of this browser** follow the session signal to sign-in, without the line.
* **Other devices** show USE-48's ended line at their next request. Signing in there finds no account.
* **Signing in again with the same address** shows the sign-in code step's usual paragraph, and no code arrives. While sign-ups are open, "Create an account" makes a new, empty account (USE-106).

### 4. The deletion email

A code asked for on this page comes in its own email, so the email says what the code does.

|  |  |
| -- | -- |
| Subject | Your code to delete your Tuckaway account |

```text
Your code to delete your Tuckaway account is

{code}

It works once and expires 10 minutes after it was sent. Entering it deletes your account and everything in it, and that can't be undone.

If you didn't ask to delete your account, don't give this code to anyone. Your account is deleted only if this code is entered.
```

In HTML it is laid out as the sign-in email is: the code alone on its line, in the same monospace style, with no link, no image and no colour.

### 5. The public page

For Google Play's web link and the privacy policy. It goes at `usetuckaway.com/delete-account`, beside the privacy policy and the terms, in their template (USE-99): no scripts and no cookies, readable signed out, with the date it last changed.

```text
Delete your Tuckaway account
Last changed: {date}

You can delete your Tuckaway account and everything in it yourself, from the app.

1. Sign in at app.usetuckaway.com, or open the Tuckaway app.
2. Open Settings, and choose "Delete account" at the end of the page.
3. If you want a copy, choose "Download everything" first.
4. Choose "Email me a code", then enter the code from your email and choose "Delete account". The code comes in an email called "Your Tuckaway sign-in code". If you use an authenticator app, enter the code it shows too.

[Go to Delete account]  → https://app.usetuckaway.com/delete-account

What is deleted
- Your items, with their images, notes, titles, tags and summaries.
- Your capture tokens, settings and sign-in. Every device is signed out.
Everything goes at once, except images, which are removed from storage within about a day. [From version (B) on: Copies in backups are deleted as the backups expire, within 35 days.] Anything already sent to an AI provider to be read can't be called back.

What is kept for a while
These are deleted too, but not at once:
- A record of each sign-in email we sent you, which holds no address and no content: 40 days after the email was sent.
- Copies of the emails the app sent you: 30 days after each was sent.
- Logs at the services that host Tuckaway: within a day.
- Your network address in our bot check's dashboard: within a week.
- Any copies in our database host's own daily backups: within about a week.
- Emails between you and us: 12 months after the last message.
- Your details in the Android test group, if you joined it: when you leave the group or ask us to remove you, or we delete it.
See [How long we keep it] in the privacy policy.  → https://usetuckaway.com/privacy#how-long-we-keep-it

If you can't sign in
Email hello@usetuckaway.com from the address your account uses, and ask us to delete the account. We reply to that address to confirm, and delete the account within 7 days of your reply. We act only on requests that come from the account's own address.
```

"Go to Delete account" is a plain link styled as that site's main button. The words match the privacy policy's "Delete your account" section. Where they differ on the day of publishing, change the policy to match the app. "What is kept for a while" sums up, for a deleted account, what the policy's "How long we keep it" and "Testing the Android app" say (USE-206). Change them together.

**The backups line on the public page (USE-47).** Not published yet. It goes on the site with the privacy policy's version (B), as USE-47's later change to the site, on the day the first backup succeeds, and not before (README, "Backups (USE-47)"). Version (A), which says the backups are being set up, has been on the site since 18 December 2026 (USE-176, tuckaway-site#7), and covers the time until then: it already names Backblaze, the United States and the 30 and 35 days. Today the page says nothing about backups. Its words are view 1's line with `{N}` as 35. The owner approved them word for word on 20 December 2026, with the rest of (B) (question 159; USE-47, comments 266042b8 and 7abee168). (B) puts the line between the two sentences of the paragraph under "What is deleted", as the block above shows (266042b8, item 10).

### 6. Focus and announcements

* **Arriving** (view 1): focus goes where the app's pages put it. The `h1` is the first thing after the top bar.
* **View 2 appearing:** focus goes to the code field (the keyboard comes up). The field is described by the paragraph, so a screen reader hears "10-digit code", then "We sent a 10-digit code to … Enter it to delete your account and everything in it." With an error or a notice, the field is described by that note first, then the paragraph.
* **Errors and the busy notice** are announced from the alert regions, as on sign-in. Focus goes as in the answer tables. If a message pushes the button out of view, the page scrolls so the button is in view.
* **"You can send a new code now."** is said once, when the wait ends, as on sign-in.
* **The done line and the unconfirmed line** go in sign-in's polite status region and are announced once.
* **Never in an announcement or an attribute:** the code, or anything saved. The address is page text only.

### 7. Phone, desktop, 320px, 200% text and dark theme

* **390px.** View 1 is about two screens. "Download everything" shows in the first screen, and "Email me a code" at the end, in thumb reach. View 2 fits in one screen with the keyboard up, field and danger button together. The page scrolls so both stay in view.
* **320px.** The lines and the code line wrap, and icons stay 16px, aligned with the first line. The address wraps anywhere. Nothing scrolls sideways.
* **200% text.** Everything grows and wraps. Buttons grow and never clip their labels. The 10-digit code scrolls inside the field, as on sign-in. Icons keep their size.
* **Desktop.** The 640px column. The buttons sit side by side, as wide as their labels plus 20px side padding, 12px apart, left aligned. The primary or danger button comes first.
* **Dark theme.** Tokens only. "Delete account" in Settings is `#F2A69E` on `#1A1714`, 9.1 to 1. The danger button is a `#F2A69E` fill with a `#1A1714` label, 9.1 to 1. The lines are `foreground`, 14.8 to 1.
* **Not by colour alone.** "Delete account" has a trash icon and its words. The warning line has an icon and a sentence. Failures have an error icon and words. The done line has a check icon.

### 8. Do not approximate

* Settings' "Delete account" is outlined danger and last on the page, and the danger fill is used only for view 2's button.
* The export is offered first, on the same page, before anything else is asked.
* What goes and when is said before the code is asked for, in the privacy policy's words: "at once", and images "within about a day".
* A new email code, every time. The session alone never deletes.
* Every failure says "Nothing was deleted." or "Your account wasn't deleted."
* The done line shows only after a confirmed deletion, from a mark only the server can set, never from the address.
* No undo, no grace period and no "Are you sure?" after the code.

### 9. For the architect and developer (USE-105): what the screens assume from the server

* **A1.** One request sends the code (Supabase's reauthentication, or what the architect chooses) and answers: sent, within the minute (with the seconds left), email busy or used up, signed out, account changed, failed.
* **A2.** One request checks the code and deletes the account in a single step, answering: deleted, not 10 digits (checked in the browser first), wrong or expired, busy, signed out, account changed, failed. A failure deletes nothing. If a failure uses up the code, the words already ask for a new one.
* **A3.** The code is 10 digits and lives 10 minutes, as sign-in codes do. If the mechanism gives a different length or life, the numbers in the words follow it.
* **A4.** The deletion email (section 4) is a template of its own. If the mechanism can only send the sign-in email, the screen's words still hold, and the email says "sign-in code". Recommended: its own template, so the email says what the code does.
* **A5.** An account with the authenticator app on needs only the email code here. The session already passed both codes to reach Settings. If the architect wants the app code too, it is a second field on view 2, in USE-49's app code field.
* **A6.** The done line comes from a one-time mark the server sets with the sign-out, as USE-48's ended marker is, never from a query parameter.
* **A7.** The page is drawn with the address, the item count (`my_limits().items`, or none), and whether backups are kept and for how many days.
* **A8.** Deleting signs out every session. Other devices show USE-48's ended line at their next request (approved by the designer on 17 December 2026; see "As built").
* **A9.** The email path for people who can't sign in follows USE-118's identity check: act only on a request sent from the account's own address, and confirm it by replying to that address.

### As built (USE-105), reviewed by the designer

Where the build follows the assumptions above in a form the design left open. The designer approved all five on 17 December 2026 (USE-105, comment 27fb96eb), with the words below.

* **A1 and A2.** "Email me a code" is sent from the browser, as on sign-in (threat 145), after the session check; the sign-in service's reply is read, since the address is the account's own. "Delete account" is one server function that checks the code and deletes.
* **A1, within the minute of an email-code sign-in.** When the sign-in service answers "within the minute" and this session signed in with an email code less than 60 seconds before the press, view 1 stays, with the countdown on "Email me a code" and the info line, as in view 1's answer table. The sign-in time is the session's `amr` `otp` time, measured on the server's clock: the page is drawn with how long ago that was, and the browser adds the time since. Any other "within the minute" goes to view 2, as before.
* **A4: the sign-in email.** The code comes in the sign-in email; the sign-in service has one template for every emailed code. Section 4's email is not built. View 2's paragraph names the email: “Your Tuckaway sign-in code”, and so does step 4 of the public page.
* **A5: the app code is asked for too.** The database lets a session that has given only the email code reach nothing on an account with an authenticator app (USE-49), and the architect's plan keeps that rule for the deletion. So view 2 has a second field, below the code field, in USE-49's field style, labelled "6-digit code from your authenticator app", and its paragraph asks for both codes. Its words:
  * format: "Enter the 6-digit code from your authenticator app."
  * wrong (the email code is used up by then): "That app code is wrong or has expired. Your account wasn't deleted. The code from your email has now been used, so choose “Send a new code”, then enter the new email code and the code your app shows now."
  * busy (the email code is used up too): "Sign-in is busy right now, so your app code wasn't checked. Your account wasn't deleted. The code from your email has now been used. Wait a few minutes, choose “Send a new code”, then enter the new email code and the code your app shows now."

  After a wrong or busy app code the email code field is emptied, since that code can't be used again, and focus goes to the app code field. After a badly shaped app code, focus goes there too.
* **A6: the marks.** The done line is a short-lived cookie set by the server function's reply. The unconfirmed line is the same cookie with another value, set by the page's own script after its session check; no address can set either.
* **A7: backups (built in USE-47).** While the deployment keeps backups, that is while `BACKUP_B2_BUCKET` and `BACKUP_AGE_RECIPIENT` are both set (`backupsKept()`, `src/lib/backups-kept.ts`, read by the page on the server), view 1 changes in two places. With no backups, neither changes.
  * **The opening paragraph** ends at "It can't be undone." and leaves out ", and nobody can bring it back": a restore can still bring back an account deleted after the last backup run before it, or after the snapshot named to undo a mass deletion (threat 142). The loading view shows the same paragraph, from the same settings (`pageParagraph()`, `src/lib/account/delete-state.ts`).
  * **The backups line** shows, last in the list: the clock icon and "Copies in backups are deleted as the backups expire, within 35 days." (`BACKUPS_LINE`), so `{N}` is 35 (decision 155).

  **The words are approved.** They are the designer's text for USE-47 (comment 266042b8), which keeps the backups line as the architect's plan had it. The owner approved it word for word on 20 December 2026 (question 159, comment 7abee168), with the privacy policy's version (B), which says the backups are running, from the day the first backup succeeds. (A), which says they are being set up, was approved on 18 December 2026 and published that day (USE-176, tuckaway-site#7). On the public page the line comes with (B) (section 5).
* **A8: other devices.** Other devices show USE-48's ended line ("You were signed out on this device."), not the plain page; its second line is still true and does no harm. The proxy cannot tell an ended session from a deleted account once the access token's hour has passed, and that marker is also what clears the device's import records (threat 106).
* **Spacing.** The error area sits 12px above the primary or danger button, in both views; with the area empty, the button keeps its 24px.

## Export (USE-46)

The owner downloads everything they have saved, as zip files other tools can read. The browser builds each file; nothing of the export is kept on the server. The architect's plan is in USE-46 ("Agent notes: architect's plan"), including the format and its 18 screen states. This section covers what the screens show and say.

Stitch: Settings - Export section; Export - Ready, 5 parts; Export - Building part 2 of 5; Export - Part 2 of 5 ready to save; Export - Part 2 saved, next part; Export - Finished, 4 images missing; Export - Weekly image limit; Export - Leave confirm; Export - Stopped, account changed; Export - Building part 2 of 5, dark; Export - Ready, one part, desktop. The other states are in the tables below, in words.

USE-58 changes this page in five places: the image line of the explanation, the rows and lines for images left out of a part, the Done total and its line, and two announcements. The changed copy is marked "(USE-58)" below. The full spec is [Export: files that couldn't be cleaned (USE-58)](#export-files-that-couldnt-be-cleaned-use-58), and where the two differ it wins.

### Decisions

- **A page, not a sheet.** `/export`, a page of the signed-in app, laid out as the import page is. An export can take many minutes, comes in parts, and must ask before it is left; a sheet suits none of that.
- **Reached from Settings only**, in a new "Export" section after "Import". Not on home, not in the top bar: it is a rare task, and home is for finding.
- **Counting starts when the page opens.** The architect's Idle and Planning states share one screen: the explanation shows at once and the counts fill in below it. Counting reads no images and costs nothing against any limit, so a "Count" button would only add a step. The first button the owner meets is "Start export".
- **One part at a time, and the owner moves on.** After "Save part 2 of 5" the page waits for "Build part 3 of 5" instead of starting part 3 by itself. Variants considered:

| Variant | What happens after "Save part n of M" | Verdict |
|---|---|---|
| A. Carry on by itself | Part n+1 starts building at once | Not taken. Part n must be let go when the next part starts (one part in memory at a time), and a browser that asks where to save may still be using it. On a phone that would lose the file the owner thinks they saved |
| B. The owner presses "Build part n+1 of M" | Part n stays saved-able ("Save part n again") until the next part starts | **Taken** (designer's recommendation). One more press per part, on a task done rarely, in exchange for never losing a part |

- **No pause button.** Cancel only. A lost connection pauses by itself, as import does.
- **"Not encrypted" is said four times:** in the Settings section, before starting (in full), as a quiet line while building, and when done.
- **The weekly image limit is known before starting.** See **Weekly image limit** under [States](#states-3) for the one addition to the plan's contract.
- **No list of missing images.** Counts and a reason in words, never item ids or titles (the plan's state 8).

### Settings section

The settings page order becomes:

| Order | Section | Issue |
|---|---|---|
| 1 | New items | USE-25 |
| 2 | Save from other apps | USE-22 |
| 3 | Import | USE-24 |
| 4 | **Export** | USE-46 |
| 5 | Capture tokens | USE-17 |
| 6 | Account | USE-17 |

Stitch: Settings - Export section. 40px above, as between every section.

| Element | Spec | Text |
|---|---|---|
| Section label (`h2`) | `caps`, `muted`, hairline below | Export |
| Paragraph | 16px below. `body-sm`, `muted` | Download everything you've saved: your items, your links as bookmarks, and every image, as files other apps can open. |
| Line | 8px below. 16px warning-triangle icon, `meta`, `muted` | The files aren't encrypted. |
| Button | 16px below. Outlined, 48px, 20px download icon. Full width on a phone, as wide as its label from 768px. A link to `/export` | Download everything |

The section shows the same way in every state of the settings page; it reads nothing from the server.

### Page layout

`/export`. Phone, 16px side margins; from 768px, the 640px centred column. The import page's layout table applies ([Page layout](#page-layout-1) under Screenshot import): status line, heading (`h1`), paragraph, progress bar, counts, notes, buttons stacked on a phone and side by side from 768px, 40px plus the safe area at the bottom. Browser tab title: "Export · Tuckaway". Top bar right action: "Back", a step back in history, or Settings when there is no history.

**The explanation** (shown before the export starts: counting, plan ready, empty, too large, could not count, weekly limit). Stitch: Export - Ready, 5 parts.

| Element | Spec | Text |
|---|---|---|
| Heading | `heading`, 24px below the top bar | Download everything |
| Paragraph | 12px below. `body-sm`, `muted` | Everything you've saved, as files other apps can open. Your browser saves them where it saves downloads. |
| What's in it | 16px below. Three quiet lines: 16px icon, 8px gap, `meta`, `muted`, 8px apart | (list icon) Your items, with links, notes, titles, summaries, tags, read text and dates / (bookmark icon) Your links as a bookmarks file most browsers can import / (image icon) Every image as it was saved, without location, time or device details (USE-58; was "Every image, as it was saved") |
| Not encrypted | 20px below. 20px warning-triangle icon, 8px gap, `body-sm` weight 500, `foreground`. No box, no fill, no colour: the icon and the words carry it, as the token warning does | These files aren't encrypted. Anyone who opens them can read everything you've saved, including your notes and images. |
| Section label | 32px below. `caps`, `muted`, hairline below. Not a heading | Your export |
| Then | The plan block for the state, below | |

**Summary rows** (not a new component: the import page's Counts in their row form, at every width). Label on the left in `body-sm` `foreground`, value on the right in `body` weight 500 with tabular figures, 14px top and bottom padding, at least 48px tall, hairline between rows and below the last. A `dl`. When the label and value do not fit on one line (320px at 200% text), the value drops below the label, left aligned.

**Numbers and sizes.** Counts with thousands separators (3,012). Sizes in decimal units, as phones and computers show file sizes: below 1 MB "under 1 MB"; below 1,000 MB whole megabytes ("246 MB"); from there gigabytes with two decimals ("1.02 GB"). A size the plan does not know exactly (the whole export, whose item text is not yet fetched) is prefixed "About".

### States

The architect's state numbers are in brackets.

**Counting** [1, 2]. The explanation, then under "Your export": 16px spinner (clock icon with reduced motion) in `pending`, 8px gap, "Counting what you've saved…" in `label` `pending`; then, 24px below, a `sunken` block 52px tall in place of "Start export" (192px wide from 768px). No button that cannot work is shown.

**Plan ready** [3]. Stitch: Export - Ready, 5 parts (phone) and Export - Ready, one part, desktop.

| Element | One part | Several parts |
|---|---|---|
| Summary rows | Items 214 / Images 38 / Size About 41 MB | Items 3,012 / Images 2,980 / Size About 1.02 GB / Parts 5 |
| Row, only when the plan marks images missing | Images missing 4, value in `danger` with a 16px error icon after it | same |
| Line under the rows, only with missing images (16px error icon, `meta`, `muted`) | 4 images' files weren't found. Their items are still exported, marked as missing an image. | same |
| Parts line, 16px below. `body` weight 500 | None | Your export comes in 5 parts |
| Parts paragraph, 4px below. `body-sm`, `muted` | None | Each part is up to 250 MB, so your browser can hold it while it's built. Part 1 has all your items and links and the first images. The other parts hold images. You save each part with its own button. |
| Note, phone (16px phone icon) | Keep this screen open until the file is saved. If you leave, the export stops and starts again from the beginning. | Keep this screen open until the last part is saved. If you leave, the export stops and starts again from the beginning. |
| Note, desktop (16px window icon) | Keep this tab open until the file is saved. You can use other tabs meanwhile. | Keep this tab open until the last part is saved. You can use other tabs meanwhile. |
| Primary button, 20px download icon | Start export | Start export |

"Images" counts the images that will be in the export; "Images missing" is not part of it. "250 MB" is the plan's part size (`EXPORT_PART_BYTES`), written from the constant, never typed in the copy. The phone note shows below 768px and the desktop note from 768px.

**Building part n of M** [4, 5]. Stitch: Export - Building part 2 of 5, and its dark render.

| Element | Text |
|---|---|
| Status line (spinner, `pending`) | Exporting… |
| Heading | Building part 2 of 5 (one part: "Building your export") |
| Paragraph, part 1 while items are gathered [4] | Gathering your items: 1,200 of 3,012. |
| Paragraph, part 1 after that | Your items are gathered. Now the images. |
| Paragraph, later parts | Part 1 is saved. When this part is built, you'll save it with a button here. (from part 3: "Parts 1 and 2 are saved." and so on) |
| Progress bar | The import page's bar. The whole export's share done, by image bytes; it does not move while items are gathered |
| Counts (three columns) | Images "248 of 610" (this part) / Size "98 of 246 MB" (this part) / Couldn't download "0" (this part; above zero in `danger` with the error icon) |
| Note, phone (phone icon) | Keep this screen open. If you switch apps or lock the phone, the export waits until you come back. |
| Note, desktop (window icon) | Keep this tab open. You can use other tabs meanwhile. |
| Note (warning-triangle icon) | These files aren't encrypted. |
| Outlined button | Cancel export |

- The paragraph's item count changes as pages arrive; it is not a live region (see Announcements).
- A screen wake lock is held while a part builds, as during an import, and released when it is ready. Nothing shows if the browser refuses it.
- **Cancel export** asks first, as an alert dialog: heading "Stop this export?", paragraph "Parts 1 and 2 are saved. The rest of the export won't be built." (nothing saved yet: "Nothing has been saved yet."), primary "Stop export", outlined "Keep exporting" (focus starts here). Stopping drops everything held and returns to Plan ready, counted again.

**Part ready** [6]. Stitch: Export - Part 2 of 5 ready to save.

| Element | Text |
|---|---|
| Status line (check-circle, `foreground`) | Part 2 ready (one part: "Ready") |
| Heading | Part 2 of 5 is ready (one part: "Your export is ready") |
| Paragraph | Save it now. The next part is built after this one is saved. (last part: "Save it now. It's the last part." One part: "Save it now.") |
| Progress bar | As while building |
| Summary rows | This part 246 MB / Images in it 610 / Couldn't download 0 (above zero: `danger` with the error icon). Part 1 adds a first row "Items 3,012". Since USE-58, a row "Can't be exported 2" follows "Couldn't download" when above zero |
| Primary button, 20px download icon | Save part 2 of 5 (one part: "Save export") |
| File name, 8px below, `meta`, `muted`, left aligned, wrapping anywhere | tuckaway-export-2026-12-06-part-2-of-5.zip (one part: tuckaway-export-2026-12-06.zip) |
| Outlined button | Cancel export |

- The press is a plain download of the built file. The file name's date is the device's own date when the export started.
- Sizes here are exact: the part is built.

**Some images missing in a part** [9]. Part ready, with a count above zero. Under the summary rows, 12px below, a line with a 16px error icon in `meta` `muted`: "3 images couldn't be downloaded. Save the part as it is, or try them again first." Between the primary and the cancel button, an outlined button "Try the 3 again", which fetches only those images and builds the part again (status and heading return to Building). Saving as it is lists them in the part's `missing.json`, as the plan says. Since USE-58, "Try the 3 again" counts and fetches only images that couldn't be downloaded. Images whose files can't be cleaned are counted apart, as "Can't be exported", have their own line, and are never tried again: see [USE-58](#export-files-that-couldnt-be-cleaned-use-58).

**Part saved** [7]. Stitch: Export - Part 2 saved, next part. Shown after "Save part n of M" for every part but the last.

| Element | Text |
|---|---|
| Status line (download icon, `foreground`) | Part 2 of 5 sent to your downloads |
| Heading | Ready for part 3 of 5 |
| Paragraph | If your browser asked where to save part 2, finish that first. Part 2 is let go when part 3 starts, so this device doesn't hold both. |
| Progress bar | The whole export's share done |
| Summary rows | Parts saved 2 of 5 / Images exported 1,210 of 2,980 / Couldn't download 0 (whole export so far) / Can't be exported 2 (whole export so far, only above zero; USE-58) |
| Primary button | Build part 3 of 5 |
| Outlined button, 20px download icon | Save part 2 again |
| Outlined button | Cancel export |

The page cannot know whether the file reached the disk (a save dialog can be cancelled), so it says "sent to your downloads", never "saved", and keeps "Save part 2 again" until part 3 starts. See [For the architect and developer](#for-the-architect-and-developer).

**Done** [8]. Stitch: Export - Finished, 4 images missing. Shown after the last "Save".

| Element | Text |
|---|---|
| Status line (check-circle, `foreground`) | Done |
| Heading | Export finished |
| Paragraph | 3,012 items and 2,976 images in 5 files, named tuckaway-export-2026-12-06-part-1-of-5.zip and so on. (one part: "214 items and 38 images in tuckaway-export-2026-12-06.zip.") |
| Summary rows | Items / Images / Files / Images not included (only above zero, `danger` with the error icon; USE-58, was "Images missing") |
| Missing line, only above zero (16px error icon, `meta`, `muted`) | 4 images couldn't be included: their files were missing or didn't download completely. Their items are in the export, marked as missing an image. Since USE-58 the line names only the reasons that apply, including files that can't be cleaned: see [USE-58](#export-files-that-couldnt-be-cleaned-use-58) |
| Not encrypted, 20px below (warning-triangle, `body-sm` weight 500, `foreground`) | These files aren't encrypted. Keep them somewhere only you can open, and delete copies you don't need. |
| Primary button | Done (goes to Settings and drops everything held) |
| Outlined button, 20px download icon | Save part 5 again (one part: "Save again") |

"Images not included" adds the plan's missing images, those that could not be downloaded and those that can't be exported (USE-58). The reason is said in words; no id, title or list is shown.

**Weekly image limit** [10]. Stitch: Export - Weekly image limit (before starting).

The plan's reply gains one field: `imageAllowance: { left, fullExportFrom }`: how many images this account can still have linked in the current 7 days, and the first UTC day on which the whole export's images fit. The server already reads the 7-day sum for the cap; this sends it before the first image is asked for, so the owner learns of the limit on the first screen, not after part 1. It is the account's own count only.

| Situation | What shows |
|---|---|
| The whole export fits (`left` ≥ images) | Plan ready as above. Nothing about the limit |
| It does not fit, before starting | Plan ready's rows, then, in place of the parts line, paragraph, note and button: a notice with the layout of USE-38's notice (20px pause-circle icon in `pending`, line 1 in `label` `pending`, line 2 in `meta` `muted`, no box). Then, if the owner offers it, the export without images |
| Notice line 1 | Images can be exported again from 13 Dec |
| Notice line 2 | You can export up to 100 images in 7 days, so pictures keep loading in the app for the rest of the month. 40 are left this week, and your library has 2,980. |
| Primary button (decided by the owner on 6 December 2026) | Export without images |
| Line under it, `meta` `muted` | Your items, notes and links, in one file. Images aren't included, and this doesn't count toward the limit. |
| Refused part-way (429 `export_limit`, for example a second tab), status line | pause-circle, "Stopped", `pending` |
| Heading | Weekly image limit reached |
| Paragraph | Parts 1 and 2 are saved. The rest can be exported from 13 Dec. Then start the export again; it begins from part 1. |
| Button | Primary "Done" |

- "13 Dec" is `fullExportFrom`, written as on home (day and short month, the year only when it is not this year). It is a date, not a time, so the time-zone rule of USE-38 does not arise; the day is a UTC day and may be read a few hours early or late, which is acceptable for a weekly allowance.
- "100" is `EXPORT_WEEKLY_IMAGE_CAP`, from the constant (4,000 until USE-117).
- With the cap set to 0 (no image export): line 1 "Images can't be exported here", line 2 "This Tuckaway is set not to export images.", and the without-images button if offered.
- Without the owner's "yes" to an export without images there is no button, and line 2 is the only way forward: wait.
- No `danger`, no warning triangle: waiting is not an error, as in USE-38.

**Connection lost** [11]. The import page's rule: the first button is the same element in every running state, so focus is not lost.

| Element | Text |
|---|---|
| Status line (cloud-off, `foreground`) | Paused |
| Heading | Connection lost |
| Paragraph | Part 3 of 5 is waiting. It carries on by itself when you're back online. (one part: "Your export is waiting. …") |
| First button | Try now (primary below 768px, outlined from 768px) |
| Second button | Cancel export |

Counts and the bar stay. A part already built and ready to save can still be saved offline: Part ready does not change when the connection goes.

**Account changed** [12]. Stitch: Export - Stopped, account changed. Status line error icon, "Stopped", `danger`. Heading "Export stopped". Paragraph "This tab is signed in to a different account now. Nothing more was downloaded, and the part being built was dropped. Reload to continue as that account." Outlined "Reload". Everything else goes: counts, bar, file names, notes. The top bar shows the wordmark alone, as on every page that is out of date. Files already saved stay on the device; the page does not mention them, since they are the other account's.

**Signed out** [13]. Status line padlock, "Stopped", `foreground`. Heading "You've been signed out". Paragraph "Parts 1 and 2 are saved. Sign in again, then start the export again from the beginning." (nothing saved: "Nothing was saved. Sign in again, then start the export again.") Primary "Sign in again", a link to `/sign-in`. Held parts are dropped.

**Server error** [14].

| When | What shows |
|---|---|
| Counting, server error | In place of the counting line, error icon and "Couldn't count what you've saved. Something went wrong on our side. Try again." in `label` `danger`, then an outlined "Try again" 12px below |
| Counting, no usable answer | "Couldn't count what you've saved. Check your connection and try again." and "Try again" |
| Building, after the plan's retries | Status line error icon, "Stopped", `danger`. Heading "Export stopped". Paragraph "Something went wrong on our side while building part 3. Parts 1 and 2 are saved." Primary "Try part 3 again", outlined "Cancel export" |

"Try part 3 again" builds that part again from the plan already held; it does not start over.

**Empty account** [15]. The heading, then in place of everything else: "Nothing to export yet" in `body` weight 500, and 4px below in `body-sm` `muted`: "Once you've saved something, you can download it here." No button, no warning, no counts.

**Too large** [16]. The explanation, then under "Your export", error icon and in `label` `danger`: "Your library is too large to export here: more than 20,000 items or 10,000 images. Nothing was downloaded." No button. The numbers come from the plan's limits.

**Leaving mid-export** [17]. Stitch: Export - Leave confirm.

| Leaving by | What happens |
|---|---|
| "Back" or the wordmark while a part builds, is ready, is saved but the next not built, or the export is paused | An alert dialog (the Sheet; the 480px dialog from 768px). Focus starts on "Keep exporting" |
| The same in Plan ready, Done, stopped states, empty, too large | Leaves at once. Nothing is lost that is not already saved |
| The browser's Back, a reload, closing the tab | While a part builds or a built part has not been sent: the browser's own "leave this page?" prompt (`beforeunload`), where the browser shows one. Its wording is the browser's. Phones often do not show it |
| The page hidden by the router (Back, Forward) | The run stops and everything held is dropped, as the plan says. Coming back shows the page fresh, counting again. A "Leave" chosen before was for the build it left: the browser's prompt shows again while the next part builds (USE-149) |
| Switching apps or locking the phone | Not leaving. The export waits and carries on, as the phone note says |

| Element | Text |
|---|---|
| Heading | Leave the export? |
| Paragraph, some parts saved | Parts 1 and 2 are saved. Part 3 isn't finished, and it and the parts after it will be lost. To get them, you'd start the export again from part 1. |
| Paragraph, nothing saved yet | Nothing has been saved yet. If you leave, the export is lost and you'd start again from the beginning. |
| Paragraph, one part | Your export isn't saved yet. If you leave, it's lost and you'd start again. |
| Primary button | Keep exporting |
| Outlined button | Leave |

The token page does not use `beforeunload` because the token is cheap to replace. Here a lost part costs minutes and counts against the weekly image limit, so the browser's prompt is worth its rough wording on desktop.

**Phone** [18]. The phone notes above are the memory wording: they ask the owner to keep the screen open, not to close other apps. If the phone check lowers the part size for small screens, the copy follows the constant and says nothing more.

### Announcements

One polite status region and one alert region, as on the import page. Nothing else is live.

| Moment | Region | Text |
|---|---|---|
| Counting finished | status | Ready to export: 3,012 items and 2,980 images, in 5 parts. (one part: "…, in one file.") |
| Export starts | status | Export started. |
| A part is ready to save | status | Part 2 of 5 is ready to save. (one part: "Your export is ready to save.") Since USE-58, followed by how many images couldn't be downloaded and how many can't be exported, each only above zero: see [USE-58](#export-files-that-couldnt-be-cleaned-use-58) |
| Part sent to downloads | status | Part 2 of 5 sent to your downloads. |
| Finished | status | Export finished. (plus " 4 images couldn't be included." when above zero; the number is the "Images not included" total, USE-58) |
| Connection lost | alert, once | Connection lost. The export carries on when you're back online. |
| Back online | status | Export resumed. |
| Weekly limit reached part-way | alert | Weekly image limit reached. Parts 1 and 2 are saved. |
| Signed out | alert | You've been signed out. The export stopped. |
| Account changed | alert | Export stopped. This tab is signed in to a different account now. |
| Server error while building | alert | Export stopped. Something went wrong on our side. |
| Could not count | alert | The error text as shown |

- **Never announced:** each image, each items page, the counts or bar as they change, file names, sizes as they grow.
- Same text twice in a row is announced again by emptying the region first; each announcement stays at least 1.5 seconds before the next replaces it (the import page's rules).

### Focus

- On arrival, focus goes to the `h1` (tabindex -1, no visible outline).
- Shown again by Back, Forward or a link, the page counts afresh: focus goes to the `h1` once counting is drawn, as on arrival, whatever state was left, Done or a build included (USE-149).
- Counting finished: focus stays where it is; the status region says so.
- "Start export", "Build part n", "Try part n again", "Try the 3 again": focus goes to the `h1`, whose text has changed.
- **A part becomes ready:** focus goes to "Save part n of M". It is the only thing to do, its name says what it does, and the status region has just said why.
- After "Save part n of M": focus goes to "Build part n+1 of M" (Part saved), or to the `h1` "Export finished" (Done).
- Connection lost and back: focus stays on the first button, whose label changes.
- Stopped, Signed out, Account changed, Weekly limit part-way: focus goes to the `h1`.
- Dialogs (leave, cancel): focus starts on the safe button and returns to the control that opened it when closed without acting.
- Tab order: wordmark, "Back", then the page's buttons in order.

### Phone, desktop, 320px, 200% text and dark theme

- **Phone.** Buttons in the page flow, never pinned. On a 390 by 844 screen "Save part n of M" is in the lower half, in thumb reach. The explanation scrolls; "Start export" is below the fold on a phone, which is accepted: the warning must be passed on the way to it.
- **Desktop.** The 640px column. Buttons as wide as their labels plus 20px side padding, side by side, left aligned. Stitch: Export - Ready, one part, desktop.
- **320px.** Summary rows stay rows; long file names wrap anywhere; the counts become rows when a column would be narrower than 88px (the import page's rule). Nothing scrolls sideways.
- **200% text.** Everything grows and wraps; the bar stays 8px; icons keep their size and align with the first line; summary values drop under their labels when they do not fit beside them.
- **Dark theme.** Tokens only. Stitch: Export - Building part 2 of 5, dark. Check on the real screen: the bar `#8FC7B4` on `#2E2924`; "Exporting…" in `#E0B565`; missing counts in `#F2A69E`; the warning line in `foreground`.
- **Not by colour alone.** Every status has an icon and a word; missing images have an error icon and a sentence; the weekly notice has the pause icon and words.

### Do not approximate

- "These files aren't encrypted." appears in Settings, before starting (with "Anyone who opens them can read everything you've saved, including your notes and images."), while building, and when done. Never softened, never hidden behind a link.
- One part held at a time. "Save part n of M" is pressed by the owner; the next part is built only after "Build part n+1 of M".
- "Sent to your downloads", never "saved", for a part handed to the browser.
- No item id, title, address or file name of saved content anywhere on the page, in an announcement or in an attribute. File names shown are only the export's own fixed names.
- No progress bar role and no live region on the counts.
- An account change drops every count and number from the page.
- Leaving with the app's own controls asks first while anything unsaved is held; "Keep exporting" is the default.
- The weekly limit notice uses `pending` and the pause icon, never `danger`.
- Sizes in decimal units; part size, weekly cap and the 20,000 / 10,000 limits come from the constants.

### For the architect and developer

Two places where this design asks for something the plan does not yet say:

- **`imageAllowance` in the plan reply** (`left`, `fullExportFrom`), so the limit is shown before starting. Read through the session, own rows only, as the cap check already is.
- **When a built part is let go.** The plan revokes the `blob:` address 60 seconds after the click. This design keeps "Save part n again" until the next part starts, Done is pressed, the export is cancelled or the page is hidden, because a save dialog can outlast 60 seconds. Only one part is ever held, so memory is unchanged. If the architect keeps the 60-second rule, "Save part n again" must instead build the part again, which costs its images against the weekly limit again; the design prefers keeping it.

### Decided by the owner (USE-46)

- **Export without images** when the weekly limit is reached (the button and its line): offered, decided by the owner on 6 December 2026. The format of that file (each image item's `image` marking it left out) is the architect's.
- **The weekly cap** (4,000 images in 7 days) and **the part size** (250 MB), decided by the owner on 6 December 2026. The cap was lowered to 100 images by the owner on 9 December 2026, for many accounts (USE-117). The copy follows the constants.
- **Encryption.** None, decided by the owner on 6 December 2026, and the design says so plainly, as the plan proposes.
- **Starting again after a stop** begins from part 1, so images of parts already saved count again against the weekly limit. Kept as planned, decided by the owner on 6 December 2026.
- **The token label per item** ("saved with") is not exported, as the plan proposes; decided by the owner on 6 December 2026. Nothing on the screen depends on it.
- **Build the next part by a press** (variant B) is the designer's recommendation, decided by the owner on 6 December 2026; variant A is listed above.

## Export: files that couldn't be cleaned (USE-58)

Since USE-58 every image in an export is a clean copy. The browser removes location, time and device details from each image before writing it into the zip, with the same cleaner the worker uses on stored images (the architect's plan in USE-58, "Agent notes: architect's plan", step 7). A file that is damaged, or whose bytes are not really JPEG, PNG or WebP, can't be cleaned. The owner decided on 7 December 2026 (question 54) that such a file is left out of the export and named in the part's `missing.json`, never exported as it is. The app's own pages redraw every picture they save, so only another client (one using a capture token, or a direct upload) can store such a file. These states are rare.

Only the export page changes. Everything else in [Export (USE-46)](#export-use-46) stands, and the copy this section changes is marked "(USE-58)" there. Where the two differ, this section wins.

Stitch: Export - Part 2 of 5 ready, 3 couldn't download, 2 can't be exported; Export - Finished, 5 images not included. Both phone width, light theme. The other states are in the tables below, in words.

Copy in the tables is exact. Counts have thousands separators, as everywhere on the page.

### Decisions

- **Two kinds of left-out image, counted apart.** "Couldn't download" stays for images that another try can fetch. "Can't be exported" is new, for an image whose whole file arrived but can't be cleaned: another try would fetch the same bytes. It is the same split as the import page's "Couldn't upload" and "Can't be imported".
- **"Try the N again" counts and fetches only images that couldn't be downloaded.** When every image left out of a part can't be exported, there is no try button. An image that can't be exported is never fetched again, so it never counts against the weekly image limit a second time (architect's plan).
- **"Can't be exported" shows only above zero.** "Couldn't download 0" keeps showing, as today. A "Can't be exported 0" row on every part would raise a question that almost never applies.
- **The reason is said plainly, privacy first:** "damaged or not in JPEG, PNG or WebP format, so any location, time or device details in them can't be removed". "Any", because the page can't tell whether such a file holds any. The page never uses the words "clean", "corrupt", "unsupported" or "invalid". The owner knows the result as "location removed" (the add box) and as "no location, time or device details" (this issue).
- **Done keeps one total, renamed "Images not included".** An image left out on purpose is not missing. The line under the total names only the reasons that apply. Plan ready keeps "Images missing", where it means files that weren't found.
- **The explanation says what the images are now.** "Every image, as it was saved" becomes "Every image as it was saved, without location, time or device details". The architect offered this line as optional (plan section 6, item 4). It is taken because the old line no longer describes what is exported, and because the owner should learn it before starting, not from README.txt.
- **Part ready's announcement says what was left out.** When a part is ready, focus moves to "Save part n of M", past the lines under the rows. So the announcement now says how many images couldn't be downloaded and how many can't be exported. This covers download failures too, which USE-46 announced only at Done, so a screen reader user hears of them while "Try the N again" can still help.
- **Building doesn't change.** A file that can't be cleaned is known after its first download, but nothing shows it while the part builds, and the three columns stay three. It first shows when the part is ready, with its reason.
- **No list of the images**, as in USE-46: counts and reasons only, never an item id, title or file name. The ids are in `missing.json`.

### 1. The explanation

| Element | Text |
|---|---|
| What's in it, third line (image icon, `meta`, `muted`) | Every image as it was saved, without location, time or device details |

- Was "Every image, as it was saved". The other two lines, the "not encrypted" warning and the Settings section are unchanged.
- The line ships with the export's cleaning and never before it: until then it would be untrue.
- It makes the same promise as the issue's title. A colour profile, kept whole by the owner's decision of 7 December 2026 (question 55), describes the colour space, not the photo, though an unusual camera or editor can write its own name in it. The plan's update to threat 48 records that.

### 2. Building part n of M

No change. "Couldn't download" counts only images that couldn't be downloaded, and "Images" and "Size" count only images put in the part. An image that can't be exported is neither counted nor announced while the part builds.

### 3. Part ready

Stitch: Export - Part 2 of 5 ready, 3 couldn't download, 2 can't be exported.

Summary rows, in this order:

| Row | Shown | Value |
|---|---|---|
| Items | Part 1 only | 3,012 |
| This part | Always | 246 MB |
| Images in it | Always | 605 |
| Couldn't download | Always | 3. Above zero: `danger`, with the 16px error icon after it |
| Can't be exported | Only above zero | 2, `danger`, with the 16px error icon after it |

Lines under the rows. Each is a 16px error icon, 8px gap, `meta`, `muted`, as today. The first is 12px below the last hairline; the second, when both show, is 8px below the first.

| Line | Count | Text |
|---|---|---|
| Couldn't download (unchanged) | Several | 3 images couldn't be downloaded. Save the part as it is, or try them again first. |
| | One | 1 image couldn't be downloaded. Save the part as it is, or try it again first. |
| Can't be exported (new) | Several | 2 images can't be exported. Their files are damaged or not in JPEG, PNG or WebP format, so any location, time or device details in them can't be removed. Trying again won't help. |
| | One | 1 image can't be exported. Its file is damaged or not in JPEG, PNG or WebP format, so any location, time or device details in it can't be removed. Trying again won't help. |

Buttons, stacked on a phone and side by side from 768px, as today:

| Left out of this part | Buttons, in order |
|---|---|
| Nothing | Save part 2 of 5 (the file name under it), Cancel export. Unchanged |
| Some couldn't be downloaded, whether or not some can't be exported | Save part 2 of 5, Try the 3 again (one: "Try it again"), Cancel export. The number is "Couldn't download" only |
| Only images that can't be exported | Save part 2 of 5, Cancel export. No try button |

- "Try the 3 again" fetches only the images that couldn't be downloaded and builds the part again, as today. Images that can't be exported are not fetched again. After the build they are still counted under "Can't be exported" and still named in the part's `missing.json`.
- An image that is tried again, arrives whole and can't be cleaned moves from "Couldn't download" to "Can't be exported".
- One part: the same rows, lines and buttons, under "Your export is ready", with "Save export".
- The status line and heading don't change: the part is ready.

### 4. Part saved

| Row | Shown | Value |
|---|---|---|
| Parts saved | Always | 2 of 5 |
| Images exported | Always | 1,210 of 2,980 |
| Couldn't download | Always | 3: the whole export so far, as today |
| Can't be exported | Only above zero | 2: the whole export so far, `danger` with the error icon |

No line and no new button: Part ready has just explained both counts.

### 5. Done

Stitch: Export - Finished, 5 images not included.

| Element | Text |
|---|---|
| Summary rows | Items 3,012 / Images 2,975 / Files 5 / Images not included 5 |
| Images not included | Only above zero, `danger` with the error icon. The plan's missing images, plus those that couldn't be downloaded, plus those that can't be exported. Was "Images missing" |
| Paragraph | Unchanged. Its image count is the images in the export |

The line under the rows (16px error icon, `meta`, `muted`, 12px below the rows) names the reasons that apply. Below, "missing" means the plan's missing images plus those that couldn't be downloaded, as in USE-46's line.

| Left out | Text |
|---|---|
| Only missing, several (unchanged) | 4 images couldn't be included: their files were missing or didn't download completely. Their items are in the export, marked as missing an image. |
| Only missing, one (unchanged) | 1 image couldn't be included: its file was missing or didn't download completely. Its item is in the export, marked as missing an image. |
| Only can't be exported, several | 2 images couldn't be included: their files are damaged or not in JPEG, PNG or WebP format, so any location, time or device details in them can't be removed. Their items are in the export, marked as missing an image. |
| Only can't be exported, one | 1 image couldn't be included: its file is damaged or not in JPEG, PNG or WebP format, so any location, time or device details in it can't be removed. Its item is in the export, marked as missing an image. |
| Both | 5 images couldn't be included. 3 files were missing or didn't download completely. 2 files are damaged or not in JPEG, PNG or WebP format, so any location, time or device details in them can't be removed. Their items are in the export, marked as missing an image. |

- In "Both" each sentence takes its own number, so either can be singular: "1 file was missing or didn't download completely." and "1 file is damaged or not in JPEG, PNG or WebP format, so any location, time or device details in it can't be removed." The first number is the total, at least 2.
- "Trying again won't help." is not said at Done: nothing there offers a try.
- An export without images is unchanged: it downloads no image.

### 6. Announcements

Two rows of the USE-46 table change. Every other row, and every rule about the two regions, stays.

| Moment | Region | Text |
|---|---|---|
| A part is ready to save | status | "Part 2 of 5 is ready to save." (one part: "Your export is ready to save."), then, each only above zero and in this order, " 3 images couldn't be downloaded." (one: " 1 image couldn't be downloaded.") and " 2 images can't be exported." (one: " 1 image can't be exported."). One announcement |
| Finished | status | "Export finished.", then, above zero, " 5 images couldn't be included." (one: " 1 image couldn't be included."). The number is the "Images not included" total |

Examples: "Part 2 of 5 is ready to save. 3 images couldn't be downloaded. 2 images can't be exported." and "Your export is ready to save. 1 image can't be exported."

- Never announced: an image found not to clean while the part builds, as no single image is.
- Focus is unchanged. A ready part puts focus on "Save part n of M"; "Try the N again" puts it on the `h1`. Tab goes from "Save part n of M" to "Try the N again", then "Cancel export".

### 7. Phone, desktop, 320px, 200% text and dark theme

- **Phone.** With both lines showing, the top of "Save part 2 of 5" is about 590px down (about 640px on part 1, which adds the Items row): still in the lower half of a 390 by 844 screen, in thumb reach. Buttons stay in the page flow, never pinned.
- **Desktop.** The 640px column. "Save part 2 of 5", "Try the 3 again" and "Cancel export" side by side, as today.
- **320px.** "Can't be exported" and its number stay one row; the lines wrap; nothing scrolls sideways.
- **200% text.** The number drops under "Can't be exported" when the two don't fit, as in every summary row. The can't-be-exported line runs to about ten lines at 320px, and is never cut short or folded away. Icons keep their size and stay level with the first line.
- **Dark theme.** Tokens only. `danger` on `background` is 6.9 to 1 light and 9.1 dark; `muted` 5.6 and 6.9.
- **Not by colour alone.** Each count has its label and the error icon; each line has the icon and words.

### 8. Do not approximate

- "Try the N again" counts and fetches only images that couldn't be downloaded. An image that can't be exported is never in its number and never fetched again.
- No try button when every image left out of a part can't be exported.
- "Can't be exported" in Part ready and Part saved only above zero; "Couldn't download" always, as today.
- The reason exactly: "damaged or not in JPEG, PNG or WebP format, so any location, time or device details in them can't be removed". Never "clean", "corrupt", "unsupported", "invalid" or "unsafe".
- "Trying again won't help." in Part ready's can't-be-exported line, and nowhere at Done.
- Done's row is "Images not included". Plan ready's stays "Images missing".
- The Done line names only the reasons that apply.
- Part ready's announcement carries both counts when they are above zero.
- No item id, title, address or file name of a left-out image on the page, in an announcement or in an attribute.
- "Without location, time or device details" in the explanation only once the export cleans every image.

### 9. For the developer

- **Progress while building.** Count each image toward "Size" and the bar by its planned size, as now, not by the size of its clean copy. Cleaning makes most files a little smaller, and the bar should still reach the end of the part when every image is in. An image left out adds nothing, as now.
- **README.txt** is the developer's (the plan's section 2). Suggested words, so it matches the page:
  - For `images/ITEM-ID.EXT`: "Each image as it was stored, without location, time or device details, comments or thumbnails. The picture itself is not recompressed. The extension comes from the file's own bytes: jpg, png or webp."
  - For `missing.json`, headed "missing.json, in a part where images were left out": "{ "part": n, "missing": [ item ids ] }: images planned for this part that are not in it, because their files didn't download completely, or are damaged or not in JPEG, PNG or WebP format, so any location, time or device details in them couldn't be removed. Those items are still in items.json."
- Whether `missing.json` gives a reason for each id is the architect's choice. The page needs only the two counts.

### Decided by the owner (USE-58)

- **A file that can't be cleaned is left out of the export and named in `missing.json`**, never exported as it is: decided by the owner on 7 December 2026 (question 54).
- What the clean-up drops (question 53) and keeping colour profiles whole (question 55): decided by the owner on 7 December 2026. Nothing on the page depends on them.

## Turning "Don't analyze" on stops waiting items (USE-54)

Turning on "Don't analyze new items" now also covers items still waiting to be read: each becomes "Not analyzed" at once, and the rest of an import already in progress is not analyzed either. While the setting is on, "Try again" on a failed item is paused. Turning the setting off later changes nothing already saved: items stopped this way stay "Not analyzed". The architect's plan is in USE-54 ("Agent notes: architect's plan"); its section 8 lists the nine states covered here.

The owner decided on 6 December 2026 that turning the setting on also stops the rest of an import in progress, and that items stopped this way stay "Not analyzed" after the setting is turned off, with a warning in Settings. The way back for one item at a time is "Analyze this" on its page: see [Analyze this (USE-61)](#analyze-this-use-61). Settings line 2 points to it.

Stitch: Settings - New items, covers waiting items; Item - Image, not analyzed; Import - Running, analysis stopped. All phone width, light theme. "Item - Link, failed, trying again paused" timed out twice in Stitch (see the housekeeping list under [Stitch project](#stitch-project)); it changes one block of the existing "Item - Link, failed" screen and is specified here in words. The other states are in the tables below, in words.

Copy in the tables is exact. The setting's name inside a sentence is in curly double quotes (“Don't analyze new items”), as is "Try again" in Settings line 2.

### Decisions

- **"Try again" is replaced while the setting is on, not disabled and not left to fail.** In its place goes one sentence that says which setting pauses it and why, and a link to Settings. A disabled button cannot be focused and reads as broken. A live button that is known to be refused offers an action that cannot work.
- **The paused sentence never promises that the read will work.** It says what is paused and why, not what turning the setting off would do. Some failed items can never be read, and the page does not know which until it asks.
- **"Setting saved." stays the only confirmation.** No count of stopped items is available without extra work, and a sentence about stopped items would also be said when nothing was waiting. Line 2 under the switch says what turning it on does, before the switch is pressed.
- **The "Not analyzed" paragraph says what is missing, not why.** No reason is stored, so the same words must be true for an item marked "don't analyze" when it was saved and for one the setting stopped while it waited.
- **An import the setting stopped says so, and stops counting.** The page cannot tell items read before the change from items stopped by it, so the Read, Waiting and Not read (Couldn't read before USE-207) counts are replaced by one note.
- **Home draws nothing new.**

| Variant for the item page | Verdict |
|---|---|
| A. Sentence and "Open Settings" in place of the button | **Taken** (designer's recommendation) |
| B. The button shown disabled, with the sentence under it | Not taken. A disabled control cannot be focused or explained, and looks like a fault |
| C. The button as today; pressing it shows the refusal | Not taken. It offers a press that is known to fail. Used only when the setting could not be read (state 5) |

### 1. Settings, the "New items" note

Stitch: Settings - New items, covers waiting items. Layout, sizes and behaviour as [The setting](#the-setting) under USE-25; only helper line 2 changes.

| Element | Text |
|---|---|
| Section label | New items (unchanged) |
| Switch label | Don't analyze new items (unchanged) |
| Helper, line 1 | New items are never sent to an AI provider, and search finds them only by their link and your note. (unchanged) |
| Helper, line 2 (`meta`, `muted`, 4px below) | Turning this on also stops items that are still waiting, including the rest of an import in progress. Turning it off later doesn't analyze them: use “Analyze this” on an item's page for that. While it's on, “Try again” and “Analyze this” are paused. (USE-61) |

- The same line 2 shows whether the switch is on or off, so the owner reads what turning it on does before pressing it.
- While saving, line 2 reads "Saving…", as today.
- Line 2 wraps to as many lines as it needs. At 320px and 200% text the switch keeps its size and stays top-aligned with the label, as today.
- The switch's accessible description stays helper line 1. Line 2 is ordinary text after it in reading order.

### 2. Settings, just turned on

| Moment | What shows and is said |
|---|---|
| Saved, either way | Line 2 returns, and "Setting saved." is announced politely. No change from USE-25 |
| Could not save | "Couldn't change this setting. It is still off. Check your connection and try again." No change. Nothing was stopped: the change and the stopping are one step on the server |

### 3. Item page, failed item, setting on when the page is drawn

Drawn when the page reads the owner's setting as on (`retryPaused` true) and the item is failed and not itself marked "don't analyze". The failed block keeps its status words and paragraph. 16px below the paragraph, where "Try again" would be:

| Part | Spec |
|---|---|
| Wrapper | A `div` with `tabIndex={-1}` and no outline, so script can move focus to it (state 4). Not reachable by Tab |
| Sentence | 16px crossed-eye icon (the one beside "Not analyzed"), `muted`, top-aligned with the first line; 8px gap; text `body-sm`, `muted`. Not `danger`: nothing has gone wrong |
| Link | 4px below the sentence, aligned with its text. "Open Settings": a link element to `/settings`, styled as the text button ("Check now"), `accent`, underlined, at least 44px tall, visible focus ring. Same tab |

| Element | Text |
|---|---|
| Sentence | Trying again is paused while “Don't analyze new items” is on: it would send this item to an AI provider. |
| Link | Open Settings |

- Tab order: "Back", then "Open Settings" (where "Try again" was), then the rest of the page as today.
- A failed item that is itself marked "don't analyze" is unchanged: no button and no paused sentence.
- A failed item whose value is final (`refused`, `gone`, `unsupported`, `not_allowed` or `missing`, USE-207) gets no paused sentence either: turning the setting off would not help it, so nothing suggests it. Its paragraph ends "Trying again won't help."
- The page reads the setting each time it loads. If the browser's Back shows a cached copy after the setting was turned off, the paused sentence can stay until the page loads again. That is acceptable: it offers nothing that fails.
- With the setting off, the page shows "Try again" as today. If the item can never be read, a press gives the existing "This can't be read, and trying again won't help. What you saved is still here."

### 4. Item page, "Try again" pressed, answered `setting_on`

For a page drawn before the setting was turned on (in another tab or on another device), or drawn in state 5.

- The button reads "Starting…" for at least 600ms, as today.
- Then the button is replaced by the block of state 3, with "Not started." at the start of the sentence.
- Focus moves to the wrapper in the same task as the button is removed, before anything is painted, as for `not_retryable`. Its text is read out because it has focus. Nothing goes in the alert region, so it is not read twice.
- The item stays failed and the page does not reload.

| Element | Text |
|---|---|
| Sentence after the refusal | Not started. Trying again is paused while “Don't analyze new items” is on: it would send this item to an AI provider. |
| Link | Open Settings |
| The route's fixed `message` with 409 `setting_on` (for other callers; the page uses its own words above) | Trying again is paused while “Don't analyze new items” is on. |

### 5. Item page, setting could not be read

`retryPaused` is null. "Try again" is drawn as today. A press answered `setting_on` goes to state 4. The page shows no sign that the setting could not be read.

### 6. Item page, the "Not analyzed" paragraph

Stitch: Item - Image, not analyzed. Same place and style as today (`body-sm`, `muted`, no label, no icon). Only the words change: "as you chose when saving" is removed, because it is untrue for an item the setting stopped while it waited.

| Kind | Text |
|---|---|
| Link | Not analyzed. There is no summary, tags or page text, and search finds this only by its link and your note. |
| Image | Not analyzed. There is no summary, tags or text from the image, and search finds this only by your note. |
| Note | Not analyzed. There is no summary or tags. |

The crossed-eye "Not analyzed" in the metadata line is unchanged. The paragraph never says that nothing was sent to an AI provider: a call already under way when the setting was turned on cannot be recalled (threat 27).

### 7. Item page open on a waiting item when the setting is turned on elsewhere

The pending block stays until the page checks again, as today.

| How the check happens | What changes | Said | Focus |
|---|---|---|---|
| "Check now" pressed, and the answer is ready and marked "don't analyze" | The pending block goes; the metadata line gains "Not analyzed"; the paragraph of state 6 shows | Not analyzed (in place of "Ready") | The title, as for "Ready" |
| The tab comes back to the front | The same | Nothing, as today | Unchanged, unless "Check now" had it: then the title |

### 8. Import page, open batch after the setting is turned on

Stitch: Import - Running, analysis stopped.

**What the page needs.** Today the page learns the batch's choice only when the import starts or is continued; the 30-second check returns counts only. To show this state, the check's reply must also carry the batch's current "don't analyze". That is a small addition outside the architect's file list (the check route in `src/lib/import/handlers.ts` reading `imports.skip_ai` with the session client, or the check function). For the developer to confirm with the architect.

**When it applies.** The batch started as analyzed (as the device's record says) and the server now says "don't analyze". A batch that started as "don't analyze" keeps its existing notes.

| Where | What shows |
|---|---|
| Running, Paused (under the progress line, where the analyze note was) | The stopped note |
| Finished, Cancelled (in place of the Reading section and its counts) | The stopped note, 16px below the paragraph, where a not-analyzed batch's note goes |
| Interrupted import found, Continue last import | The stopped note, in place of "This import is analyzed: …" |
| Switch "Also import the 12 that weren't in it" | Helper: "They join this import and follow its choice: not analyzed." |

| Element | Text |
|---|---|
| Stopped note (16px crossed-eye icon, `meta`, `muted`) | Analysis stopped: “Don't analyze new items” was turned on. Images already read keep their descriptions. The rest won't be analyzed, and search won't find them. |
| Announced once, politely, through the page's one status region, when a check first finds the change | Analysis stopped for this import. |

- Once the change is found, the page stops checking (as for a batch that started not analyzed) and updates the device's record, so the interrupted and continue screens show the stopped note later.
- Nothing is announced when the page opens on a batch already known to be stopped. If the device doesn't know yet, the interrupted and continue screens show the analyze note. After "Continue import", the page's first check runs at once, finds the change, swaps in the stopped note and announces "Analysis stopped for this import."
- The 1,000-image limit, upload failures and the other notes are unchanged.

### 9. Home

Nothing new to draw.

- Waiting rows show as ready with "Not analyzed" at home's next answer while it is on screen (USE-336), or on the next load, as any item saved "don't analyze" does.
- The import row disappears on the next load, because nothing of that import waits.
- The "Reading paused" notice (USE-38) disappears when nothing waits, as today.
- Since USE-336, a waiting row on screen fills in by itself. The import row and its counts don't.

### Phone, desktop, dark, 320px and 200% text

- **Desktop:** from 768px the 640px column, as the rest of each page.
- **Dark:** tokens only. `muted` on `background` is 6.9 to 1, `accent` on `background` 9.4 to 1.
- **320px and 200% text:** the paused sentence, the stopped note and Settings line 2 wrap. Icons stay 16px and top-aligned with the first line. "Open Settings" stays at least 44px tall, on its own line.

### Accessibility

- `muted` text on `background`: 5.6 to 1 light, 6.9 dark. The `accent` link: 7.0 and 9.4.
- "Open Settings" is at least 44px tall, has the visible focus ring, and its name is its visible words.
- Nothing is said by colour alone: the paused sentence and the stopped note carry the crossed-eye icon and words.
- Focus never falls to the top of the page when "Try again" goes (state 4), and each announcement is said once.

### Do not approximate

- Settings line 2 word for word: waiting items and the rest of an import are stopped, turning it off later doesn't analyze them, "Analyze this" on an item's page does, and "Try again" and "Analyze this" are paused (USE-61).
- No words that promise turning the setting off will make a failed read work, or that it analyzes anything by itself. The one mention of analyzing a single item is Settings line 2's pointer to "Analyze this".
- The paused state replaces the button. It is never a disabled "Try again".
- "Not started." only after a press.
- The "Not analyzed" paragraphs without "as you chose when saving", and without a claim that nothing was sent.
- An import the setting stopped shows no Read, Waiting or Not read counts (Couldn't read before USE-207).

## Sign-in codes that can't be used against you (USE-31)

Anyone who knows the owner's address can ask the sign-in service for a code or a password reset for it. From USE-31 an address has at most one live code: while a code is live, every request for that address is refused before anything is made or sent, so the code the owner holds keeps working. Every email such a request can cause carries a code, the password-reset email included; requests that arrive at the same moment can each send one, and only one of those codes works. Codes are 10 digits and work for 60 minutes, and a new one can be sent 60 minutes after the last. The architect's plan is in USE-31 ("Agent notes: architect's plan"); its section 6 lists the six states covered here.

The owner decided on 7 December 2026: codes are 10 digits (60); no CAPTCHA (61); a code lives 60 minutes and the request interval is also 60 minutes, with the wording for codes that arrive at the same time (74, replacing the 30 minutes of 59).

**Changed in USE-119.** The owner decided on 9 December 2026 (115, replacing 74): a code lives 10 minutes, a new one can be sent 60 seconds after the last, and it replaces the one before it, so an address no longer keeps one live code for its whole life. Only the words and numbers changed, kept to the fewest that are true: the paragraph, the waiting label, both emails' expiry line and the wait. The waiting label counts down as m:ss, from the design review of PR #113. Each is marked USE-119 below. The layout, the states and the Stitch screens are unchanged; the screens' numbers were already only the text's. Where this section still speaks of a live code that cannot be replaced, it describes USE-31.

Stitch: Sign in - Code, 10 digits, wait 30 minutes; Sign in - Code, service busy; Sign in - Code, service busy, dark; Sign in - Code, short wait (variant, not taken). All phone width, drawn before the change to 60 minutes; the words here are the text. The email step, the wrong-length error and the two emails change words only and are specified here.

Copy in the tables and the email blocks is exact. In the emails, `{code}` stands for the 10 digits; the templates write them one at a time, `{{ slice .Token 0 1 }}` to `{{ slice .Token 9 10 }}`, joined by `&zwnj;` (USE-170; `{{ .Token }}` before).

### Decisions

- **One reply for every outcome of a code request.** Unchanged from USE-12, and still the rule now that the browser asks the sign-in service itself. Sent, already live, no such account, too many requests or any other refusal: the code step shows the same paragraph. Only a request that never reached the service shows "Something went wrong. Check your connection and try again." on the email step, as today.
- **The paragraph says where the code is, not that one was just sent.** Within a minute of the last code a new request sends nothing, so "a code is on its way" would be untrue for someone who asks twice. "You'll find a code in your email" is true either way.
- **Nobody else is mentioned.** No screen and no email says or suggests that someone other than the reader asked for a code. The emails say "If you didn't ask for it", which leaves the judgement to the reader.
- **"Send a new code" waits the service's whole interval, counted down as m:ss:** 60 seconds since USE-119, so it reads "1:00" right after a request, then 0:59 down to 0:01; 60 minutes in USE-31, counted in minutes. See the variant table under [2](#2-send-a-new-code-and-the-wait).
- **"Busy" is not a verdict on the code.** The code was never checked, so the field is not marked wrong: no red, no error icon, the clock icon and `pending` instead, and focus goes to "Sign in", the next thing to press.
- **Ten digits as one unbroken run,** in the email and in the field. Copying with a long press, the mail app's code detection and the browser's code autofill all need one run; a space would make it two words.
- **Both emails have the subject "Your Tuckaway sign-in code".** The working code can be in either, and "try the newest first" must lead the owner to it. The reset email says in its body why it came.
- **"Try the newest code you have first, then any that arrived at the same time."** Requests that arrive at the same moment each send a code, and only the one saved last works (threat 149). QA found the newest email held the working code in only 1 of 6 pairs of requests, and in none of its bursts of 5 or 10, so "Use the newest code you have" alone often pointed to a code that fails. "At the same time" points to something the owner can see in the inbox; the plan's "or the one before if that fails" could point to an expired code from an hour earlier. Decided by the owner on 7 December 2026 (74).

### 1. Code step, the paragraph

Stitch: Sign in - Code, 10 digits, wait 30 minutes. Same place and style as before: 16px below "Check your email", `body-sm`, `foreground`.

| Element | Text |
|---|---|
| Paragraph | If this address has an account, you'll find a code in your email. A code works for 10 minutes, and a new code replaces the one before it. Try the newest code you have first, then any that arrived at the same time. |
| Paragraph in USE-31, replaced in USE-119 | If this address has an account, you'll find a code in your email. A code works for 60 minutes, and no new one is sent while an earlier one still works. Try the newest code you have first, then any that arrived at the same time. |

- Shown after every code request that reached the sign-in service, whatever it answered: after "Send code", after "Send a new code", and after "Change" then "Send code". Nothing on the step changes with the answer.
- It replaces "If this address has an account, a code is on its way. Codes can be requested once a minute."
- It is text only. At 320px and at 200% text it wraps onto many lines; the field and buttons move down and the page scrolls.

### 2. "Send a new code" and the wait

| Variant | What shows | Verdict |
|---|---|---|
| A. Wait the whole interval, 60 minutes | Disabled for 60 minutes after this page's request, counting down in minutes. Stitch: Sign in - Code, 10 digits, wait 30 minutes (drawn at 30) | **Taken** (designer's recommendation). A press during the wait would almost always send nothing, because the live code keeps working until it is used or expires. The 60 matches "A code works for 60 minutes" just above it |
| B. Wait 60 seconds, then explain | Usable after 60 seconds as before, with a line under it: "Pressing this sends nothing until 60 minutes after the last code." Stitch: Sign in - Code, short wait (variant, not taken) | Not taken. It offers a press that is known to do nothing for most of an hour, and the screen after such a press looks the same as after a press that sent a code |

| Moment | Label | State |
|---|---|---|
| Waiting (USE-119) | Send a new code in {m}:{ss}: whole minutes, then the seconds as two digits. Shows "Send a new code in 1:00" right after a request, then "0:59" … "0:01" | Marked `aria-disabled`, never `disabled`: it keeps focus and a press sends nothing. `muted` label |
| Wait over | Send a new code | Usable, `accent` label |
| While sending | Sending… | A **Busy button** ([Components](#components)), as while waiting |

- **Seconds, as m:ss.** Whole minutes, then the seconds as two digits, in tabular figures (`tabular-nums`) so the button's width does not jitter each second. Never rounded up to minutes, and never "seconds" in words. A label that said "1 minute" for all 60 seconds would claim more time than is left for 59 of them, and one that never changes looks stuck while the person waits for an email. USE-31 counted in minutes because seconds ticking for an hour is noise on a calm screen; that does not apply to a 60-second wait. m:ss is USE-12's form, stays short at 320px with 200% text, and works for any wait up to a code's 10 minutes. The page already ticks every 500 ms; the changing label is not announced.
- **The wait is 60 seconds (`RESEND_WAIT_SECONDS`, 3,600 in USE-31), the same as the service's interval,** counted from when this page received the reply to its request. The service saves a new code's time before it replies, so the wait never ends before the service's interval for a code this request sent. After the wait a press can still send nothing, if another code was sent in the meantime; the step then says the same paragraph. If the interval changes, the wait changes with it.
- **It restarts with every request from this page,** as before, including "Change" then "Send code". The email step's "Send code" is never held back, so a mistyped address can always be put right. A request within a minute of the last code for that address sends nothing, and the step says the same paragraph.
- **A reload starts afresh** on the email step, as before.
- **Said once, when the wait ends:** "You can send a new code now." through the existing status region. The changing label is not announced.
- **A code used on another device** no longer reopens the service's interval (USE-119 removed the trigger that did): the other device waits out the rest of the minute, as this page does. Nothing on screen says so.

### 3. Code step, service busy

Stitch: Sign in - Code, service busy; Sign in - Code, service busy, dark.

Shown when the code check is answered `over_request_rate_limit`: the service turned the check away before looking at the code. Every other failure of the check still shows "That code is wrong or has expired."

| Part | Spec |
|---|---|
| Place | Under the code field, where its error goes: 8px below the field. It is the field's Notice (see Text field under [Components](#components)) |
| Look | 16px clock icon, top-aligned with the first line; 8px gap; text in `label` size, weight 400. Icon and text in `pending`. Never `danger` |
| Field | Keeps its border: 1px `border-strong`, or 2px `accent` while focused. Not marked invalid (`aria-invalid` not set). The code stays in it |
| Announced | When it appears, from the field's alert region, as errors are |
| Focus | Moves to "Sign in". It does not move to the field: nothing in it needs changing, and on a phone the keyboard would come back up over the message |
| Cleared | By the next answer to "Sign in", and when a new code is requested, as errors are |

| Element | Text |
|---|---|
| Notice, sign-in service busy | Sign-in is busy right now, so your code wasn't checked. Wait a few minutes, then try the same code again. |

- "Try the same code again": the code was not checked and still works until it expires, and a new code would replace it.
- It does not say why the service is busy or who else is signing in. The README tells the owner what to do if it keeps happening (Attack Mode).
- It is the same for every address and every code, so it reveals nothing about any account.

### 4. Ten-digit codes and the field

| Element | Text |
|---|---|
| Email step, helper | We'll email you a 10-digit code. There is no password. |
| Code field, label | 10-digit code |
| Error, not 10 digits | Enter the 10-digit code from the email. |

The field stays one field in the `code` style (Geist Mono 20px, 0.12em letter spacing), full width, not a box per digit.

| Behaviour | Spec |
|---|---|
| Grouping | None. The digits show as one run, as typed. No space or dash is ever added |
| Spaces and invisible characters | Removed as they arrive, typed or pasted: spaces, tabs, line breaks, non-breaking spaces, zero-width spaces and joiners. The server removes the same before it checks the code. A code pasted with a space in the middle becomes one run |
| Anything else pasted | Kept, so the "not 10 digits" error can say what is wrong. The field never guesses which digits were meant |
| Length limit | None: no `maxlength`. A paste that starts with a space or ends with a line break must not be cut short before the spaces are removed |
| Keyboard | `type="text"` and `inputmode="numeric"`: the number pad on a phone. Not `type="number"`, which drops leading zeros and adds arrows |
| Autofill | `autocomplete="one-time-code"`, so a browser that offers codes from the mail app can fill it. `name="code"`, `autocapitalize="none"`, `spellcheck="false"`, as before |
| When it is checked | When "Sign in" is pressed, as before. Nothing is said while typing |
| Width | Ten digits are 144px wide at the default text size and fit every phone. At 200% text they are 288px, and on a phone the page's margins grow with the text too, so the digits are wider than the field: at 320px it has 190px for text (the field's 16px side padding stays 16px, USE-75). The field keeps its width and its text scrolls inside it, as a long address does in the email field; the caret reaches every digit. In the 400px desktop column they fit |

- An 8-digit code from an old email gets "Enter the 10-digit code from the email.", which points to the new email.

### 5. Sign-in email

Supabase sends HTML only. The plain text below is what the email reads as, and what a mail app that shows text only displays. The template is `supabase/templates/magic_link.html` and, on the hosted project, the "Magic Link" template.

Warning under the code added in USE-165. Code changed so mail apps don't make it a link in USE-170.

| | |
|---|---|
| Subject | Your Tuckaway sign-in code |

Plain text:

```text
Your Tuckaway sign-in code is

{code}

Don't give this code to anyone, even if they say they're from Tuckaway. Anyone who has it can sign in to your account.

It works once and expires 10 minutes after it was sent. A new code replaces the one before it, so if you have more than one code, try the newest first, then any that arrived at the same time.

If you didn't ask for it, you can ignore this email. Nobody can sign in without this code.
```

HTML:

```html
<p>Your Tuckaway sign-in code is</p>
<p style="font-family: Menlo, Consolas, 'Courier New', monospace; font-size: 28px; line-height: 1.2; letter-spacing: 0.12em; word-break: break-all;">{{ slice .Token 0 1 }}&zwnj;{{ slice .Token 1 2 }}&zwnj;{{ slice .Token 2 3 }}&zwnj;{{ slice .Token 3 4 }}&zwnj;{{ slice .Token 4 5 }}&zwnj;{{ slice .Token 5 6 }}&zwnj;{{ slice .Token 6 7 }}&zwnj;{{ slice .Token 7 8 }}&zwnj;{{ slice .Token 8 9 }}&zwnj;{{ slice .Token 9 10 }}</p>
<p><strong>Don't give this code to anyone, even if they say they're from Tuckaway.</strong> Anyone who has it can sign in to your account.</p>
<p>It works once and expires 10 minutes after it was sent. A new code replaces the one before it, so if you have more than one code, try the newest first, then any that arrived at the same time.</p>
<p>If you didn't ask for it, you can ignore this email. Nobody can sign in without this code.</p>
```

- The code is the 10 digits, whole, on a line of its own: no spaces, no link, no image. No colour is set anywhere, so the mail app's own text colour works in its light and dark modes. `word-break: break-all` lets the code wrap only when it is wider than the screen, as at 200% text in a mail app. A copy is the 10 digits and the 9 invisible separators between them, which the code field ignores, as the owner accepted on USE-170.
- **Since USE-170** the code is printed one digit at a time, with an invisible zero-width non-joiner (`&zwnj;`) between each two, because Gmail on the web took the 10 digits for a phone number and made them a link. The look is unchanged: one run of 10 digits, no grouping, every gap today's 0.12em, the same font, size, weight and baseline, and no colour, background or box. A copy holds the digits and the invisible separators, which the code field drops. Nothing hidden is added near the code.
- **The warning sits directly under the code (USE-165),** where the reader is looking when someone asks for the code, and where it shows next to the code in a notification or the inbox preview. A normal paragraph, the size of the rest of the email; only its first sentence is bold, with `<strong>`, so it stands out without colour. No icon, box, capitals or "Warning:" label, no digits and no web address. "Even if they say they're from Tuckaway" holds because Tuckaway never asks anyone for their code (the owner's confirmation on USE-165). Its words, straight apostrophes included, are the owner's approved text.
- "Expires 10 minutes after it was sent" (60 in USE-31), not "in 10 minutes": the email may be read later than it was sent, and the service counts from the sending.
- "Try the newest first, then any that arrived at the same time": requests that arrive together each send a code, and only one of them works (threat 149).

### 6. Reset email

The password-reset email now carries the sign-in code, so a reset request from anyone puts a working code in the owner's inbox instead of only starting the wait. The template is `supabase/templates/recovery.html` and, on the hosted project, the "Reset Password" template. It replaces USE-29's notice, which had no code.

Warning under the code added in USE-165. Code changed so mail apps don't make it a link in USE-170.

| | |
|---|---|
| Subject | Your Tuckaway sign-in code (was "Tuckaway has no passwords to reset") |

Plain text:

```text
Your Tuckaway sign-in code is

{code}

Don't give this code to anyone, even if they say they're from Tuckaway. Anyone who has it can sign in to your account.

It works once and expires 10 minutes after it was sent. A new code replaces the one before it, so if you have more than one code, try the newest first, then any that arrived at the same time.

This code was sent because a password reset was asked for. Tuckaway has no passwords, so there is nothing to reset.

If you didn't ask for this, you can ignore this email. Nobody can sign in without this code.
```

HTML:

```html
<p>Your Tuckaway sign-in code is</p>
<p style="font-family: Menlo, Consolas, 'Courier New', monospace; font-size: 28px; line-height: 1.2; letter-spacing: 0.12em; word-break: break-all;">{{ slice .Token 0 1 }}&zwnj;{{ slice .Token 1 2 }}&zwnj;{{ slice .Token 2 3 }}&zwnj;{{ slice .Token 3 4 }}&zwnj;{{ slice .Token 4 5 }}&zwnj;{{ slice .Token 5 6 }}&zwnj;{{ slice .Token 6 7 }}&zwnj;{{ slice .Token 7 8 }}&zwnj;{{ slice .Token 8 9 }}&zwnj;{{ slice .Token 9 10 }}</p>
<p><strong>Don't give this code to anyone, even if they say they're from Tuckaway.</strong> Anyone who has it can sign in to your account.</p>
<p>It works once and expires 10 minutes after it was sent. A new code replaces the one before it, so if you have more than one code, try the newest first, then any that arrived at the same time.</p>
<p>This code was sent because a password reset was asked for. Tuckaway has no passwords, so there is nothing to reset.</p>
<p>If you didn't ask for this, you can ignore this email. Nobody can sign in without this code.</p>
```

- The first four paragraphs are the sign-in email's, word for word, the code drawn the same way and the warning in the same place, so the two emails look alike in the inbox and in a notification: the code is what matters there.
- "Was asked for" names nobody. The owner may have asked (the README's check after deploying does), or not.
- A subject without "sign-in code" would hide the newest code from someone looking for it.

### Where the words go

| Words | Where |
|---|---|
| Paragraph, busy notice, "not 10 digits" error, the wait | `src/lib/auth/sign-in-state.ts` (`CODE_SENT_MESSAGE`, a new busy constant, `CODE_FORMAT_MESSAGE`, `RESEND_WAIT_SECONDS` = 60 since USE-119, 3600 in USE-31) |
| Email step helper, field label, the waiting label as m:ss in tabular figures | `src/app/sign-in/sign-in-form.tsx` |
| Sign-in email | `supabase/templates/magic_link.html`; subject unchanged in `supabase/config.toml` |
| Reset email | `supabase/templates/recovery.html`; its subject in `supabase/config.toml`, where the comment that groups it with the notices that carry no code must change |
| Hosted templates and "8-digit", "10 minutes" | The README's hosted settings table (the "Magic Link" and "Reset Password" rows), its line that only the sign-in email may contain a code, and the sign-in steps (architect's plan, section 7) |

### Unchanged

- The email step: heading, field, "Send code" and "Sending…", the padlock line, and its two errors.
- "That code is wrong or has expired." for every failure of the check other than busy.
- "Change", the address line, "Sign in" and "Signing in…", the USE-48 lines above the heading, and the line shown on the way to a share.
- Layout, sizes, the `code` style and the desktop column.

### Phone, desktop, dark, 320px and 200% text

- **Desktop:** the 400px column, starting 20% down the window, as before.
- **Dark:** tokens only. Stitch: Sign in - Code, service busy, dark. The busy notice is `pending` `#E0B565` on `#1A1714`, 9.3 to 1; the waiting label is `muted` `#A99F92`, 6.9 to 1.
- **320px and 200% text:** the paragraph and the busy notice wrap, and the clock icon stays 16px, aligned with the first line. "Send a new code in 1:00" wraps onto as many lines as it needs ("in 60 minutes" took four at 320px) and the button grows; it never clips its label. The code field scrolls its text, as above.

### Accessibility

- Contrast: the busy notice 6.7 to 1 light and 9.3 dark; the waiting label 5.6 and 6.9; the paragraph 16.0 and 14.8.
- Not by colour alone: busy has the clock icon and its own words and leaves the field's border alone; the wrong-code error keeps its error icon, red border and words.
- Focus: after busy, "Sign in"; after a wrong or wrong-length code, the field, as before. After a reply, focus is never left on the page itself.
- Announcements: the busy notice once, from the alert region; "You can send a new code now." once, when the wait ends. The code is never announced and never written into any attribute other than the field's value.
- Touch targets: unchanged, 52px and 48px buttons and the 44px "Change".

### Do not approximate

- The paragraph word for word. Nothing on the code step changes with the service's answer to a code request.
- No words, on screen or in either email, that say or suggest that someone else asked for a code.
- The busy notice is never red and never marks the field as wrong, and focus goes to "Sign in".
- "Send a new code" waits the service's whole interval, 60 seconds since USE-119, counted down as m:ss in tabular figures: "1:00", then "0:59" … "0:01". Never rounded to minutes, never "seconds" in words.
- One run of 10 digits: no grouping in the field or the email, no `maxlength`, spaces and invisible characters removed.
- Both emails: the subject "Your Tuckaway sign-in code", the code whole on a line of its own with no grouping and no colour, the warning directly under it word for word with only its first sentence bold (USE-165), no link, "expires 10 minutes after it was sent" (USE-119), "A new code replaces the one before it, so if you have more than one code, try the newest first, then any that arrived at the same time".

### Open points (USE-31)

- **Threat 149's wording** is settled: the code step and both emails name codes that arrived at the same time (see Decisions above; the owner's decision 74).
- **The code shows in the email's preview line and in phone notifications,** as it does today, for up to 10 minutes since USE-119 (60 in USE-31). That lets the owner read it without leaving Tuckaway, and lets anyone who can see the phone's lock screen read it too. Moving the code below a longer first paragraph would keep it out of previews, at the cost of opening the email at every sign-in. Not changed. Accepted by the owner on 7 December 2026 (72), for up to 60 minutes with decision 74, and up to 10 since decision 115. Android's "hide sensitive content" setting for notifications keeps it off the lock screen (USE-26's post-deploy list).
- **Ten digits in a row can look like a phone number** to some mail apps, which may underline the code and offer to call it. Copying still works with a long press. QA to check on the owner's Android phone, in Gmail. **Fixed in USE-170:** Gmail on the web did make it a `tel:` link (found by the owner on 17 December 2026); the code is now printed with an invisible separator between its digits (§5).
- **Fixed in USE-75:** the text field's side padding was 1rem until it was focused and 15px when focused or in error, so at large text sizes the text jumped sideways when the field took focus, and at 320px with 200% text the app code's sixth digit was hidden while the field was not focused. It is now 16px, in px, at rest, in the text field, the text area (the add sheet) and the edit sheet's title and add fields (see Text field under [Components](#components)).

## Authenticator app second step (USE-49)

The owner can turn on a second step at sign-in: after the code from their email, a 6-digit code from an authenticator app on their phone. While it is on, a sign-in that has given only the email code reaches nothing until it gives the app code. The mechanics are in the architect's plan in USE-49 ("Agent notes: architect's plan"); its section 6 lists the screens and states covered here.

The owner decided on 7 December 2026: the rule lives in the database and the app (76); the app code must follow the email code within 15 minutes, and turning it on needs a sign-in in the last 15 minutes (77); one authenticator per account, and turning it off needs a current code (78), given by the session that turns it off, which signs out the other devices (96, which amends 78); notice emails only with the owner's own mail provider (79); threats 152, 153 and 159 accepted (80, 81 and 84); capture tokens keep working, and creating, listing or revoking them needs both codes (82); the setup suggests a second device or a password manager for the key (83).

Built in USE-49 (see [Built in USE-49](#built-in-use-49)). It builds on USE-31's PR #60 (60-minute email codes) and changes nothing on its email step or code step.

Stitch, phone width and light theme unless the title says otherwise: Sign in - App code; Sign in - App code, lost authenticator app open; Sign in - App code, timed out; Sign in - App code, service busy, dark; Settings - Sign-in, authenticator app off; Settings - Sign-in, authenticator app on, just turned on; Settings - Turn on authenticator app, sign in again first; Settings - Add to authenticator app, phone; Settings - Add to authenticator app, QR first (variant, not taken); Settings - Add to authenticator app, desktop; Settings - Enter the code from your app, wrong code; Settings - Turn off authenticator app. All twelve were checked by eye; where they differ from this section is under [Stitch drift](#stitch-drift). The other states are in the tables below, in words.

Copy in the tables is exact. `{n}` is a number written in digits, `{date}` a date such as 7 Dec 2026, and `{address}` the email address of the sign-in.

### Decisions

- **The owner's words.** "Authenticator app", "a code from your authenticator app", "6-digit code" and "setup key". Never "two-factor", "2FA", "MFA", "TOTP", "factor", "one-time password" or "second step" on screen: the last is the team's word, not the owner's.
- **Its own section, "Sign-in", between "Capture tokens" and "Account"** (designer's decision). It is easy to find, and it sits next to the two things its screens talk about: capture tokens, and "Sign out everywhere".
- **Buttons, not a switch.** Turning it on takes several steps and a code, and a switch may only show what the server holds (USE-25). "Turn on" and "Turn off" open sheets.
- **Nothing changes before the email code is checked.** The email step and the code step stay as USE-31 has them, for every address. Only after a correct email code does an account with the authenticator app on go on to `/sign-in/app-code`. No screen tells anyone which address has an account or an authenticator app.
- **What happens is said before a key exists.** The first view of the turn-on sheet says that other devices will be signed out and that capture tokens keep working, before any setup key is made. The owner can back out, or follow "See your capture tokens", with nothing left to clean up.
- **On a phone the setup leads with "Add to authenticator app"; on a computer, with the QR code.** A phone cannot scan its own screen. The variants are under [2b](#2b-add-tuckaway-to-your-authenticator-app).
- **A sign-in more than 10 minutes old is renewed before setup starts.** Decision 77 refuses the last step of a setup more than 15 minutes after the email sign-in. Asking at 10 leaves at least 5 minutes to finish, so a setup rarely fails at its last step. The screens give no number for this; they say "a recent sign-in".
- **No backup codes.** The screens say so where it matters, and suggest keeping the key on a second device or in a password manager (decision 83). Since USE-221, "Lost your authenticator app?" tells the person how to ask whoever runs this Tuckaway, by email from the account's own address, instead of pointing to the README.
- **The app code field is USE-31's code field with 6 digits.** Busy is a notice, never an error. A request that failed shows an error line above the button and leaves the field unmarked. After either, the words ask for "the newest code from your app": the code changes every 30 seconds, so "try the same code again" would be wrong here.
- **No wording names anyone else.** Where something may not have been the owner's doing, the words leave the judgement to the reader: "If you didn't expect this", "If you didn't do this".

### 1. Settings, the "Sign-in" section

Stitch: Settings - Sign-in, authenticator app off; Settings - Sign-in, authenticator app on, just turned on.

It is the sixth section; "Account" becomes the seventh (see [Settings page order](#settings-page-order)).

| Element | Measurement and style |
|---|---|
| Section label | 40px below the token list, as between every section. `caps`, `muted`, hairline below. An `h2`, also focusable from code (`tabindex="-1"`, no outline) |
| Line 1 | 16px below the hairline. `body` weight 500, `foreground` |
| Line 2 | 4px below. `meta`. Off: the word alone, `muted`, no icon. On: a 16px padlock icon, 8px gap, the words in `foreground` |
| Done line, when one shows | 12px below line 2. See the done lines below |
| Paragraph | 12px below line 2, or below the done line. `body-sm`, `muted` |
| Button | 16px below. **Button, outlined**, 48px tall, as wide as its label plus 16px side padding, left aligned, at every width, as "Sign out everywhere" is |
| New phone line, on only | 16px below the button. `meta`, `muted` |
| "Lost your authenticator app?", on only | 4px below. The disclosure (see [8. New parts](#8-new-parts)); its panel is under [5. A lost phone](#5-a-lost-phone) |

16px side margins on a phone; from 768px, the 640px column of the rest of settings.

| Element | Text |
|---|---|
| Section label | Sign-in |
| Line 1 | Authenticator app |
| Line 2, off | Off |
| Line 2, on | On since {date} |
| Paragraph, off | When it's on, signing in also asks for a 6-digit code from an authenticator app on your phone, after the code from your email, so your email alone isn't enough to get in. |
| Paragraph, on | Signing in needs the code from your email, then the 6-digit code from your authenticator app. |
| Button, off | Turn on |
| Button, on | Turn off |
| New phone line | Moving to a new phone? Turn this off with a code from your old phone, then turn it on again with the new one. |
| Disclosure | Lost your authenticator app? |

- **The buttons' accessible names** are "Turn on authenticator app" and "Turn off authenticator app": the visible words first, then " authenticator app" as visually hidden text.
- **"On since"** is the day the authenticator app was turned on: day, month and year, in a `time` element.
- **The state is the server's.** The page is drawn with it, and the section never guesses.

| State | What shows |
|---|---|
| Loading (the settings page is being read) | The section label, then a `sunken` bar 56px tall in place of the lines, as "New items" has. No paragraph and no button |
| Off | Stitch: Settings - Sign-in, authenticator app off |
| On | Line 2 "On since {date}", the "on" paragraph, "Turn off", the new phone line and the disclosure |
| Could not read whether it is on | In place of line 2, the paragraph and the button: the error line (16px error icon, `label`, `danger`) "Couldn't check whether the authenticator app is on. Check your connection and try again.", then an outlined "Try again" 12px below, as wide as its label, with the accessible name "Try again to check the authenticator app". Never drawn as Off |
| "Try again" while it asks | "Try again" is `aria-disabled` and keeps focus |
| "Try again" found the session gone | The house message, "You've been signed out. Sign in again to continue.", and the text link "Sign in again" |
| Just turned on, just turned off, setup cancelled | The state, with its done line. Stitch: Settings - Sign-in, authenticator app on, just turned on |
| Out of date | Home's notice replaces the page, as today |

**Done lines.** The look of USE-48's done line on sign-in: a 16px icon, 8px gap, line 1 in `label` weight 500 `foreground`, line 2 in `meta` `muted` under line 1's text. No box, no close button, no fading. A done line stays until the page is left or reloaded, or until "Turn on" or "Turn off" is pressed again.

| After | Icon | Line 1 | Line 2 |
|---|---|---|---|
| Turning on | check circle | Turned on. | Your other devices are signed out. Each one needs both codes to get back in. |
| Turning off | check circle | Turned off. | Your other devices are signed out. Each one needs only a new code from your email to get back in. You can delete the Tuckaway entry from your authenticator app. |
| Closing the setup after a key was shown | info circle | Setup cancelled. Nothing changed. | If you added Tuckaway to your authenticator app, delete that entry. Its codes won't work. |

- **After turning on or off,** 8px below the done line, a key-icon line in `meta` `muted` carries USE-48's token line, counted from the list the page already holds: "Your {n} active capture tokens keep working. Revoke any you don't recognize." One token: "Your 1 active capture token keeps working. Revoke it if you don't recognize it." None: "You have no active capture tokens." List not read: "Capture tokens keep working. Revoke any you don't recognize." Under it, except with none, the underlined text button "See your capture tokens", which scrolls the "Capture tokens" heading to the top and focuses it, as in USE-48.
- **Closing before any key was shown** (on the first view of the turn-on sheet, or after the key could not be made) shows no done line: nothing was made.

**Capture tokens with the authenticator app on** (decision 82). The token section does not change. Settings opens only for a sign-in that has given both codes, so creating, listing and revoking work as before, and tokens keep saving. If this browser's session ends while the page is open (turning the authenticator app on from another device signs this one out), each token action shows its existing "You've been signed out. Sign in again to continue." A sign-in that has given only the email code never sees the list: every page sends it to the app-code step.

### 2. Turning it on

One Sheet, which opens as soon as "Turn on" is pressed; from 768px, the 480px dialog. It has four views, and each replaces the one before inside the same sheet, as the token sheet's steps do.

#### 2a. Turn on the authenticator app?

Stitch: Settings - Turn on authenticator app, sign in again first (the form shown when the sign-in is old).

An alert dialog laid out as USE-48's confirmation: header row; 12px; paragraph, `body-sm` `foreground`; 12px; lines, 8px apart, each a 16px icon aligned with its first line and text in `meta` `muted`; the sign-in paragraph when it shows; the error area; 24px; primary button, full width; 12px; outlined "Cancel", 48px, full width.

| Element | Text |
|---|---|
| Heading | Turn on the authenticator app? |
| Paragraph | Once it's on, signing in needs the code from your email and then a 6-digit code from an authenticator app on your phone. |
| Line, clock icon | When you turn it on, your other devices are signed out the next time they load anything, and each needs both codes to get back in. An import running on one of them stops, and what it already saved stays. |
| Line, key icon | USE-48's token line, in its four forms (see the done lines above) |
| Token link, except with no active tokens | See your capture tokens |
| Sign-in paragraph, 16px info icon, `body-sm` `foreground`, 16px below the lines. Only when this session's email sign-in is more than 10 minutes old | Turning it on needs a recent sign-in. You'll sign in again with a code from your email first, then come back here. |
| Line, upload icon. Only with the sign-in paragraph, only while an import is running or paused on this device, and only if signing in again signs this device out (see [For the architect and developer](#for-the-architect-and-developer-use-49)) | The import running on this device stops. Items it already saved stay. |
| Primary button | Continue |
| Primary button, with the sign-in paragraph | Sign in again |
| Outlined button | Cancel |
| Close button, accessible name | Close |

- **Focus** starts on "Cancel", as in every confirmation that states consequences. The dialog is named by its heading and described by its paragraph and the lines that show, in order; the token link is not in the description.
- **"Cancel", the close button, Escape and a tap on the scrim** close it and change nothing. No done line: no key was made. Focus returns to "Turn on".
- **"See your capture tokens"** closes it and shows the token section, as in USE-48. Nothing was made, so nothing is lost.
- **"Continue"** moves to 2b, which asks the server for a key. The key is made only now.
- **"Sign in again"** goes to the email step of sign-in. After the email code the owner is back on Settings, with the "Sign-in" heading at the top of the screen and focused. "Turn on" then shows "Continue".
- **The age** is checked in the browser when "Turn on" is pressed, from the time of this session's email sign-in, which the page is drawn with; a page that does not know the time treats the sign-in as old. The server checks again when 2b asks for a key. If it finds the sign-in too old, the sheet comes back to this view with the sign-in paragraph, and focus goes to "Sign in again".

#### 2b. Add Tuckaway to your authenticator app

Stitch: Settings - Add to authenticator app, phone; Settings - Add to authenticator app, desktop.

| Variant | What shows | Verdict |
|---|---|---|
| A. QR code first, everywhere | The QR code leads; "Can't scan?", the key and "Copy setup key" follow; on a phone, "Add to authenticator app" is a text button under them. Stitch: Settings - Add to authenticator app, QR first (variant, not taken) | Not taken for phones. The app is used mostly on a phone, and a phone cannot scan its own screen, so the first thing shown would be the one thing that cannot work there. Its order, without the link, is the computer layout |
| B. Adapts to the device | On a phone: "Add to authenticator app" first, then the key and "Copy setup key", with the QR code folded behind "Show a QR code for another device". On a computer: the QR code first, then the key. Stitch: Settings - Add to authenticator app, phone, and Settings - Add to authenticator app, desktop | **Taken** (designer's recommendation). Each device leads with the way that works on it, and the other ways are one step away |

"Phone" means a device whose main pointer is a finger (`pointer: coarse`), not a screen width: a narrow window on a computer still leads with the QR code, and a tablet leads with the link.

Phone, top to bottom: header row; 12px; paragraph, `body-sm` `foreground`; the unfinished-setup line, 16px below, when it shows; 16px; "Add to authenticator app", **Button, outlined**, full width, 48px, with a 20px open-in-another-app icon before the label; 8px; fallback line, `meta` `muted`; 20px; label "Setup key", `label` weight 500; 8px; the [setup key box](#8-new-parts); 12px; "Copy setup key", outlined, full width, 20px copy icon; 8px; the copy result line, one line in `label` size, its height kept while empty; 16px; backup line, 16px info icon, `body-sm` `foreground`; 4px; the "Show a QR code for another device" disclosure, indented with the backup line's text; when it is open, the [QR plate](#8-new-parts) 8px below it; 24px; "Next", primary, full width.

Computer, top to bottom: header row; 12px; paragraph; the unfinished-setup line when it shows; 16px; the QR plate; 12px; the "Can't scan?" line, `meta` `muted`; 20px; label "Setup key"; 8px; the key box; 12px; "Copy setup key"; 8px; the copy result line; 16px; backup line; 24px; "Next". No link and no QR disclosure.

| Element | Text |
|---|---|
| Heading | Add Tuckaway to your authenticator app |
| Paragraph, phone | Use the authenticator app on your phone. Any app that makes 6-digit sign-in codes will do. |
| Paragraph, computer | Scan this code with the authenticator app on your phone. Any app that makes 6-digit sign-in codes will do. |
| Unfinished-setup line, 16px info icon, `body-sm` `foreground`. Only when the server removed an unfinished setup to make this one | If your app already has a Tuckaway entry from a setup you didn't finish, delete it. This is a new key, so that entry's codes won't work. |
| Link, phone | Add to authenticator app |
| Fallback line, phone | If no app opens, copy the setup key below and add it in your app by hand. |
| "Can't scan?" line, computer | Can't scan? Add the setup key below in your app by hand. |
| Label | Setup key |
| Copy button | Copy setup key |
| Copy result, worked (16px check icon, `foreground`) | Copied. Paste it into your authenticator app. |
| Copy result, failed (16px error icon, `danger`) | Couldn't copy. Press and hold the key to select it, then copy it yourself. |
| Backup line | Keep a backup: add the same key to a second device or a password manager too. Then losing your phone won't lock you out. |
| QR disclosure, phone | Show a QR code for another device |
| QR image, `alt` | QR code for adding Tuckaway to an authenticator app |
| Primary button | Next |
| Close button, accessible name | Close |

| State | What shows |
|---|---|
| Making the key | Under the paragraph, "Getting your setup key…" in `meta` `muted`. In place of the link, the key and the QR code: `sunken` blocks the size of what they stand for (on a phone a 48px bar and a 96px block; on a computer a 216px square and a 96px block). No "Copy setup key" and no "Next". The close button works |
| Could not make the key, no usable answer | In place of the blocks: the error line "Couldn't get a setup key. Nothing changed. Check your connection and try again.", and 12px below it an outlined "Try again", as wide as its label |
| Could not make the key, a server error | "Couldn't get a setup key. Nothing changed. Something went wrong on our side. Try again." and "Try again" |
| Signed out | "You've been signed out, so the authenticator app is still off. Sign in again to continue." and the text link "Sign in again" |
| Sign-in too old | Back to 2a, with the sign-in paragraph |
| Already on (turned on in another tab meanwhile) | The sheet closes, the section shows On, and "The authenticator app is already on." is said politely |
| Account changed | Home's out-of-date notice replaces everything; its paragraph gains "The authenticator app wasn't turned on." |

- **Shown once.** The key and the QR code exist only in this sheet. On 2b and 2c a tap on the scrim and Escape do nothing. The close button gives the setup up: the unfinished setup is removed, the sheet closes, focus returns to "Turn on", and the section shows "Setup cancelled. Nothing changed." A new setup makes a new key.
- **Switching apps is not leaving.** Opening the authenticator app, by the link or by hand, and coming back finds the sheet as it was: the same view, the same key, the same QR code and whatever was typed. Nothing acts on the page becoming hidden. Only leaving the page inside the app (Next.js hides it, as with the token sheet) or a reload gives the setup up; the key is dropped, and the QR code's `blob:` address is revoked. Closing the sheet gives the setup up too. The sheet then slides away still showing the key and the QR code, for 180ms (100ms with reduced motion), and takes no taps or focus while it does. They are gone once it has slid away, and at once if the page is left or hidden, or "Turn on" starts a new setup. The code's `blob:` address is revoked by the end of the slide. If the phone reloads the app while it is in the background, the setup is gone, and the next "Turn on" shows the unfinished-setup line.
- **The link** is an `otpauth://` address, the same one the QR code holds, issued by the sign-in service. It opens whichever app on the phone handles such addresses, which offers to add Tuckaway. If no app does, nothing happens, so the fallback line sits right under it. The address is in the link's `href` and nowhere else: never in Tuckaway's own address bar, a log, storage or an announcement. The link's accessible name is its visible label.
- **The QR code** is the image the sign-in service draws, shown only as an `img` whose `src` is a `blob:` address, never as markup.
- **"Copy setup key"** copies the key without the spaces between its groups. The result line works as the token's does: success is said politely and failure as an alert, and if the browser gives no answer within 3 seconds the failure shows. The button keeps its label and can be pressed again.
- **"Next"** goes to 2c. Nothing is checked yet.
- Focus goes to the heading when this view appears.

#### 2c. Enter the code from your app

Stitch: Settings - Enter the code from your app, wrong code.

Header row; 12px; paragraph, `body-sm` `foreground`; 16px; the [app code field](#the-app-code-field); the error area, 12px above the primary button, empty until a request fails; 24px; primary button, full width; 12px; outlined "Back", 48px, full width.

| Element | Text |
|---|---|
| Heading | Enter the code from your app |
| Paragraph | Enter the 6-digit code your authenticator app now shows for Tuckaway. Turning it on signs out your other devices. |
| Field label | 6-digit code |
| Primary button | Turn on |
| Primary button while working | Turning on… |
| Outlined button | Back |

| Answer to "Turn on" | What shows |
|---|---|
| Not 6 digits | Field error: "Enter the 6-digit code from your authenticator app." Focus goes to the field |
| Wrong code | Field error: "That code is wrong or has expired. Enter the code your app shows now." Focus goes to the field |
| Wrong code again, in this sheet | Field error: "That code is wrong or has expired too. Check that your phone sets its time automatically, and that the code is from the Tuckaway entry you just added." |
| Busy | Field notice (clock icon, `pending`, field not marked): "Sign-in is busy right now, so your code wasn't checked. Wait a minute, then try the newest code from your app." Focus goes to "Turn on" |
| Done | The sheet closes. The section shows On with the "Turned on." done line, and focus goes to that line (`tabindex="-1"`, no outline) |
| Already on | As in 2b |
| Too late | View 2d, "Setup took too long" |
| The setup is gone (replaced by one started in another tab, or cancelled there) | View 2d, "Setup ended" |
| Signed out | Error area: "You've been signed out, so the authenticator app is still off. Sign in again to continue." with the text link "Sign in again" below it |
| Account changed | Home's out-of-date notice replaces everything; its paragraph gains "The authenticator app wasn't turned on." |
| A server error | Error area: "Couldn't turn on the authenticator app. Nothing changed. Something went wrong on our side. Try again." |
| No usable answer | The page asks for the state once, as USE-48 does. Still off: "Couldn't turn on the authenticator app. Nothing changed. Check your connection, then try the newest code from your app." Now on: as Done. Still not known: "Couldn't reach Tuckaway, so it isn't known whether the authenticator app was turned on. When you're back online, reload this page to see." |

- **While "Turning on…" shows,** both buttons and the close button are `aria-disabled`, nothing closes the sheet, and a second press sends nothing. Focus stays on the primary button.
- **"Back"** returns to 2b with the same key, and the code typed is dropped. Focus goes to 2b's heading.
- **"Again"** counts wrong codes in this sheet only. It says nothing about limits: there is no lock-out (threat 152).
- Focus goes to the field when this view appears.

#### 2d. Setup took too long, and Setup ended

The setup cannot be finished. An alert dialog: header row; 12px; paragraph, `body-sm` `foreground`; 12px; lines as in 2a; 24px; primary button, full width; 12px; outlined "Close", 48px, full width. Focus goes to the heading.

| Element | Setup took too long | Setup ended |
|---|---|---|
| Heading | Setup took too long | Setup ended |
| Paragraph | Turning on the authenticator app has to be finished within 15 minutes of signing in, so it is still off. | This setup can't be finished, because it was replaced by a newer one or cancelled. The authenticator app is still off. |
| Line, info icon | Delete the Tuckaway entry you just added to your app. The next setup gives you a new key. | Delete the Tuckaway entry you added for it. The next setup gives you a new key. |
| Line, upload icon, as in 2a | The import running on this device stops. Items it already saved stay. | (none) |
| Primary button | Sign in again | Start again |
| Outlined button | Close | Close |

- "Sign in again" works as in 2a. "Start again" goes back to 2b for a new key, or to 2a with the sign-in paragraph if the sign-in has become too old.
- "Close", the close button, Escape and the scrim close the sheet. No done line shows: this view has already said what to do.

### 3. Turning it off

Stitch: Settings - Turn off authenticator app.

Header row; 12px; paragraph, `body-sm` `foreground`; 12px; two lines as in 2a (16px icon, `meta` `muted`, 8px apart); 16px; the app code field; the error area; 24px; primary button, full width; 12px; outlined "Cancel", 48px, full width.

| Element | Text |
|---|---|
| Heading | Turn off the authenticator app? |
| Paragraph | Enter the 6-digit code your authenticator app shows for Tuckaway. Signing in will then need only the code from your email. Turning it off signs out your other devices. |
| Line, clock icon | When you turn it off, your other devices are signed out the next time they load anything, and each needs a new code from your email to get back in. An import running on one of them stops, and what it already saved stays. |
| Line, key icon | USE-48's token line, in its four forms (see the done lines above), without the link |
| Field label | 6-digit code |
| Primary button | Turn off |
| Primary button while working | Turning off… |
| Outlined button | Cancel |
| Close button, accessible name | Close |

| Answer to "Turn off" | What shows |
|---|---|
| Not 6 digits, wrong code, busy | As in 2c |
| Wrong code again, in this sheet | Field error: "That code is wrong or has expired too. Check that your phone sets its time automatically. If your app has more than one Tuckaway entry, try the newest." |
| Done | The sheet closes. The section shows Off with the "Turned off." done line, its token line and "See your capture tokens" (except with no active tokens), and focus goes to the done line |
| Already off | The sheet closes, the section shows Off, and "The authenticator app is already off." is said politely |
| Signed out | Error area: "You've been signed out, so the authenticator app is still on. Sign in again to continue." and the text link "Sign in again" |
| Account changed | Home's out-of-date notice replaces everything; its paragraph gains "The authenticator app wasn't turned off." |
| A server error, nothing changed | Error area: "Couldn't turn off the authenticator app. Nothing changed: it's still on. Something went wrong on our side. Try again." |
| A failure after the other devices were asked to sign out (`failed_after_signout`) | Error area: "Couldn't turn off the authenticator app: it's still on. Your other devices may have been signed out. Try again with the newest code from your app." |
| No usable answer | The page asks for the state once. Still on: "Couldn't turn off the authenticator app: it's still on. Your other devices may have been signed out. Check your connection, then try the newest code from your app." Now off: as Done. Still not known: "Couldn't reach Tuckaway, so it isn't known whether the authenticator app was turned off. When you're back online, reload this page to see." |

- **Each error is said as an alert,** in the same words, except account changed, which is read from the out-of-date notice's heading ([Components](#components)). Not 6 digits, wrong, wrong again, busy, signed out, account changed and already off are unchanged: the code is checked before anything changes.
- **When it works,** "Turned off. Your other devices are signed out. Each one needs only a new code from your email to get back in. You can delete the Tuckaway entry from your authenticator app." is said politely, once.
- **A primary button, not a danger button:** it can be undone by turning the authenticator app on again. The code is what keeps it from happening by accident.
- **Focus goes to the field** when the sheet opens. The dialog is named by its heading and described by its paragraph and its two lines, in order.
- **"Cancel", the close button, Escape and the scrim** close it and change nothing; focus returns to "Turn off". While "Turning off…" shows, nothing closes it.
- **Other devices are signed out,** as when turning it on, and the sheet says so before the code is entered. This device stays signed in (decision 96, which amends decision 78).

### 4. Sign-in, the app-code step

`/sign-in/app-code`. Stitch: Sign in - App code; Sign in - App code, lost authenticator app open; Sign in - App code, timed out; Sign in - App code, service busy, dark.

The sign-in page's layout: one column with 24px side margins, starting 96px from the top; from 768px, the 400px column starting 20% down the window. The wordmark and tagline as on the email step, and the step 40px below the tagline. Nothing of the signed-in area: no top bar, no "Settings", no item.

| Element | Measurement and style | Text |
|---|---|---|
| Heading, the `h1` | `heading` | Check your authenticator app |
| Share line, only when `next` is the share page | 8px below the heading. `body-sm`, `muted` | Sign in to see what was shared. Nothing is saved until you choose Save. |
| Paragraph | 16px below the heading, or below the share line. `body-sm`, `foreground` | Open the authenticator app on your phone and enter the 6-digit code it shows for Tuckaway. Do it within 15 minutes of using the code from your email. |
| Address line | 8px below. The address in `body-sm` `muted`, 12px, then the text button, underlined, as "Change" is on the code step | {address}, then "Use a different account" |
| Field | 16px below | Label "6-digit code"; the [app code field](#the-app-code-field) |
| Error area | 12px above the button, empty until a request fails | See the answers |
| Primary button | 24px below the field | Sign in |
| Primary button while checking | | Signing in… |
| Disclosure | 12px below the button | Lost your authenticator app? |

| Answer to "Sign in" | What shows |
|---|---|
| Not 6 digits | Field error: "Enter the 6-digit code from your authenticator app." Focus goes to the field |
| Wrong code | Field error: "That code is wrong or has expired. Enter the code your app shows now." Focus goes to the field |
| Wrong code again, since the page loaded | Field error: "That code is wrong or has expired too. Check that your phone sets its time automatically. If your app has more than one Tuckaway entry, try the newest." |
| Busy | Field notice: "Sign-in is busy right now, so your code wasn't checked. Wait a minute, then try the newest code from your app." Focus goes to "Sign in". Stitch: Sign in - App code, service busy, dark |
| No usable answer | Error area, the shared error line: "Couldn't reach Tuckaway. Check your connection, then try the newest code from your app." The field is not marked. Focus goes to "Sign in" |
| A server error | Error area: "Something went wrong on our side. Try again with the newest code from your app." Focus goes to "Sign in" |
| Done | `next`, or home |
| Too late | The timed-out view |
| This sign-in was ended | The ended view |

**The timed-out view and the ended view** replace the heading and everything below it; the wordmark and tagline stay. Heading; 16px; paragraph, `body-sm` `foreground`; 24px; primary "Start again", full width. When a view replaces the form, focus goes to its heading. On a page that loads already timed out, nothing is focused for it, and the heading is the first thing after the tagline.

| Element | Timed out | Ended |
|---|---|---|
| Heading | Sign-in timed out | Sign-in ended |
| Paragraph | The code from your authenticator app has to be entered within 15 minutes of using the code from your email. Start again with a new code from your email. | This sign-in was ended before it was finished, for example when a sign-in is finished on another device. Start again with a new code from your email. |
| Primary button | Start again | Start again |

- **The page loads timed out** when this sign-in's email code was used more than 15 minutes ago: a sign-in left half done on a phone and opened the next day lands straight on "Sign-in timed out". While the page is open it does not change by itself when the 15 minutes pass; the next press answers.
- **The ended view** shows when "Sign in" finds this sign-in already ended: a sign-in finished on another device ends every unfinished one (the sign-in service's rule), and so does "Sign out everywhere". When the proxy finds it first, the page lands on sign-in with USE-48's "You were signed out on this device." line instead. Both say what to do.
- **"Use a different account" and "Start again"** are form posts, never links. Each signs this device out of the unfinished sign-in, if anything is left of it, and loads the email step with `next` kept, so the share line stays. The email field is empty and takes focus.
- **"Start again" can send a code at once** when the last code was sent more than a minute ago, which it nearly always was (USE-119's interval; before that, USE-31's trigger reopened the window when the email code was used). Within the minute, and once the app's emails for the hour are used up, the code step shows its usual paragraph and no email comes, as USE-31 designed for every refusal.
- **Every other page sends an unfinished sign-in here,** with `next`: home, settings, an item, the share page, and `/sign-in` itself. The installed app opens here. Endpoints answer 401 and draw nothing. A finished sign-in that opens this address goes to `next`, or home.
- **The address line** shows the address of this sign-in, which the person has just typed and confirmed with its code. It shows nothing else about the account.
- **Switching to the authenticator app and back** keeps the page as it was, with whatever was typed. The page does not reload when it comes back to the front.
- The page title is "Sign in · Tuckaway".

#### The app code field

USE-31's code field, with 6 digits.

| Behaviour | Spec |
|---|---|
| Look | One field in the `code` style (Geist Mono 20px, 0.12em letter spacing), full width. Not a box per digit, and no grouping |
| Spaces and invisible characters | Removed as they arrive, typed or pasted, as USE-31's field does (`removeCodeSpacing`). Authenticator apps show "123 456"; it becomes one run |
| Anything else | Kept, so the "not 6 digits" error can say what is wrong |
| Length limit | None: no `maxlength` |
| Keyboard and autofill | `type="text"`, `inputmode="numeric"`, `autocomplete="one-time-code"`, `name="code"`, `autocapitalize="none"`, `spellcheck="false"` |
| When it is checked | When the button is pressed. Return on the keyboard does the same |
| On the sign-in page | It takes focus when the page loads, as the code step's field does |
| After a busy notice or a failed request | The code stays. When the field next takes focus, its text is selected, so the newest code replaces it as it is typed |
| Width | Six digits are about 86px wide at the default text size and 173px at 200%: they fit at every width |

### 5. A lost phone

There are no backup codes. The way back is the README's "If you lose your authenticator app", which whoever runs this Tuckaway follows in the Supabase dashboard (architect's plan, section 7), once the request has passed the README's "Requests about an account" (USE-118). The app's part is one disclosure, with the same words on the app-code step and in Settings while the authenticator app is on. Since USE-221 it tells the person whom to email, from which address, and what happens next. It no longer sends anyone to the README, which is written for whoever runs this Tuckaway, not for the people who use it. Stitch: Sign in - App code, lost authenticator app open, which shows the panel's earlier words; the table below is the text.

The words await the owner's approval, word for word, on USE-221. The sentence in braces in paragraph 4 ships only if the owner approves the 3-day wait (USE-118's question 1), as the one in braces in email 2 does.

| Element | Text |
|---|---|
| Disclosure | Lost your authenticator app? |
| Panel, paragraph 1 | If you also added Tuckaway to another device or a password manager, use the code from there. |
| Panel, paragraph 2, with a contact address | If not, email {contact address} from the address your account uses, and ask for the authenticator app to be removed. There are no backup codes. |
| Panel, paragraph 2, with no contact address | If not, email whoever runs this Tuckaway from the address your account uses, and ask for the authenticator app to be removed. There are no backup codes. |
| Panel, paragraph 3 | You'll then get a new email at that address asking you to confirm, with a reference to keep in your reply. |
| Panel, paragraph 4 | Within 7 days of your reply, the authenticator app is removed from your account.{ This takes at least 3 days.} You'll get an email when it's done. Then a code from your email is enough to sign in. |
| Panel, paragraph 5 | No one from Tuckaway will ask you for a sign-in code, so don't send one. |
| Subject of the email the address starts | Remove the authenticator app from my Tuckaway account |

- The panel sits 8px below the disclosure, left aligned with its text, in `body-sm` `muted`, with 12px between the paragraphs. It is closed by default. It now has five paragraphs.
- **The contact address** is this deployment's own, from a server setting that the developer adds in USE-221. It is read on the server, as the policy links are, and passed to both places. It is never written in the code. Only one plain address counts: anything else, including a blank, a list, or extra text, counts as unset.
- **With an address,** paragraph 2 shows it in full, exactly as set, as a text link inside the sentence. The link is `mailto:` that address with the subject above, and nothing else. It is `accent`, underlined 2px below the text (`underline-offset-2`), has the focus ring, and has `translate="no"`. It is the panel's only control. The address is the link's visible text, so on a computer with no email app the person can still select and copy it.
- **A long address wraps; it never scrolls sideways.** The link has a break point (`<wbr>`) after the "@" and before each dot after it, and `overflow-wrap: anywhere` for any part longer than a line. A copied address has nothing added to it.
- **With no address** (a local stack, or a deployment that hasn't set one), paragraph 2 says "whoever runs this Tuckaway" in its place. There is no link, no empty space and no address of any kind. The other paragraphs don't change.
- **The words follow "Requests about an account" and its emails 2 and 4b** (USE-118). The request must come from the account's own address. The answer is a new email to that address, with a reference to keep in the reply. There is a wait only if the owner approved it, and the app is removed within 7 days of the reply. Changing one of these means changing the other.
- No link to the README, and no quote of its headings.
- No account detail in the panel: it says "the address your account uses", never the address itself.
- **Focus.** While the panel is open, the address is the next stop after the disclosure, and then the page goes on as before. A closed panel holds no stop.
- **Measured** in Chrome with the app's styles:
  - **390px, light, with the sentence in braces:** the open panel is 386px tall, and the address fits on one line.
  - **320px with 200% text, dark:** the panel is about 2,170px tall with the sentence in braces, and about 2,120px without it, with or without an address. The address takes three lines, "hello@", "usetuckaway" and ".com", and nothing scrolls sideways.
- **Contrast.** The link is `accent` on `background`: 7.0 to 1 in light, 9.4 in dark. The text around it is `muted`: 5.6 and 6.9. The underline marks the link, so colour is not the only sign.

### 6. Sign out everywhere and the ended line

Changes to [Sign out everywhere (USE-48)](#sign-out-everywhere-use-48): the page and its confirmation say what signing back in will take.

| Where | Authenticator app off (unchanged) | On | State not known |
|---|---|---|---|
| Paragraph on the page | Lost a phone or laptop? Sign out everywhere ends every session, this one included. Each device will need a new code from your email. | Lost a phone or laptop? Sign out everywhere ends every session, this one included. Each device will need a new code from your email and a code from your authenticator app. | Lost a phone or laptop? Sign out everywhere ends every session, this one included. Each device will need to sign in again. |
| Paragraph in the confirmation | Every browser and the installed app, this one included, will need a new code from your email to get back in. | Every browser and the installed app, this one included, will need a new code from your email and a code from your authenticator app to get back in. | Every browser and the installed app, this one included, will need to sign in again. |
| New line in the confirmation, phone icon, after the token line | (none) | Without your authenticator app, or a backup of it, you can't sign back in until whoever runs this Tuckaway removes it from your account. | (none) |

- The new line is part of the dialog's description and is read when it opens. It matters most to the person the page's paragraph speaks to: someone who has lost the phone that holds their authenticator app. It does not advise against pressing the button.
- **The done line on sign-in does not change.** "Each one needs a new code to get back in." is true either way, and the sign-in page cannot know about the authenticator app without telling a visitor something about an account.
- **The ended line's second line** becomes "Sign in again to continue. If you didn't expect this, sign in and check your capture tokens in Settings." It was "If you didn't do this, …". A device signed out because the authenticator app was turned on elsewhere lands on this line, and the owner did do that; "expect" is true both for the owner who did it and for one who didn't.

### 7. Notice emails (decision 79)

Sent only when the deployment uses its own mail provider. They are off on Supabase's built-in mail, where each would use one of the two emails an hour that sign-in codes need. No code and no link. Templates `supabase/templates/mfa_factor_enrolled.html` and `mfa_factor_unenrolled.html`, subjects in `supabase/config.toml`; bare paragraphs, as the other notices.

| | |
|---|---|
| Subject, added | An authenticator app was added to your Tuckaway account |

```html
<p>An authenticator app was added to your Tuckaway account. Signing in now needs a code from it as well as a code from your email.</p>
<p>If you didn't do this, tell whoever runs this Tuckaway, so they can remove it and end the account's sessions.</p>
```

| | |
|---|---|
| Subject, removed | The authenticator app was removed from your Tuckaway account |

```html
<p>The authenticator app was removed from your Tuckaway account. Signing in now needs only a code from your email.</p>
<p>If you didn't do this, tell whoever runs this Tuckaway, so they can end the account's sessions. Then sign in and turn it on again in Settings.</p>
```

- "If you didn't do this" leaves the judgement to the reader; neither email says that someone else did anything.
- The dashboard recovery in the README sends neither: it does not go through the sign-in service.

### 8. New parts

**Setup key box.** Shows the key in 2b. `sunken` fill, 1px `border`, 6px radius, 16px padding. Geist Mono at the `code` size (20px), 0.12em letter spacing, line height 1.5, `foreground`. The key, usually 32 characters (A to Z and 2 to 7), is shown in groups of four (`XXXX XXXX …`), separated by single spaces widened to a 12px gap. Lines break only between groups, and the groups sit from the left, not spread across the box. It is never cut, shortened, masked or scrolled sideways. A tap selects the whole key (`user-select: all`). It is text, not a form field, with translation off (`translate="no"`), and it is named by its visible label, "Setup key". Contrast, `foreground` on `sunken`: 14.5 to 1 light, 11.9 dark. Authenticator apps ignore the spaces in a key copied by hand; "Copy setup key" leaves them out anyway.

**QR plate.** 216 by 216px: the 192px image with 12px of white around it. `#FFFFFF` fill in both themes, so the code stays dark on light for every scanner; 1px `border`, 6px radius, left aligned. It does not grow with the text size. The `img` has `width` and `height` 192, the `alt` in 2b's table, and a `blob:` `src`.

**Disclosure.** A native `details` and `summary`. The summary is a text button: `label` size, weight 500, at least 44px tall, not underlined, with a 16px outline chevron 4px after the words, pointing down when closed and up when open (a new icon, shipped with the app). "Lost your authenticator app?" is `muted`, as other low-priority text buttons are; "Show a QR code for another device" is `accent`, because it is part of the setup. Enter and Space open and close it, with the usual focus ring. With "reduce motion" on, the chevron changes without turning.

**Padlock on line 2.** The 16px padlock already used on sign-in marks "On since {date}". The check circle is kept for the done lines, so the two never repeat each other.

No other new components. The sheets are the Sheet, the fields are the Text field, and the buttons are the house buttons.

### 9. Focus and announcements

- **The section.** Tab order: the token list, then "See your capture tokens" in a done line, then "Turn on" or "Turn off", then "Lost your authenticator app?" and, while its panel is open, the contact address in it, then the Account section. After a sheet closes with nothing changed, focus returns to the button that opened it. After a change, focus goes to the done line, because the button is now the other one.
- **The sheets** are dialogs: focus moves in, stays in, and comes back out. 2a and 2d are alert dialogs described by their paragraph and lines. The turn-off sheet is described by its paragraph and its two lines. 2b and 2c are described by their paragraph only, never by the key, the QR code or anything that holds them.
- **Where focus goes when a view appears:** 2a, "Cancel"; 2b, its heading; 2c, the field; 2d, its heading; the turn-off sheet, the field; the app-code page, the field on load and the heading when a view replaces the form.
- **Said politely, once, from a status region:** "Getting your setup key…"; "Copied. Paste it into your authenticator app."; each done line; "The authenticator app is already on." and "The authenticator app is already off." The sheet's own region comes after the sheet's content. It says "Getting your setup key…" only from "Continue", "Try again" or "Start again" until the key or an error appears, and "Copied…" only while 2b shows; it is empty on every other view and after every change of view.
- **Said as alerts when they appear:** every error and the busy notice, as on sign-in, and the copy failure.
- **Never announced, and never put in an attribute:** the key, the `otpauth://` address (it lives only in the link's `href`), a code (only in the field's value) and a factor id. The QR image's `src` is a `blob:` address, which names the image in this page, not the key. The address on the app-code page is page text only.

### 10. Phone, desktop, dark theme, 320px and 200% text

- **Phone.** The section is near the end of settings, in thumb reach. The sheets keep their buttons at the bottom. The keyboard comes up for the field in 2c and the turn-off sheet, and the sheet scrolls so that the field and the primary button stay in view.
- **Desktop.** Settings in the 640px column, with "Turn on" and "Turn off" as wide as their labels. The sheets are the 480px dialog: 12px radius, 24px padding, a 1px `border` on all sides, fading in as it rises 8px (moment 4), with buttons full width inside it. Stitch: Settings - Add to authenticator app, desktop. The app-code step is in the sign-in page's 400px column.
- **Dark theme.** Tokens only. The QR plate stays white: it is the one light square in the sheet, and scanners need it. Stitch: Sign in - App code, service busy, dark, where the busy notice is `pending` `#E0B565` on `#1A1714`, 9.3 to 1.
- **320px and 200% text.** Every paragraph, line and done line wraps, and icons stay 16px, aligned with the first line. Buttons grow and never clip their labels. The key box wraps between groups only: four groups a line at 390px and three at 320px; at 200% text, two from 390px and one at 320px. The sheets' headings: a word too long for the line breaks only at a syllable, with a visible hyphen, at most once, with at least 4 letters on each side, never without a hyphen (`hyphens: auto; hyphenate-limit-chars: 8 4 4; overflow-wrap: break-word`), and the close button keeps 44px and its 12px gap in px; at 320px with 200% text that gives "Add / Tuckaway / to your / authenti- / cator app" and "Turn on / the / authenti- / cator app?". The QR plate keeps 216px, which fits at 320px. The app code field shows its 6 digits whole at 200%. On the app-code page, "Use a different account" drops below the address when the two do not fit on one line. A sheet taller than the screen less 24px scrolls inside its frame, header row included.

### 11. Accessibility

- **Contrast,** from the colour tokens: paragraphs in `foreground` 16.0 and 14.8 to 1, or `muted` 5.6 and 6.9; errors in `danger` 6.9 and 9.1; the busy notice in `pending` 6.7 and 9.3; the key on `sunken` 14.5 and 11.9; links and `accent` text buttons 7.0 and 9.4.
- **Touch targets:** every control at least 44px tall and wide. The smallest are the text buttons, the disclosures and the close button. "Use a different account" sits in a line of text and is still at least 44px tall.
- **Not by colour alone:** On has a padlock and its words; each done line an icon and words; errors their icon, words and red border; busy its clock, its words and an unmarked field. "Turn on" and "Turn off" differ by their words.
- **Larger text:** see 10. Nothing is cut, and the key box and the QR plate never scroll sideways.
- **The time limit** is said on the app-code step, in minutes, before the person starts; "Sign-in timed out" says plainly when it has passed, with one button to start again. Nothing counts down on screen.

### 12. Do not approximate

- Before the email code is checked, no screen and no email says whether an address has an account or an authenticator app. The email step and the code step stay as USE-31 has them.
- The words "authenticator app", "6-digit code" and "setup key"; never "2FA", "MFA", "TOTP" or "factor" on screen.
- The QR code only as an `img` from a `blob:` address. The key as text that can be copied, in groups of four, never shortened or masked.
- The key and the QR code are shown once: Escape and the scrim do not close 2b or 2c, and closing gives the setup up.
- Switching to the authenticator app and back keeps the sheet, the key and anything typed, and keeps what was typed on the app-code step.
- The backup line, word for word (decision 83).
- What happens is said before a key is made: other devices are signed out, and capture tokens keep working, with the count and the way to the list.
- "Turned on." and "Turned off." both say other devices are signed out.
- Every failure in a sheet that changed nothing says "Nothing changed", and only once the page knows it. A turn-off that may have signed the other devices out says so instead (decision 96).
- Busy is never red and never marks the field. After busy or a failed request, "the newest code from your app", never "the same code".
- The "Lost your authenticator app?" panel word for word, with paragraph 4's sentence in braces only if the owner approved the wait. The contact address is shown exactly as set, or as "whoever runs this Tuckaway" when none is set; never an empty or broken link. No backup codes anywhere.
- The ended line's "If you didn't expect this".

### 13. Where the words go

| Words | Where |
|---|---|
| The app code field's errors, the busy notice, the failures and the "again" lines | `src/lib/auth/second-step-state.ts` |
| The app-code page, its two views and the disclosure | `src/app/sign-in/app-code/page.tsx` and `app-code-form.tsx` |
| The section, the sheets and the done lines | `src/app/(app)/settings/second-step.tsx`; the sheet's steps in `src/lib/auth/second-step-screen.ts` |
| The token line | `tokenLine` in `src/lib/auth/sign-out-everywhere.ts`, reused, not copied |
| "Sign out everywhere": the paragraphs and the new line | `src/app/(app)/settings/sign-out-everywhere.tsx` and `src/lib/auth/sign-out-everywhere.ts` |
| The ended line | `src/app/sign-in/sign-in-notice.tsx` |
| "The authenticator app wasn't turned on." and "The authenticator app wasn't turned off." | `StaleNotice` in `src/app/(app)/stale-notice.tsx`, beside its other sentences |
| The two notice emails | `supabase/templates/`, subjects in `supabase/config.toml` |
| "Lost your authenticator app?" and its panel | `LOST_APP_SUMMARY` and the panel's words in `src/lib/auth/second-step-state.ts`, shown by `src/app/sign-in/app-code/lost-app.tsx` in both places |
| The contact address in the panel | The deployment setting added in USE-221, never the code |

### For the architect and developer (USE-49)

1. **The link on phones needs the `otpauth://` address.** The plan's `startSecondStep` returns the factor id, the QR code and the key. The link needs the address the QR code holds (the sign-in service returns it with them), or one built from the key, the issuer "Tuckaway" and the same account name, so that the link and the QR code add the same entry. Threat 156 says the key is never "put in an address"; this link is an address handed to another app on the phone. For the architect to agree and to word threat 156. Decided by the owner on 7 December 2026 (decision 85, below).
2. **10 minutes, not 15, before setup.** The browser and `startSecondStep` ask for a fresh sign-in when this session's email sign-in is more than 10 minutes old. The trigger's 15 minutes stay the rule.
3. **"Sign in again".** How it replaces an old session is the architect's call. If this device signs out first, as "Sign out" does, its import records and share inbox are cleared and a running import stops; that is when the upload-icon line shows in 2a and 2d. After the email code, `next` must bring the owner to Settings with the "Sign-in" heading in view and focused; `safeNextPath` drops a `#` today.
4. **The answers the screens need.** `startSecondStep`: ok (and whether it removed an unfinished setup), `too_old`, `already_on`, `signed_out`, `account_changed`, failed. `confirmSecondStep`: ok, `wrong`, `busy`, `too_late`, `setup_gone`, `already_on`, `signed_out`, `account_changed`, failed. `turnOffSecondStep`: ok, `wrong`, `busy`, `already_off`, `signed_out`, `account_changed`, failed. `verifyAppCode`: `wrong`, `busy`, `too_late`, `ended`, failed. "Not 6 digits" is checked before any request is sent.
5. **After no usable answer,** ask for the state once before saying "Nothing changed", as USE-48 does. A lost reply to a turn-on that worked can leave this browser holding its old session, which the proxy then sends to the app-code step. That is acceptable: the owner has the app.
6. **Settings needs** the authenticator app's state and the day it was turned on, the time of this session's email sign-in, and a "could not read" state of its own.
7. **No `visibilitychange` handler** may drop the key, close the sheet or reload the app-code page.
8. **Clipboard.** "Copy setup key" puts the key on the clipboard. Android's keyboard can keep it in its clipboard history for about an hour, and Android 13 and later show it briefly in a preview. A copied capture token behaves the same. For threat 156's residuals.
9. **The "again" lines** count wrong codes in the page, not on the server.
10. **The README** keeps the heading "If you lose your authenticator app", because whoever runs this Tuckaway follows the steps under it. Since USE-221 the panel no longer quotes it.

### Awaiting decisions (USE-49)

- **The one-tap "Add to authenticator app" link on phones** (point 1 above): decided by the owner on 7 December 2026 (decision 85): yes, with the architect's four conditions (threat 156). It turns setup on a phone into one tap and a code, instead of copying a 32-character key by hand. The key leaves the page inside the link, to whichever app on the phone handles authenticator links, which is where the owner is putting it anyway.
- **The 10-minute fresh sign-in before setup** (point 2): agreed by the architect (plan, section 10); the database's 15 minutes stay the rule.
- **The section's name and place, the setup that adapts to the device, the ended line's "If you didn't expect this", and the new line in "Sign out everywhere":** designer's decisions; the owner may change them.

### Built in USE-49

Built as specified above, with these differences:

- **A phone with no link from the sign-in service** gets the computer's order (variant A without the link): the link is offered only when the service's `otpauth://` address holds exactly the key returned with it (the architect's condition 2).
- **"On" without a date.** When a sheet finds the authenticator app already on, the section shows "On" until the page has read the date it was turned on.
- **2a has no error area:** it sends nothing. "Sign in again" there and in 2d is a form post that does what "Sign out" does, then loads the email step leading back to `/settings#sign-in`.
- **After a lost reply to "Turn on"** whose state check finds the session gone, 2c shows the "Still not known" words, not "signed out, so still off": the server may have turned it on and rotated the session.
- **"Sign in" and the sheets' primary buttons** are marked `aria-disabled` while they work, never `disabled`, and a second press sends nothing.

### Open points (USE-49)

- **On the owner's Android phone** (USE-26's post-deploy list): that the owner's authenticator app opens from "Add to authenticator app"; that switching to it and back keeps the sheet in the installed app; whether the keyboard's clipboard history keeps the key; that the app code field takes a code copied from the authenticator app.
- **The dark theme's white QR plate** needs a look on a real screen.
- **A screen reader** reading the key group by group, and the disclosure's open and closed states.
- **"Remember this device"** is not designed: every sign-in asks for both codes, and sessions last until they are signed out.
- **Passkeys** are out of scope; they would close threat 153.

## Correcting an item's title and tags (USE-50)

The owner can change an item's title and add or remove its tags, from the item page. The AI's title and tags are kept; the owner's are stored beside them, and the item page, home and search show the owner's wherever there are any. A correction never calls an AI provider, so it works the same on every item and in every state: on items not analyzed, while "Don't analyze new items" is on, at the daily AI limit and with the AI credit run out. The mechanics are in the architect's plan in USE-50 ("Agent notes: architect's plan"). This section follows the plan as the architect revised it on 7 December 2026, after this design was first merged.

Built in USE-50. Not yet checked on the owner's Android phone (see [Open points (USE-50)](#open-points-use-50)).

Updated the same day for that revision: a save sends the tags added and the tags removed, never the whole list ([2d](#2d-save-cancel-and-leaving)); after a server error or no usable answer, the page reads the item once before it says "Couldn't save" ([section 3](#3-saving-and-the-answers)); the title and each tag are made NFC before they are compared or checked ([2a](#2a-the-title-field), [2b](#2b-the-tags)); and the sheet can open with more than 20 tags, so the 20-tag message has new words ([2c](#2c-messages-before-sending)).

The owner decided the plan's five questions on 7 December 2026, all as recommended (recorded on USE-50 in the comment "Owner's decisions, 7 December 2026"). This design follows them; see [Decided by the owner (USE-50)](#decided-by-the-owner-use-50).

1. A correction does not remake the item's search-by-meaning vector (decision 90).
2. Tags the owner adds are English only; the title can be in any language (decision 91).
3. When the item is described again, the owner's title stays, the tags they added stay, the tags they removed stay removed, and the AI's new tags join them (decision 92).
4. The export keeps the AI's description and adds an `edited` field (decision 93). Nothing on screen.
5. No "use the original" in this issue (decision 94).

Stitch, phone width and light theme unless the title says otherwise: Item - Link, ready, edited; Item - Edit title and tags; Item - Edit title and tags, errors; Item - Edit title and tags, couldn't save, dark; Item - Edit title and tags, more than 20 tags; Item - Link, not analyzed, your title and tags; Item - Edit at the end of the page (variant, not taken). All seven were checked by eye; where they differ from this section is under [Stitch drift](#stitch-drift). The other states, desktop included, are in the tables below, in words.

Copy in the tables is exact. `{n}` is a number in digits, with a comma for thousands (1,250). `{tag}` is a tag as the sheet shows it. `{c}` is one character as the owner typed it. `{k}` is how many tags to remove before one can be added, in digits: the tags in the sheet's list less 19.

### Decisions

- **One control for both, under the header, in every status.** "Edit title and tags" sits directly under the title and its metadata, so the way to fix a title is beside the title, and its words say the tags are fixed there too. It is there for ready, pending, failed and not-analyzed items alike: the owner may want to name an item the AI never read. Never on home rows or search rows: a row is one link (USE-32).
- **A sheet, not editing in place.** The title is at the top of the page and the tags far below it. One sheet holds both, with "Save" at the bottom, in thumb reach. It is the house Sheet, as for saving and for tokens.
- **The owner's words are marked by one quiet line.** "You edited the title and tags." in the header, like the token line "Added with …". Months later it says which words are the owner's, and why "Try again" did not change a title they wrote. "Written automatically. It may be wrong." stays under the summary only.
- **Tags are plain words in the sheet, as on the page.** Only the small cross after each tag is a control. No chips and no pills anywhere.
- **Checked before sending, in plain words.** Checks run when a tag is added and when "Save" is pressed. Each message says exactly what is wrong: the empty title, the number of characters, or the one character a tag can't use. Never a list of allowed characters or ranges.
- **Leaving without "Save" changes nothing and asks nothing.** "Cancel", the close button, Escape and a tap on the scrim close the sheet and drop the changes. What is lost is a few words; a "Discard changes?" question would add a step to every cancel.
- **Nothing in the sheet mentions analysis, limits or credit.** One line says the opposite: changes are never sent to an AI provider.
- **Search says "your tags" where there is no description.** On a row that is pending, failed or not analyzed, a match in the tags can only be in the owner's tags, and "Found in the description" would contradict the item page, which says there is none.
- **Adding stops at 20 tags in the list, and nothing else does.** After a later description the sheet can open with up to 40 tags: up to 20 from the AI and up to 20 of the owner's (decision 92). Such a list can be saved as it is, with tags removed, or with a new title. A tag can be added only while the list has fewer than 20, and the message says how many to remove. The page cannot tell the owner's tags from the AI's, so it counts them all. Then a save it allows never asks the database to keep more than 20 tags of the owner's, the most the plan keeps.

Where the control sits:

| Variant | What shows | Verdict |
|---|---|---|
| A. Under the header | A text button "Edit title and tags" with a pencil icon, under the metadata. Stitch: Item - Link, ready, edited | **Taken** (designer's recommendation). Beside the title, the part most often wrong; the same place in every status; one stop in the tab order |
| B. At the end of the page | An outlined button "Edit title and tags" above "Delete item". Stitch: Item - Edit at the end of the page (variant, not taken) | Not taken. On a long page it is screens away from the title it changes. Its one advantage is a quieter top of the page |
| C. A pencil beside the title | A 44px icon button at the right of the title | Not taken. An icon alone does not say that tags are edited there too, and at 320px and 200% text it takes width from the title |
| D. One control each | "Edit" by the title and "Edit tags" under the tags | Not taken. The tags section is not shown in every status, so the controls would change with the status, and two controls would open one sheet |

Where the editing happens:

| Variant | Verdict |
|---|---|
| A sheet; from 768px the 480px dialog | **Taken** (designer's recommendation). Both parts together, "Save" in thumb reach, the house pattern |
| In place: the title turns into a field and the tags into an editor where they are | Not taken. The two are far apart, so one "Save" would be far from one of them, and the page would show the old tags and the editor at once |
| A page of its own, `/items/<id>/edit` | Not taken. It puts a history step between the item and home, which breaks "Back returns to where the person was" (USE-21) |

Marking the owner's words:

| Variant | Verdict |
|---|---|
| One line in the header: "You edited the title and tags." | **Taken** (designer's decision; the owner may change it) |
| Nothing | Not taken. After "Try again", or a later "Analyze this" (USE-61), the owner could not tell why the title did not change |
| A mark on each tag the owner added | Not possible. The item reply says only whether the title and the tags were changed (`titleChanged`, `tagsChanged`), never which tag came from whom |

A sheet that opens with more than 20 tags:

| Variant | Verdict |
|---|---|
| Adding waits until the list has fewer than 20; removing, the title and "Save" never wait. Stitch: Item - Edit title and tags, more than 20 tags | **Taken** (designer's decision; the owner may change it). It counts what the owner can see, so the message can say exactly how many to remove, and a save the sheet allows is not refused for its number of tags |
| Count only the owner's own tags, as the database does | Not possible. The item reply does not say which tags are the owner's, so the sheet could not count them, and the owner could not tell which to remove |
| Allow up to 40 in the sheet, and let the database refuse a save that passes its limit | Not taken. The refusal could not say why, or which tag to remove |
| The list must come down to 20 before any save | Not taken. Fixing a title would wait on tags the AI added |

### 1. The item page

Stitch: Item - Link, ready, edited; Item - Link, not analyzed, your title and tags.

#### The header

[The header of USE-21](#header) gains two parts at its end:

| Part | Spec |
|---|---|
| Title, metadata line, token line | Unchanged. The title is the owner's when they set one, else the AI's, else the host or the kind word, as today. For an item marked "don't analyze", never the AI's |
| Edited line | Only when the owner has changed the title or the tags (`titleChanged`, `tagsChanged`). 4px below the line above it. `meta`, `muted`, no icon. A text node in a `p` |
| "Edit title and tags" | In every status of a loaded item. 4px below the header's last line. A text button: a 16px outline pencil icon, 6px gap, then the words in `label` size, weight 500, `accent`. At least 44px tall, as wide as its content, left aligned with the title, not underlined. Hover and pressed: `accent-hover`. Focus: the usual 2px `accent` outline with 2px offset. Its accessible name is its visible words |

| Element | Text |
|---|---|
| Edited line, the title changed | You edited the title. |
| Edited line, the tags changed | You edited the tags. |
| Edited line, both | You edited the title and tags. |
| The control | Edit title and tags |

- Not shown where the page shows no item: loading, "Couldn't load this item", "Page not found" and the out-of-date notice, as for "Delete item".
- The status block of a pending or failed item follows 20px below the control.
- "You edited the tags." stays when the owner has removed every tag; the tags section is then left out, as any part with nothing to show.

#### Tags in every status

Today the tags section shows on ready, analyzed items only. It now shows whenever the item has tags to show, in every status. The order of USE-21 becomes:

1. Header: title, metadata line, token line, edited line, "Edit title and tags"
2. Status block (pending or failed)
3. Image block
4. Link block
5. Your note
6. Summary
7. Tags, in every status, when there are any
8. Read text
9. Not-analyzed paragraph, in place of 6 and 8 (no longer of 7), with "Analyze this" on a ready item (USE-61)
10. "Delete item"

| Kind | Ready | Pending | Failed | Not analyzed |
|---|---|---|---|---|
| Link | 1, 4, 5, 6, 7, 8 | 1, 2, 4, 5, 7 | 1, 2, 4, 5, 7 | 1, 4, 5, 7, 9 |
| Image | 1, 3, 5, 6, 7, 8 | 1, 2, 3, 5, 7 | 1, 2, 3, 5, 7 | 1, 3, 5, 7, 9 |
| Note | 1, 5, 6, 7 | 1, 2, 5, 7 | 1, 2, 5, 7 | 1, 5, 7, 9 |

"Delete item" (10) ends every column, as today. The tags section is as [Text sections](#text-sections) has it: plain words separated by " · ", a list named "Tags", nothing that looks pressable.

#### Words that change with the owner's title and tags

The failed paragraph and the not-analyzed paragraph say what is missing. Once the item has tags, or a title the owner gave it, part of that stops being true. The pending paragraph ("The summary and tags will show here when it's done. That can take a few minutes.") stays: the AI's tags join the owner's when it is done.

The failed paragraph, in the status block. Since USE-207 this table is its sentence 2, after a sentence 1 chosen by kind and the item's value, and before "Trying again won't help." for a final value; see [A link whose page can't be read (USE-207)](#a-link-whose-page-cant-be-read-use-207). With no value, the paragraph is as below.

| Kind | No tags to show (unchanged) | Tags to show |
|---|---|---|
| Link | The link is saved, but the page couldn't be read. There is no summary, tags or page text. | The link is saved, but the page couldn't be read. There is no summary or page text. |
| Image | The image is saved, but it couldn't be read. There is no summary, tags or text from it. | The image is saved, but it couldn't be read. There is no summary or text from it. |
| Note | The note is saved, but it couldn't be read. There is no summary or tags. | The note is saved, but it couldn't be read. There is no summary. |

The not-analyzed paragraph. The first row of each kind is [USE-54's words](#6-item-page-the-not-analyzed-paragraph), unchanged. Stitch: Item - Link, not analyzed, your title and tags.

| Kind | The owner gave it | Text |
|---|---|---|
| Link | Nothing | Not analyzed. There is no summary, tags or page text, and search finds this only by its link and your note. |
| Link | A title | Not analyzed. There is no summary, tags or page text, and search finds this only by its link, your note and your title. |
| Link | Tags | Not analyzed. There is no summary or page text, and search finds this only by its link, your note and your tags. |
| Link | A title and tags | Not analyzed. There is no summary or page text, and search finds this only by its link, your note, your title and your tags. |
| Image | Nothing | Not analyzed. There is no summary, tags or text from the image, and search finds this only by your note. |
| Image | A title | Not analyzed. There is no summary, tags or text from the image, and search finds this only by your note and your title. |
| Image | Tags | Not analyzed. There is no summary or text from the image, and search finds this only by your note and your tags. |
| Image | A title and tags | Not analyzed. There is no summary or text from the image, and search finds this only by your note, your title and your tags. |
| Note | Nothing, or a title | Not analyzed. There is no summary or tags. |
| Note | Tags, with or without a title | Not analyzed. There is no summary. |

- "A title" means `titleChanged`. "Tags" means the page has tags to show; on an item marked "don't analyze" those are only ever the owner's.
- A failed item marked "don't analyze" shows both paragraphs, each by its own table.
- "Written automatically. It may be wrong." stays under the summary only, never under the title or the tags, whoever wrote them.

#### Other places the title shows

- **Home and search rows** show the owner's title as they show any title, cut at two lines. Nothing on a row says it was edited.
- **The tab title** stays "Saved item".
- **Back to home or search.** After a save, the row shows the new title when the owner goes back, without loading again (the plan's `noteSeen`). Search results on screen keep their rows, with the new title, until the next search, even if the item no longer matches.

### 2. The edit sheet

Stitch: Item - Edit title and tags; Item - Edit title and tags, errors; Item - Edit title and tags, couldn't save, dark.

"Edit title and tags" opens the Sheet; from 768px, the 480px dialog. Top to bottom:

| Element | Measurement and style |
|---|---|
| Header row | The heading on the left in `heading`; the 44px close button on the right. The heading is focusable from code (`tabindex="-1"`, no outline) |
| Title label | 16px below. `label`, weight 500, `foreground` |
| Title field | 8px below. The [wrapping title field](#10-new-parts): `surface`, 1px `border-strong`, 6px radius, 16px side padding, `body`, at least 3.25rem tall, growing with its text |
| Title message | 8px below the field, when there is one: the Text field's error |
| Tags label | 24px below the field or its message. `label`, weight 500, `foreground`. It is the `legend` of the tags `fieldset` |
| Tag list | 8px below. The [tag editor list](#10-new-parts). With no tags, "No tags." in `body-sm`, `muted`, in its place |
| Add row | 8px below. The add field (the Text field, at least 3.25rem tall, no visible label) taking the width that is left, and 8px to its right "Add": **Button, outlined**, at the field's height, as wide as its label plus 16px side padding. When the field would be narrower than 10rem, "Add" drops below it, 8px down, left aligned |
| Tags helper or message | 8px below the add row. The helper in `meta`, `muted`. A message replaces it, as the Text field's error replaces its helper, and the add field takes the 2px `danger` border |
| Privacy line | 16px below. A 16px padlock icon in `muted`, aligned with the first line, 8px gap, text in `meta`, `muted` |
| Error area | Empty until a save fails. 24px below the privacy line, then 12px above "Save". Error icon and the message in `label`, `danger`. An alert region |
| "Save" | 24px below the privacy line, or 12px below the error area. **Button, primary**, full width |
| "Cancel" | 12px below. **Button, outlined**, 48px tall, full width |
| Bottom | 16px plus the safe area, as every sheet |

| Element | Text |
|---|---|
| Heading | Edit title and tags |
| Close button, accessible name | Close |
| Title label | Title |
| Tags label | Tags |
| No tags | No tags. |
| A tag's remove button, accessible name | Remove {tag} |
| Add field, accessible name (a visually hidden label) | Add a tag |
| Add button | Add |
| Add button, accessible name | Add tag |
| Tags helper | Use English words. Tags become lower case when you add them. To add several, separate them with commas. |
| Tags helper, after a repeat | Already a tag. |
| Privacy line | Changes you make here are never sent to an AI provider. |
| Primary button | Save |
| Primary button while saving | Saving… |
| Outlined button | Cancel |

- **No placeholder anywhere in the sheet**, and no saved text in any attribute. The title field's value is the one place where saved text is a form value.
- **"Add tag"** is the visible "Add" and a visually hidden " tag" inside the button. **"Remove {tag}"** is a visually hidden "Remove " and the tag, as text, inside the button, which shows only its cross. Never an `aria-label` with a tag in it.

#### 2a. The title field

| Behaviour | Spec |
|---|---|
| Starts with | The title the page shows, when it is a title: the owner's or the AI's. Empty when the page shows the host or a kind word ("Note", "Image", "Link") because there is no title. On an item marked "don't analyze", the owner's title or nothing |
| Shape | One line of text that wraps so all of it shows: a one-row `textarea` that grows with its text up to five lines, then scrolls inside. At 320px a 200-character title can be read whole while it is edited. Not resizable by hand |
| Line breaks | It never holds one. Line breaks and tabs that are pasted become single spaces as they arrive |
| Enter | Moves focus to the add field (`enterkeyhint="next"`). It never saves: on Android the keyboard's action key is often pressed only to close the keyboard |
| Length | Not limited while typing (no `maxlength`). A title over 200 characters gets its message when "Save" is pressed |
| Attributes | `dir="auto"`, `autocapitalize="sentences"`, `autocomplete="off"`, spell checking on, `name="title"` |
| Changed | When the title as it would be saved differs from the text the field started with, after the same steps on both: made NFC, each run of line breaks and tabs turned into one space, then trimmed. Only a changed title is checked and sent |

- A title that started empty and is still empty has not changed: nothing about the title is sent.
- An AI title over 200 characters, or one holding a hidden character, can stay as it is. Once the owner edits it, it must meet the rules and gets the message.
- **NFC** joins an accent typed as a separate mark to its letter. Two titles that differ only in that look exactly alike, so they count as the same: an AI title the owner did not touch is never sent, whatever form it is stored in.

#### 2b. The tags

| Behaviour | Spec |
|---|---|
| The list | The tags the page shows, in its order. A new tag goes at the end |
| Adding | "Add", Enter in the add field, a comma typed or pasted, or "Save" with text in the add field. Each part between commas becomes one tag. The field empties, and focus is in it, also after a press on "Add", so the next tag can be typed |
| Before checking | Each part is made NFC, so an accent typed as a separate mark joins its letter ("e" followed by U+0301 becomes "é"). Then runs of white space become one space, and it is trimmed and made lower case. Empty parts are skipped without a message |
| Lower case | Seen at once: "Recipe" joins the list as "recipe" when it is added, before anything is saved. The helper says so before it happens |
| A repeat | Not added again. The field empties, the helper reads "Already a tag." until the field changes, and "Already a tag." is said. Not an error: no red and no border |
| Several at once | Parts are added in order. At the first that fails a check, it and everything after it stay in the field, joined by ", ", with its message |
| Removing | The cross after a tag takes it off the list. Nothing is saved until "Save". Focus moves to the cross of the tag that took its place, or of the tag before it when it was the last, or to the add field when no tag is left |
| Backspace | Only edits the add field. It never removes a tag, also when the field is empty |
| Tags from the AI | Kept exactly as the AI wrote them and not checked again (plan 2.5), even one a typed tag could not be, such as "ćevapi". Removing it and typing it back gets the character message |
| Add field attributes | `type="text"`, `enterkeyhint="enter"`, `autocapitalize="none"`, `autocomplete="off"`, spell checking on, no `maxlength`, `name="tag"` |

#### 2c. Messages before sending

Checked when a tag is added (by "Add", Enter or a comma) and when "Save" is pressed. Each message is the Text field's error under its field: the 2px `danger` border, the error icon, `label` size, `danger`, read out as it appears. A message goes when its field is changed; either 20-tag message also goes when a tag is removed.

| Problem | Under | Text |
|---|---|---|
| The title was emptied | Title field | Enter a title. |
| The title is over 200 characters | Title field | This title has {n} characters. Use 200 or fewer. |
| The title has a character that can't be seen or that changes the direction of text (threat 59's rule) | Title field | This title has a hidden character in it, which can't be saved. Clear the field and type the title again. |
| A tag has a character that can't be seen | Add field | This tag has a hidden character in it, which can't be saved. Clear the field and type the tag again. |
| A tag has any other character tags can't use | Add field | Tags can't use “{c}”. Write the tag in English, or put this word in the title instead. |
| A tag is over 40 characters | Add field | This tag has {n} characters. Use 40 or fewer. |
| A tag added while the list has 20 tags | Add field | You can add tags until an item has 20. Remove one to add another. |
| A tag added while the list has more than 20 tags (after a later description) | Add field | You can add tags until an item has 20. This one has {n}, so remove {k} to add another. |

- **Which tag message.** The first character of the tag, in typing order, that the tag rule does not allow decides it. When that character is one of threat 59's invisible ones (controls, invisible format characters, direction marks, joiners, fillers, variation selectors), the hidden-character message. Otherwise the named message, where `{c}` is the whole character as it shows on screen (one grapheme, such as "ł", "€" or "🍕"), as it was typed, in a `bdi`. The checks run in this order: hidden, named, length, repeat, 20 tags.
- **Counts** are characters as the database counts them (code points), of the text as it would be saved.
- **The 20-tag count** is every tag in the sheet's list at that moment, whoever wrote it: `{n}` in the message, and `{k}` is `{n}` less 19. Only adding is counted. A list of 20 or more is never an error in itself: it can be saved as it is, with tags removed, or with a new title, and "Save" with nothing in the add field shows no message about it. As at 20, the message goes when a tag is removed; adding again before the list is under 20 brings it back with the new numbers.
- **After "Save"** every check runs, every message shows, and focus goes to the first field with a message, the title first. Nothing is sent.
- **Nothing in a message comes from saved text.** `{c}` comes from what the owner has just typed, and a hidden character is never shown or read out.
- The comma has no message: it always separates.

#### 2d. Save, Cancel and leaving

- **"Save"** first adds what is in the add field, then checks, then sends only what changed: the title if it changed (2a), and the tags added and the tags removed if there are any. Never the whole list.
- **Tags added and removed** are worked out against the list the sheet opened with. A tag added is in the sheet's list now and was not when the sheet opened; a tag removed was in the list when the sheet opened and is not now. A removed tag is sent exactly as the page showed it, also an AI tag the owner could not have typed. A tag removed and typed back in the same sitting is neither, and the order of the list is never sent.
- **The list the sheet opened with does not change while the sheet is open,** also when the page behind it reads the item again. So a save never removes tags the AI added meanwhile; they show on the page after it.
- **Nothing changed:** the title has not changed and no tag was added or removed. The sheet closes as "Cancel" closes it. Nothing is sent and nothing is said.
- **"Cancel", the close button, Escape and a tap on the scrim** close the sheet and drop every change, without asking. Focus returns to "Edit title and tags". The next opening starts from the item as the page shows it.
- **While "Saving…" shows** nothing closes the sheet and nothing in it changes (section 3).
- **The browser's Back while "Saving…" shows** leaves the page, as Back does with any sheet open, and the sheet goes with it. The save carries on: once it is stored, the item page and home's row show it; if it is not, the item stays as it was, and the sheet that would have said why is gone. The page shown next can be used at once (USE-187).

### 3. Saving and the answers

**Saving.** "Save" reads "Saving…" in the house busy style, as "Deleting…" does, is `aria-disabled` and keeps focus. Both fields are read-only. The crosses, "Add", "Cancel" and the close button are `aria-disabled` and do nothing; Escape and the scrim do nothing. A second press sends nothing. All of this lasts until the outcome is known, through the read after a failed answer (below) too.

Where the table says **the sheet stays**: the sheet stays open with everything as typed, the error area shows the words given, and "Save" reads "Save" again and keeps focus.

| Answer | What shows |
|---|---|
| Saved | The sheet closes. The page shows the item from the reply, which is what was stored, so it can differ a little from the sheet: spaces, the order of the tags, and tags the AI added while the sheet was open. Focus returns to "Edit title and tags". "Title saved.", "Tags saved." or "Title and tags saved." is said once, by what was sent |
| No usable answer, or none in time | First the read below. If it does not find the change, the sheet stays: "Couldn't save your changes. Check your connection and try again." |
| A server error (5xx) | First the read below. If it does not find the change, the sheet stays: "Couldn't save your changes. Something went wrong on our side. Try again." |
| Refused (any other 4xx than those below) | The sheet stays: "Couldn't save these changes. The item may have changed while you were editing. Cancel, then edit it again." Meanwhile the page reads the item again behind the sheet, so the next opening starts from what is stored |
| Signed out, or (with USE-49) a sign-in that has given only the email code | The sheet stays: "You've been signed out, so your changes weren't saved. Sign in again to continue." and the text link "Sign in again" directly below it |
| Account changed | Home's out-of-date notice replaces everything below the top bar, and the sheet goes with it. Its paragraph gains "This item wasn't changed." |
| Not found: deleted in another tab or on another device meanwhile | The not-found screen, as for every press on the item page. The sheet goes with the page |

**The read before "Couldn't save".** After a server error or no usable answer, the page reads the item once, with its usual wait, before it shows anything.

- **The change is already stored** when the item the read brings back shows it: the title as sent, if one was sent; every tag added; none of the tags removed. The answer is then Saved, with the item from the read: the sheet closes, focus returns to "Edit title and tags", and "Title saved.", "Tags saved." or "Title and tags saved." is said once, by what was sent.
- **The change is not there:** the sheet stays, with the words of the save's own answer. The page behind shows the item from the read; the sheet keeps the list it opened with, so "Save" sends the same change again.
- **The read fails, or brings back no item:** the sheet stays, with the words of the save's own answer. The read's own answer is never shown: if it met an ended session, another account or a deleted item, the next "Save" meets the same answer and shows it as the table says.
- "Saving…" can then show through two waits of 15 seconds, when neither the save nor the read answers in time.

- **"Couldn't save" is said of a save that worked** only when its answer was lost and the read after it failed too. Saving again sends the same change and stores the same thing, so trying again is safe.
- **Nothing says "saved" before the server confirms it,** in its answer or in the item the read brings back.
- **Offline** is "no usable answer", and the read fails too. There is no offline state of its own, as everywhere else.

### 4. Every status, setting and limit

| Situation | What changes |
|---|---|
| Ready | As above |
| Pending | The control works. The title field starts empty unless the owner has set a title. The owner's tags show at once; the pending paragraph is unchanged. When the item has been read, the owner's title stays and the AI's tags join theirs |
| Failed | The control works, also while "Try again" is paused (USE-54) and after "This can't be read, and trying again won't help." The failed paragraph follows its table |
| Not analyzed, when saved or stopped by the setting | The control works. The page shows the owner's title and tags; the not-analyzed paragraph follows its table |
| "Don't analyze new items" is on | No change: a correction is sent nowhere |
| The daily AI limit is reached, or the AI credit has run out | No change, and the sheet says nothing about either. Keyword search finds the new words at once, and that is all search does then |
| An image whose picture couldn't be shown | No change |
| The item is read while the sheet is open | The page behind can update when the tab comes back to the front; the sheet keeps what the owner typed and the list it opened with. The save sends only the tags added and removed (2d), so the AI's new tags stay and show on the page after saving (decision 92) |
| The sheet opens with more than 20 tags, after a later description | All of them show, each with its cross. The title, removing and "Save" work as always. Adding waits until the list has fewer than 20, with the message in 2c. Stitch: Item - Edit title and tags, more than 20 tags |
| Two tabs edit the same item | Changes to different tags are both kept. When both save the title, or one adds a tag the other removes, the later save wins; neither tab is warned (the plan's residual). When the two together would keep more than 20 tags of the owner's, the later save gets the refused words of section 3 |

### 5. Search

- **Keyword search** finds the item by its new title and tags as soon as the save is confirmed, and no longer by a tag that was removed, unless the same word is in the summary or the text.
- **Meaning search** keeps the item's vector (the owner's decision 90). An item can still come up as "Similar in meaning" for a word the owner removed: threat 163, accepted by the owner in the same decision. Nothing on screen says how a row was found beyond the reason line, as today.
- **The reason line** ([Why a row matched](#why-a-row-matched)) gains one wording:

| Reason from the server | Wording |
|---|---|
| description, on a row that is pending, failed or marked "Not analyzed" | your tags |
| description, on any other row | the description (unchanged) |

Examples: "Found in your tags", "Found in your note and your tags". A match in the title still shows no line, whoever wrote the title. Matching does not change: tags keep the summary's weight (plan 2.4), and an added tag matches "in the description" like the AI's tags. The words "the description" are confirmed for analyzed rows: there the tags sit among the AI's, under its summary. A separate reason for tags would need the architect and is not asked for.

### 6. Focus and announcements

- **Opening.** Focus goes to the heading, so the keyboard does not cover the tags on a phone. The dialog is named by its heading. Tab order inside: close button, title field, each tag's cross in order, add field, "Add", "Save", "Cancel".
- **Closing without saving.** Focus returns to "Edit title and tags".
- **Saved.** Focus returns to "Edit title and tags", and the page's status region says "Title saved.", "Tags saved." or "Title and tags saved." once, after the sheet has closed.
- **In the sheet**, a visually hidden polite status region of its own, inside the dialog so it is heard while the dialog is modal, says: "Tag added." for one tag; "{n} tags added." for several at once; "Tag removed."; "Already a tag."
- **More than 20 tags.** Nothing is said when the sheet opens with them. An add the count refuses is said as its message, word for word, like every message: "You can add tags until an item has 20. This one has {n}, so remove {k} to add another." Each removal is said "Tag removed." as always, and the message goes; nothing else is said when the list falls under 20.
- **Messages** under a field and in the error area are said as alerts when they appear, as on every form here.
- **Never in an announcement or an attribute:** a title, a tag or anything else saved. `{c}` is part of a message's text, which is read out with it; it is what the owner typed, never a hidden character.
- **Tab order on the page:** wordmark, "Back", "Edit title and tags", then the rest as today. "Check now", "Try again" and "Open Settings" come one stop later than USE-21, USE-33 and USE-54 say.

### 7. Keyboard

Everything works without a pointer.

| Key | Where | Does |
|---|---|---|
| Tab, Shift+Tab | The sheet | Moves through the order above. Focus stays in the sheet |
| Enter, Space | "Edit title and tags", a cross, "Add", "Save", "Cancel", the close button | Presses it |
| Enter | Title field | Moves to the add field |
| Enter | Add field | Adds what is typed. With nothing typed, nothing happens |
| , (comma) | Add field | Adds what is before it |
| Backspace | Add field | Edits the text only |
| Escape | The sheet | Closes it and drops the changes, except while "Saving…" shows |

### 8. Phone, desktop, dark theme, 320px and 200% text

- **Phone.** "Edit title and tags" is near the top of the page; "Save" and "Cancel" are at the bottom of the sheet, in thumb reach. With the keyboard up, the sheet scrolls inside its frame and keeps the focused field in view. With many tags (up to 40 after a later description) the sheet is taller than the screen less 24px: a 24px strip of the dimmed page shows above it, and it scrolls inside its frame, header row included. Stitch: Item - Edit title and tags, more than 20 tags, drawn scrolled to its end.
- **Desktop.** From 768px the page is in its 640px column, and the sheet is the 480px dialog: 12px radius, 24px padding, a 1px `border` on all sides, fading in as it rises 8px (moment 4), buttons full width inside it. "Add" sits beside the add field. Not rendered (the Stitch generation timed out; see the housekeeping list under [Stitch project](#stitch-project)).
- **Dark theme.** Tokens only. Stitch: Item - Edit title and tags, couldn't save, dark.
- **320px.** The title field wraps the whole title. Tags wrap, and a 40-character tag breaks across lines with its cross after its last line. "Add" stays beside the field at the default text size. Nothing scrolls sideways.
- **200% text.** "Edit title and tags" wraps, its icon aligned with the first line. The title field grows to five lines, then scrolls inside. "Add" drops below the add field, which would be narrower than 10rem. The crosses stay 44px targets with 16px icons. A sheet taller than the screen less 24px scrolls inside its frame, header row included.

### 9. Accessibility

- **Contrast**, from the colour tokens, light then dark: text in the fields, `foreground` on `surface`, 17.1 and 13.4 to 1; tags, `foreground` on `background`, 16.0 and 14.8; the helper, the edited line and the privacy line, `muted`, 5.6 and 6.9; the cross, `muted`, 5.6 and 6.9 (an icon needs 3 to 1); "Edit title and tags" and "Add", `accent`, 7.0 and 9.4; messages, `danger`, 6.9 and 9.1; field borders, `border-strong` on `surface`, 3.8 and 4.3.
- **The busy label.** "Saving…" in the house busy style, `muted` on `disabled`, is 4.4 to 1 in light and 4.7 in dark. A control that is not active is exempt from the contrast rule, but this label says what is happening. See [Open points (USE-50)](#open-points-use-50).
- **Targets.** Every control at least 44 by 44px. The smallest are the crosses, "Edit title and tags", "Add" and the close button.
- **Not by colour alone.** A message has its icon, its words and the thicker border; the edited line is words; removing is a cross with a name.
- **Names.** The visible words come first; saved text is only ever a text node. No two crosses share a name, because each carries its tag.
- **Larger text and reflow.** Section 8.

### 10. New parts

**Pencil icon.** 16px, outline, with the stroke of the other icons, in the colour of the text beside it. Ships with the app.

**Tag editor list.** A `ul` named by the "Tags" legend. Each tag is an `li` holding the tag in `body-sm`, `foreground`, in a `bdi`, and directly after it a 44 by 44px button with a 16px outline cross in `muted`, centred on the tag's first line. The items wrap; the space between them is the buttons' own. A tag too long for the line breaks anywhere, and its cross follows its last line. Hover and pressed: the cross turns `foreground` on a `sunken` square with a 6px radius. Focus: the 2px `accent` outline with 2px offset around the 44px square. Nothing around the tag itself: no fill, no border, no pill.

**Wrapping title field.** The Text field's look and states, holding one line of text that wraps to show all of it (section 2a).

No other new components. The sheet is the Sheet; the add field is the Text field; "Add" and "Cancel" are outlined buttons; "Save" is the primary button.

### 11. Do not approximate

- One control, "Edit title and tags", under the header, in every status of a loaded item, and nowhere else: not on rows, not in a menu.
- Tags stay plain words on the page and in the sheet. Only the cross after a tag is a control, and its name is "Remove" and the tag.
- Tags turn lower case as they are added, before saving, and the helper says so first.
- Enter in the title field never saves. Backspace never removes a tag.
- Messages say exactly what is wrong, with the number or the character, and never list allowed characters or ranges.
- Leaving without "Save" changes nothing and asks nothing.
- The sheet never mentions analysis, a limit or credit. The privacy line, word for word.
- Every failure says the changes were not saved. An account change adds "This item wasn't changed." Not found is the existing screen.
- After a server error or no usable answer, the page reads the item once before it says "Couldn't save"; a change already stored is reported as saved.
- A save sends the tags added and the tags removed, never the whole list, so tags the AI added while the sheet was open stay.
- Adding a tag stops while the sheet's list has 20 or more, and nothing else does: a longer list is saved as it is, with tags removed, or with a new title. The message gives the number to remove.
- The edited line, word for word. "Written automatically. It may be wrong." under the summary only.
- The failed and not-analyzed paragraphs follow the owner's title and tags.
- No saved text in a placeholder, `aria-label`, `title`, tooltip or announcement. The title field's value is the only saved form value.

### 12. Where the words go

| Words | Where |
|---|---|
| The control, the edited line, the sheet, its messages and its announcements | The edit view under `src/app/(app)/items/[id]/`, with its rules in `src/lib/items/correct-state.ts` (plan section 3) |
| The failed and not-analyzed paragraphs | `src/lib/items/detail-view.ts`, beside `FAILED_PARAGRAPH` and `NOT_ANALYZED_PARAGRAPH` |
| The checks behind the messages | `src/lib/items/corrections.ts`, the plan's shared rules |
| "your tags" | `src/lib/search/reason.ts` |
| "This item wasn't changed." | `StaleNotice` in `src/app/(app)/stale-notice.tsx`, beside its other sentences |
| The pencil icon | `src/components/icons.tsx` |

### For the architect and developer (USE-50)

The plan's revision of 7 December 2026 settles points 1, 2, 3, 6 and 7 as this list first gave them, and points 4, 5, 8 and 9 were already in the plan. Each point now says where.

1. **Tags are sent as a difference** (plan 2.3). The page sends the tags added and the tags removed, worked out against the list the sheet opened with (2d), and `correct_item` applies them to the owner's own lists without reading the AI's. So AI tags that arrive while the sheet is open stay (decision 92), and two tabs that change different tags both keep their changes.
2. **NFC** (plan 2.5). The title and each tag are made NFC before they are compared, checked or sent (2a, 2b), so "é" typed as "e" and a separate accent counts as "é" and is allowed. The database does not normalise, and still agrees with the app.
3. **Timing** (plan 2.3). The route's database calls share one 10-second budget inside the page's 15-second wait, and `maxDuration` stays 15. After a 5xx or no usable answer the page reads the item once before it says "Couldn't save" (section 3).
4. **Read the item again after a refusal** (plan 2.3), so the next opening of the sheet starts from what is stored. The open sheet keeps the list it opened with.
5. **The reason line** needs the row's status and its "not analyzed" flag in `reasonLine` (plan 2.4); both are on the row already.
6. **Search rows on return** (plan 2.6). `SeenRow` carries the title's source with the title, so a search row whose title was its note keeps "your note" in its reason line once the owner gives the item a title.
7. **Android keyboards** (plan 2.7). Gboard's comma and Enter can arrive as `input` events (`insertText` ",", `insertLineBreak`) with no matching `keydown`. Watch the fields' text, not only keys.
8. **The sheet's status region** sits inside the dialog. The page's own region says "Title saved." after the dialog has closed.
9. **What drives each part:** the edited line by `titleChanged` and `tagsChanged`; the failed paragraph by whether `tags` is empty; the not-analyzed paragraph by `titleChanged` and whether `tags` is empty.
10. **The 20-tag count is the sheet's whole list** (2c). Every stored tag of the owner's shows in that list, so a save that adds only while the list has fewer than 20 cannot ask `correct_item` to keep more than 20 of the owner's own. Only another tab adding tags meanwhile can pass the limit; that save gets the refused words of section 3.

### Decided by the owner (USE-50)

The owner answered the plan's five questions on 7 December 2026, all as recommended (recorded on USE-50 in the comment "Owner's decisions, 7 December 2026"). Nothing from them is left open.

- **90: a correction does not remake the search vector.** Keyword search follows a correction at once; search by meaning keeps the vector made when the item was described. Threat 163 is accepted: an item can still show under "Similar in meaning" for a removed tag. On screen this keeps the privacy line true.
- **91: tags the owner adds are English only.** 1 to 40 characters, at most 20 tags; titles stay in any language. On screen: the tags helper and the tag messages in [2c](#2c-messages-before-sending), where adding stops at 20 tags in the sheet's list.
- **92: after a new description, the owner's title stays, added tags stay, removed tags stay removed, and the AI's new tags join them.** On screen: the pending paragraph stays as it is, and the edited line says why a title did not change. Since the plan's revision a save sends only the tags added and removed ([2d](#2d-save-cancel-and-leaving)), so this holds while the sheet is open too. It also means the sheet can open with more than 20 tags ([2c](#2c-messages-before-sending)).
- **93: `items.json` gains `edited`, and `description` stays as the AI wrote it.** `bookmarks.html` uses the corrected title and tags. Nothing on screen.
- **94: no "use the original" in this issue.** It can come later, in the sheet; not designed.

Designer's decisions, which the owner may still change: the control's place and words; the sheet; the edited line; the privacy line; "your tags" in the reason line; Enter moving to the next field instead of saving; adding a tag only while the sheet's list has fewer than 20, and the words of the 20-tag message.

### Open points (USE-50)

- **The busy label, house-wide.** Every busy primary button ("Saving…", "Deleting…", "Revoking…") is `muted` on `disabled`: 4.4 to 1 in light. Proposed for all of them at once: `foreground` on `disabled`, 12.7 to 1 in light and 10.2 in dark. Not changed here, so "Saving…" stays like the others until it is decided.
- **The back gesture with a sheet open.** On Android, Back leaves the page and drops the sheet's changes, as with every sheet in the app. Making Back close a sheet is a change for all of them.
- **Focus after a press ends in "Page not found".** Nothing is focused, for "Save" as for "Try again" and "Check now" today. A later accessibility pass could focus its heading.
- **On the owner's Android phone:** Gboard's comma key and Enter in the add field; the sheet with the keyboard up; TalkBack reading the tag list and the crosses.

## Where a link led (USE-57)

Built in USE-57 (PR #89) and reviewed by the designer on 8 December 2026 at f1bed33: the built screen matches [Where a link led (USE-57)](#where-a-link-led-use-57). Many shared links are short links or tracking links that send the reader on to another page. Since USE-57 the item keeps the address the fetcher finally reached when it read the page (`finalUrl`, the architect's plan on USE-57), and the item page shows it under the saved one. It is shown only when it differs from the saved address. The saved address stays visible in every state.

Stitch: "Item - Link, ready, led elsewhere" was requested on 8 December 2026 and had not come back with an id when this was written; see the housekeeping notes under [Stitch project](#stitch-project). The block is specified in full in words below, and the words win.

### Decisions

- **The final address joins the link block.** It is a second part of the same block, under the saved address and its buttons, with no hairline, box or fill between them. There is no new block and no new section label.
- **The main button still opens the saved address.** It is what the owner saved, and a browser that opens it follows its redirects for itself, with the owner's own sign-ins and location, so it may rightly end somewhere other than the fetcher did. The final address is chosen by the page, not by the owner (threat 187), so it does not get the main action. It gets its own outlined "Open" button and its own "Copy address". Both are equally safe: the same link rules apply to each.
- **Each "Open" button shows the host it opens, as visible words,** but only when there are two. With one address the button stays "Open link", as built, because the host is on the line above it and there is nothing to mix it up with.
- **The words say when and how the address was found, and nothing more.** "When Tuckaway read this link, it led to:" is a past event seen by Tuckaway. One quiet line under the address says that opening the link may lead somewhere else, as "Written automatically. It may be wrong." does for the summary. No word says the address is real, actual, checked, safe, true or the destination.
- **Search keeps the word "the link"** for a match in either address. See [Search reason](#search-reason).

### The link block, final address differs

In order, after the hidden `h2` "Link", in one column, left aligned:

| Part | Spec |
|---|---|
| Saved host | As built: `body` weight 500, `foreground`, from the saved address's own parse |
| Saved address | As built: 4px below, `meta`, `muted`, `dir="ltr"`, the 200-character collapse |
| Open, saved | 16px below. The primary button, as built, but its visible label is "Open " and the saved host, then the 16px external-link icon. Full width on a phone |
| Copy link | 4px below. Text button "Copy link", as built. Copies the saved address as the line shows it |
| Lead-in | 20px below "Copy link". An `h3` in `label` (14px), weight 500, `muted`: "When Tuckaway read this link, it led to:" |
| Final host | 8px below. `body` weight 500, `foreground`, from the final address's own parse: the whole host, `www.` and all, in its `xn--` form when it has letters outside ASCII, never shortened, wraps anywhere |
| Final address | 4px below. `meta`, `muted`, `dir="ltr"`, wraps anywhere. Shown as the browser reads it, from the same parse as the final host. Over 200 characters it collapses as the saved one does, on its own |
| Caveat | 8px below. `meta`, `muted`: "Opening the link yourself may lead somewhere else." |
| Open, final | 16px below. Button, outlined: transparent, 1px `border-strong`, `accent` label in `body-sm` weight 500, 6px radius, at least 3rem (48px) tall and growing with its label. Visible label "Open " and the final host, then the 16px external-link icon. Full width on a phone. A link element: new tab, no opener, no referrer |
| Copy address | 4px below. Text button "Copy address". Copies the final address in full, as its line shows it |

Then the usual hairline and the next block.

The host in a button is the same text node as its host line, never shortened. A long host wraps inside the button, anywhere, and the button grows taller. The label stays centred.

When the two hosts are the same (a redirect from `http` to `https`, or to another page of the same site), both buttons read "Open example.com". That is true, and each sits under its own address; their names for a screen reader differ (see below).

### States

| State | What shows |
|---|---|
| Final address differs (`finalUrl` is not null) | The block above |
| Same, or no final address (`finalUrl` is null) | The link block exactly as built in USE-21: no lead-in, no second host, the button reads "Open link", one "Copy link". Nothing says that there was no redirect |
| Saved address long | It collapses as built. Its "Show full address" sits in its own line, before "Open" |
| Final address long | It collapses on its own, with its own "Show full address" / "Show less", in its address line before the caveat. Opening one never opens the other |
| Final address can't be opened (the page's link parse refuses it) | The lead-in, then no host line, the address exactly as stored as text, and under it in `meta`, `muted`: "This address can't be opened from here." No caveat line and no "Open" button. "Copy address" stays and copies the address as shown. The saved part is unchanged |
| Saved address can't be opened, final can | The saved part as built for that case (text, "This address can't be opened from here.", "Copy link", no button). The final part as in the block above. Each part follows its own address |
| Pending or failed, with a final address from an earlier read | The final part shows as in the block above. Its words are in the past tense, so they stay true while the link is read again. When a new read lands somewhere else, the page shows it after "Check now" or a reload, as for everything else on the page |
| "Don't analyze" on | Usually no final address: a link saved with "Don't analyze" is never read, so the block is as built. If the item kept a final address from an earlier read, it shows as above: it is not AI output. The not-analyzed paragraph stays word for word; its "by its link" covers both addresses |
| Copy done, copy failed | Each copy button on its own: "Copied" for 2 seconds, or "Couldn't copy" |
| Phone at 320px, 200% text | Everything wraps. A 2,048-character address and a 253-character host scroll nothing sideways. Buttons grow taller |
| Desktop, from 768px | Both "Open" buttons as wide as their labels, at least 12rem, left aligned, each under its own address. Never side by side |
| Dark theme | The same tokens. The outlined button's border is `border-strong`, 4.7 to 1 |

### Copy

| Element | Text |
|---|---|
| Open, saved, when there are two | Open go.example.net (the word "Open", a space, the saved host) |
| Open, saved, when there is one | Open link (unchanged) |
| Copy, saved | Copy link (unchanged) |
| Lead-in | When Tuckaway read this link, it led to: |
| Caveat | Opening the link yourself may lead somewhere else. |
| Open, final | Open www.example.com (the word "Open", a space, the final host) |
| Copy, final | Copy address |
| Copy, done / failed | Copied / Couldn't copy |
| Long address | Show full address / Show less |
| Can't be opened | This address can't be opened from here. |

Not used, anywhere: "real", "actual", "true", "verified", "checked", "safe", "destination", "final URL", "redirects to" (present tense), "expanded", "resolved".

### Screen readers and focus

- The lead-in is an `h3`, under the hidden `h2` "Link", so the second address can be reached by headings.
- Every name starts with the visible words, and the rest is visually hidden text inside the control. Saved data is a text node, in `<bdi>`, never in `aria-label`, `title` or any other attribute.
- **The two "Open" buttons (USE-84).** When there are two addresses, each "Open" button's whole name is one visually hidden span: "Open", a space, the host in `<bdi>`, then ", the link you saved, in a new tab" or ", where it led, in a new tab". The visible "Open go.example.net" is hidden from screen readers (`aria-hidden="true"`), so the name is heard once. A visually hidden span is absolutely positioned, and Chrome puts a space before it when it builds a name, which read "go.example.net , the link" on a braille display. Inside one span there is no such break. "Open link" keeps the visible words plus a hidden part that starts with a space; Chrome reads it right.

| Control | Visible | Name a screen reader hears |
|---|---|---|
| Open, saved, when there are two | Open go.example.net | Open go.example.net, the link you saved, in a new tab |
| Open, saved, when there is one | Open link | Open link to example.com in a new tab (unchanged) |
| Copy link | Copy link | Copy link |
| Show full address, saved, when there are two | Show full address | Show full address of the link you saved, with its expanded state |
| Show full address, final | Show full address | Show full address it led to, with its expanded state |
| Open, final | Open www.example.com | Open www.example.com, where it led, in a new tab |
| Copy address | Copy address | Copy address it led to |

- Status messages, polite, once each: "Link copied" for "Copy link"; "Address copied" for "Copy address". Nothing saved is ever placed in a status message.
- Tab order follows the page: … "Show full address" (saved), "Open" (saved), "Copy link", "Show full address" (final), "Open" (final), "Copy address", then each "Show all", then "Delete item".
- Focus never moves by itself in this block. A copy button keeps focus while it reads "Copied".
- Nothing is said by colour: the two parts differ by words (the lead-in) and by button style, and each button names its host.
- Touch targets: primary at least 52px, outlined at least 48px, text buttons 44px.

### Search reason

A match in either address comes back as the reason `link` (plan section 3), and the reason line keeps its wording, "the link". It stays true: the link is what was saved and where it led. A row still shows the saved site, as before. Rule 3 is unchanged, so on a row whose title is the saved address (a link with no title yet) a match in the final address alone shows no reason line. That is rare, as such rows are usually pending, and the row is still found.

### Do not approximate

- The main, filled "Open" opens the saved address. The final address never takes its place, and the two are never swapped or merged into one button.
- The final part shows only when `finalUrl` is not null, and only below the saved part. The saved address is never hidden, shortened more than the 200-character rule, or replaced.
- For each address, the host line, the button's host, the address shown, the address opened and the address copied come from one parse of that address. The two parts never share a parse.
- The lead-in and the caveat, word for word. No word that claims the address was checked or is where the link really goes.
- Hosts are shown whole, in their `xn--` form when they have letters outside ASCII, in the button as on the line.
- No box, card, fill, icon, badge or hairline around or between the two parts. The block is one block.
- Saved data reaches exactly the attributes the plan allows: the two links' `href`s, each through the link parse. Never `aria-label`, `title`, a class or the tab title.
- The two "Open" buttons' names come from one hidden span, as in "Screen readers and focus". Not from `aria-label` (the host would be in an attribute), and not from a hidden span made `inline-block` (Chrome still adds the space).
- Home rows, search rows and the share landing are unchanged.
- The same-address state is the USE-21 block, unchanged, with "Open link".

### For the developer

- The words live with the link block in `src/app/(app)/items/[id]/item-view.tsx`; "Address copied" beside "Link copied".
- `finalUrl` is null whenever the final address equals the saved one (the plan's `finalAddress` rule). The page does not compare addresses itself.

### Decided (USE-57)

- **No backfill of existing links**, decided on 8 December 2026: links saved before USE-57 are not read again to fill in a final address; each gets one the next time it is read ("Try again" or "Analyze this"). Nothing on screen depends on it: an item without a final address shows the block as built.

Designer's decisions, which the owner may still change: the main button opening the saved address; hosts in both buttons when there are two; the lead-in and the caveat; keeping "the link" in search.

## Analyze this (USE-61)

Built in USE-61 (PR #91) and reviewed by the designer on 8 December 2026 at 513f327. A ready item marked "don't analyze", whether the owner chose it when saving or the setting stopped it while it waited (USE-54), offers "Analyze this" on its page. One press sends that one item to be read, in the normal way. This adds one control and its states to a block that already exists; the layout does not change otherwise. There is no Stitch render: the spec is complete in words. Copy in quotes and tables is exact.

### Decisions

- **Placement: with the "Not analyzed" paragraph.** The paragraph says what is missing. The words about what analyzing sends, and the button, go directly under it. Cause, consequence and action then sit together, as the failed paragraph and "Try again" do.
- **Visible label "Analyze this". A screen reader hears "Analyze this page", "Analyze this image" or "Analyze this note".** The kind word is visually hidden text inside the button, so the name starts with the visible words and a voice command for "Analyze this" finds it.
- **No confirmation step.** The press is the choice. The consequence is stated in plain words directly above the button, so the owner reads it before pressing. "Delete item" has a confirmation because it destroys data; this press does not.
- **The sending line names the AI provider and what is sent. It does not mention the daily AI limit.** Every save counts toward that limit, and the app never says so when saving. The item page also doesn't know where the account stands. When the limit is reached, the job keeps its place and home's "Reading paused" notice explains the wait (USE-38 and USE-69).
- **Every refusal starts with "Not started."** so the owner knows nothing was sent. This covers setting_on, busy and limit.
- **Before "Couldn't start", the page reads the item once** (as USE-50 does before "Couldn't save"). A lost answer could hide a press that did queue the item.
- **Settings line 2 points to "Analyze this".** It still says, truthfully, that turning the setting off doesn't analyze anything by itself.

| Placement variant | Verdict |
|---|---|
| A. Sending line and button under the "Not analyzed" paragraph | **Taken** |
| B. A status-like block under the header, where pending and failed show | Not taken. It puts an AI action at the top of a page whose owner chose privacy, which reads as a nag, and it is far from the paragraph that explains it |
| C. A link in the metadata line next to "Not analyzed" | Not taken. The target would be small, and an action would be mixed into a line of facts |

### A. Layout (ready item, marked "don't analyze", setting off or unreadable)

The existing not-analyzed block, after its hairline, with two new parts:

| Part | Spec |
|---|---|
| Paragraph | Unchanged: `body-sm`, `muted`, the USE-50 table of words |
| Sending line | 8px below. `meta`, `muted`, no icon, a plain `p`. Fixed words, per kind (below) |
| Button | 16px below the sending line. Outlined button, exactly like "Try again": 48px tall, as wide as its label, left aligned. No icon. On desktop the same, in the 640px column |
| Lines under the button | 8px below. The same always-present `role="alert"` region as "Try again". Error icon and text in `label` size, `danger` (`ErrorLine`). For signed out, `SignedOut` |

"Delete item" follows after its hairline, as before. It shows only when the status is `ready` and the item is marked "don't analyze". Pending items, failed items (a failed item marked "don't analyze" included, which stays as built), and analyzed items do not get it.

| Kind | Sending line |
|---|---|
| Link | Analyzing sends the page's address and text to an AI provider to write a summary and tags. |
| Image | Analyzing sends the image to an AI provider to write a summary and tags and to read any text in it. |
| Note | Analyzing sends the note to an AI provider to write a summary and tags. |

| Element | Text |
|---|---|
| Button, visible | Analyze this |
| Button, accessible name | Analyze this page / Analyze this image / Analyze this note. The visible words, then " page", " image" or " note" as visually hidden text inside the button, not `aria-label` |
| Button while starting | Starting… |

### B. Setting on when the page is drawn

`RetryPaused`'s layout, with its own sentence, built as one `Paused` component that both use. It replaces both the sending line and the button. It sits 16px below the paragraph, in a wrapper with `tabIndex={-1}` and no outline: a 16px crossed-eye icon in `muted`, the sentence in `body-sm` `muted`, then the "Open Settings" link 4px below. It is not `danger`.

| Element | Text |
|---|---|
| Sentence | Analyzing is paused while “Don't analyze new items” is on: it would send this item to an AI provider. |
| Link | Open Settings |

- It never promises what turning the setting off would do.
- If the setting could not be read, the button is drawn as in A. A press answered `setting_on` goes to the `setting_on` row of C.

### C. Every answer to a press

While starting, the button reads "Starting…" for at least 600ms. It carries `aria-disabled` and keeps focus. Two quick presses send one request.

| Answer | What shows | Said (page status region, polite) | Focus |
|---|---|---|---|
| `queued` or `already_pending` | The item as pending and no longer marked: the pending block under "Edit title and tags", with "Reading this page…" (or image, note), the pending paragraph and "Check now". The metadata line loses "Not analyzed". The paragraph, the sending line and the button go. The owner's title, tags and note stay | Reading this page… / Reading this image… / Reading this note… | "Check now", in the same task as the button goes, before paint |
| `ready` (already analyzed, from a stale tab) | The page reads the item again and shows it | Ready | The title |
| `ready`, and the read shows it is still not analyzed (a race with the setting) | The button reads "Analyze this" again. Nothing else changes | Not analyzed | Stays on the button |
| `ready` or `failed`, and the read finds it pending | The pending block, as for `queued` | Reading this page… (or image, note) | "Check now" |
| `failed` | The page reads the item again and shows the failed block, with "Try again", the paused sentence, or neither, as built | Page couldn't be read / Image couldn't be read / Note couldn't be read, when it has "Try again"; nothing otherwise (USE-207) | "Try again". If retry is paused, the paused wrapper. If there is neither, the status line and paragraph (USE-207; the title before) |
| `setting_on` | The sending line and the button are replaced by block B, with "Not started." at the start of the sentence. The item is unchanged and the page does not reload | Nothing. The focused text is read out once | The wrapper of block B |
| `busy` | The button returns, enabled. The line goes under it | Through the alert region | Stays on the button |
| `limit` (429 `analyze_limit`) | The button returns, enabled. The line goes under it | Through the alert region | Stays on the button |
| No usable answer, none in time, or 5xx | First the read below. If it does not find the item started, the button returns with the "couldn't start" line | Through the alert region | Stays on the button |
| Signed out (including a sign-in still missing its second step) | The signed-out message and "Sign in again" go under the button | Through the alert region | Stays on the button |
| `not_found` | The not-found screen, as for every press on the item page | — | As before |
| `account_changed` | Home's out-of-date notice, whose paragraph gains " This item wasn't changed." (`notChanged`). It is true: nothing was written or sent | — | As before |

**The read before "Couldn't start".** After no usable answer or a 5xx, the page reads the item once, with its usual wait.
- If the item is no longer not analyzed (pending, ready and analyzed, or failed), the page shows it as the matching row above.
- If the item is still not analyzed, or the read fails, the page shows the "couldn't start" line.
- If the read meets an ended session, another account or a deleted item, its answer is not shown. The next press meets the same answer and shows it.
- A second press after a press that did queue answers `already_pending`, so the page then shows the pending block.

| Element | Text |
|---|---|
| Refused, setting on | Not started. Analyzing is paused while “Don't analyze new items” is on: it would send this item to an AI provider. |
| Busy | Not started. An earlier read of this item is still finishing. Try again in a few minutes. |
| Limit | Not started. Items can be sent for reading only so often, and the limit has been reached for now. Try again in 24 hours. |
| No answer, or server error | Couldn't start. Check your connection and try again. |
| Signed out | You've been signed out. Sign in again to continue. / Sign in again (link) |

**Why the limit line stays true.** It does not say whose count was used up: this item's, the account's, or the count shared with "Try again". "Sent for reading" covers both retrying and analyzing. "Try again in 24 hours" is always enough: the per-item count looks back 24 hours, and the account count resets at 00:00 UTC. It stays true as long as any limit uses windows of at most 24 hours or one UTC day.

**The route's fixed `message`s**, for other callers; the page uses its own words above:

| Code | Message |
|---|---|
| 409 `setting_on` | Analyzing is paused while “Don't analyze new items” is on. |
| 409 `busy` | An earlier read of this item is still finishing. |
| 429 `analyze_limit` | The limit for sending items to be read has been reached for now. |
| 500 `server_error` | Analyzing could not be started. Try again. |

### D. Settings, "New items", helper line 2

The rest of the section is unchanged. Line 2 is in [1. Settings, the "New items" note](#1-settings-the-new-items-note):

> Turning this on also stops items that are still waiting, including the rest of an import in progress. Turning it off later doesn't analyze them: use “Analyze this” on an item's page for that. While it's on, “Try again” and “Analyze this” are paused.

### E. Elsewhere, nothing new to draw

- **Home and search rows:** unchanged, with no button on rows. After a `queued` press, going back shows the row as pending without "Not analyzed", through the existing `noteSeen`. Once the item is analyzed, the search reason line follows the existing rules.
- **"Edit title and tags":** unchanged. The owner's title and tags are kept through the analysis (decision 92).
- **Link block:** a final address may appear after the read (USE-57). Nothing new.
- **Pending at the daily AI limit:** the item page still says "Reading this page…". Home's notice explains the wait.

### F. Accessibility

- **Tab order:** … "Copy link", the USE-57 controls, the note's "Show all", then "Analyze this" (or "Open Settings" when paused), then "Delete item".
- **Contrast**, light then dark: the sending line `muted` 5.6 and 6.9 to 1; the button label `accent` 7.0 and 9.4; the outlined border `border-strong` 3.5 and 4.7 to 1; `danger` lines 6.9 and 9.1.
- **Targets:** the button is 48px tall. "Open Settings" and "Sign in again" are at least 44px.
- **Focus:** the usual visible ring. Focus after each answer is in C. Focus never falls to the top of the page.
- **Announcements:** fixed words only, said once each. The refusal lines go through the alert region, which is always present. `setting_on` is not announced, because its text gets focus.
- **Not by colour alone:** refusals have the error icon and words, and the paused state has the crossed-eye icon and words.
- **200% text and 320px:** the sending line and sentences wrap, the button grows with its label, icons stay 16px and aligned with the first line, and nothing scrolls sideways.
- **Dark:** tokens only.
- **Attributes:** no saved data in any attribute or announcement. Every string here is fixed.

### G. Do not approximate

- The not-analyzed paragraph (USE-54 and USE-50 tables), and "Not analyzed" in the metadata line while the item is not analyzed.
- "Try again", its states, its words and its paused sentence. A failed item marked "don't analyze" stays as built: no button and no paused sentence.
- The pending block's words and "Check now".
- Home rows, search, the add sheet, the edit sheet and "Delete item".
- No confirmation sheet and no bulk analyze. Nothing marks an analyzed item "don't analyze" again.
- No disabled "Analyze this": while paused it is replaced, never greyed out.
- "Not started." appears only after a press.

### Built in USE-61

These settle what the spec above left open. The designer agreed with all three on 8 December 2026.

- **The limits are "Try again"'s, counted together with it:** 3 reads again of one item in any 24 hours and 50 a day for the account (UTC), whether by "Try again" or "Analyze this". Decision 109, taken on the owner's behalf under the 30-minute rule on 8 December 2026. The limit line is true for these limits.
- **An item saved "don't analyze" gets one more press than an item the setting stopped.** The per-item count leaves out an item's first reading, exactly as for "Try again". For an item the setting stopped, that is the job its save queued, so it can be analyzed three times in 24 hours. For an item saved "don't analyze", which had no job, its first analyze is its first reading, so it can be analyzed four times. The limit line is true for both.
- **A `ready` or `failed` answer whose read then fails** shows that read's answer as every other read on the page does: the not-found screen, the out-of-date notice, the signed-out line, or "Couldn't start" for no answer. Only the read after no usable answer keeps its own answer back.

## Limits (USE-100, USE-101, USE-102, USE-116, USE-189)

Each account can hold 500 items, add 50 new items a day and use 25 MB for images. All accounts together share a daily AI limit, and each account has request limits. The numbers come from the server. Decided by the owner on 9 December 2026. No Stitch: every state reuses an existing layout.

The designer's spec is the comment "Design: words for the cap states" on USE-100 (9 December 2026). Each pull request adds its own part here: B (USE-102) sections 1, 2, 4 and 6; C (USE-101) section 3 and the space row; D (USE-100) section 5; E (USE-116) sections 7, 8 and 9.

**Built in USE-102:** sections 0, 1, 2 and 6 (the items and new-items-today rows and line 1), and section 4 for the item and daily limits: the fit notes, the planned cut, and the end states for `daily_limit` and `item_limit`. Section 3 and the space parts of sections 4 and 6 followed in USE-101 (below), and sections 7 and 8 in USE-116 (below). The add sheet, the share page and the import page read the numbers from the 429's `limit` and `resetsAt`, or from `my_limits()`; none is written in the code. The times use the browser's own clock style, as USE-38's do, so "1:00 tomorrow" below reads "1:00 AM tomorrow" in a 12-hour locale.

**Built in USE-101:** section 3, and the space parts of sections 4 and 6: the "space for images is full" fit note, the space note before starting with `TYPICAL_IMPORT_BYTES` (150 KiB, measured on 9 December 2026, see `src/lib/limits/limits.ts`), the `storage_full` end state, the "Space for images" row and line 2 in Settings. The add sheet, the share page and the import read the space from the 429's `limitBytes`, or from `my_limits()`; a refusal without it leaves "(25 MB)" and "Images can use up to 25 MB" out rather than guess. The image's bytes go to the app, which stores them (decision 116: no upload links), so the app answers `storage_full` in the one reply, also when another upload took the room at the same moment; nothing is uploaded again.

**Built in USE-189:** in section 4, the import cap: its numbers and order, its three fit notes, its end state, and the Finished paragraph when an import used exactly what imports had left. The designer's spec is the comment "Design: words and states for the import cap" on USE-189 (19 December 2026); the owner confirmed the numbers that day. The cap comes from `my_limits()` (`import_cap`) and from the 429's `limit`; none is written in the code. The add sheet, the share page, the capture token's reply and Settings are unchanged: other saves are refused only at the day's 50, which their words already say, and none of them mentions the cap.

### 0. Rules for every string

* **Numbers come from the server and are never written into code.** Examples use the decided values: 500 items, 50 new items a day, 25 MB, $1.00 for the whole app. The numbers are read from `my_limits()`. The 429 body for `daily_limit` and `item_limit` also carries `limit`, and for `storage_full` it carries `limitBytes`, so that a refusal can name its number without a second read. They are the account's own numbers. The token path's fixed `message` has no number.
* **Counts** are written as elsewhere, with grouping (`1,000`). Strings take the singular for a count of 1, as USE-82 does.
* **`{time}`** is the reset time from `resetsAt`, or from `Retry-After` for `slow_down`. It is written as "1:00 tomorrow" or "19:00 today", in the browser's own time zone and clock style, with "today" or "tomorrow" taken from the browser's calendar. Midnight is written the same way: in London in winter, a British English browser shows "0:00 tomorrow" and a US English one "12:00 AM tomorrow". These are USE-38's rules: never "midnight", never UTC. Saving, requests and the daily count reopen exactly at that moment, so these strings say "**from** {time}". Only the AI pauses keep "until {time} at the latest", because a raised limit can end them sooner. Where the server renders first (Settings, the notices), the server leaves out the clause that holds the time, and the browser adds it.
* **Sizes.** Bytes ÷ 1,048,576, because the owner decided that 25 MB is 25 × 1024 × 1024 bytes. The limit is written as a whole number ("25 MB"). Space used has one decimal place and is **rounded down** ("3.2 MB"). An amount above 0 but below 0.1 MB is written "under 0.1 MB", so space in use never looks like nothing. At the start of Settings' "Space for images" value it takes a capital: "Under 0.1 MB of 25 MB", as the image allowance's row does (the designer, 17 December 2026, reviewing USE-166). Exactly 0 bytes is written "0 MB", with no decimal place ("Space for images · 0 MB of 25 MB"; the designer, 9 December 2026, answering USE-101). An account over its limit shows its real amount, not clamped ("31.4 MB of 25 MB"). A no-break space goes between the number and "MB".
* **Icons and colour.** Every state has a word and an icon. Colour never carries it alone.
  * **A wait with a known end:** the daily limit, the AI pauses, and the request limit for the day. These use the pause-circle in `pending`, as the weekly export limit does.
  * **A state that asks the person to act:** the item limit and the space limit. These use the info icon. Its text is `foreground` where it stands in for an error, and `muted` in a note.
  * None of these uses `danger` or the error icon. Nothing is broken. The one exception is a per-minute `slow_down` in a place that already shows refusals in its error slot. That keeps the slot as it is today.
* **Never retried by themselves:** `daily_limit`, `item_limit` and `storage_full`.

### 1. Daily limit reached (`daily_limit`)

| Where | Exact words | Icon, colour | Follows | Assistive tech |
| -- | -- | -- | -- | -- |
| Add sheet, error slot above Save | Couldn't save: you've reached the daily limit of 50 new items. You can save again from 1:00 tomorrow. | pause-circle `pending`, text `label` `foreground` | `limit`, `resetsAt` | Read through the sheet's alert region, once |
| Share page, a new state | Status "Not saved". Heading **Today's saving limit is reached**. Paragraph: Nothing was saved. You can save 50 new items a day. Share it again from 1:00 tomorrow. Block: What was shared. Button: outlined "Go to your items" only | pause-circle `pending` | `limit`, `resetsAt` | Alert, once, with the heading and the paragraph. Focus goes to the `h1` (the share page's rule) |
| Token reply `message` | This account has reached its daily limit of new items. Try again after the time in resetsAt. | | | |
| Import | Section 4 | | | |

* The add sheet keeps everything filled in, as for every error, and "Save" stays enabled.

### 2. Total item limit reached (`item_limit`)

| Where | Exact words | Icon, colour | Follows | Assistive tech |
| -- | -- | -- | -- | -- |
| Add sheet | Couldn't save: your library has reached its limit of 500 items. Delete items you don't need to make room. | info, text `foreground` | `limit` | Alert region, once |
| Share page | Status "Not saved". Heading **Your library is full**. Paragraph: Nothing was saved. Tuckaway holds up to 500 items for each account. Delete items you don't need, then share it again. Block: What was shared. Button: outlined "Go to your items" only | info, `foreground` | `limit` | Alert, once. Focus goes to the `h1` |
| Token reply | This account has reached its limit of items. Delete items in Tuckaway to save more. | | | |

* "Reached" stays true for an account that is already over the limit (owner answer 9). It never says "full at 500" when the account holds 612.
* A number the reply does not carry is left out of the words, never guessed ("the daily limit of new items", "its limit of items").

### 3. Storage full (`storage_full`)

The refusal means "this file would pass the limit", not "you are at 25 MB". So the words say **there isn't enough space left**, and never "your space is full", unless Settings shows it full.

| Where | Exact words | Icon, colour | Follows | Assistive tech |
| -- | -- | -- | -- | -- |
| Add sheet, image with text in the field | Couldn't save this image: there isn't enough space left for images (25 MB). Delete images you don't need, or remove the image to save just the note. | info, `foreground` | `limitBytes`, whether the field has text | Alert region, once |
| Add sheet, image with an empty field | Couldn't save this image: there isn't enough space left for images (25 MB). Delete images you don't need to make room. | the same | the same | the same |
| Share page | Status "Not saved". Heading **No space for this image**. Paragraph: Nothing was saved. Images can use up to 25 MB, and there isn't enough left for this one. Delete images you don't need, then share it again. Links and text can still be shared. Block: What was shared. Button: outlined "Go to your items" only | info, `foreground` | `limitBytes` | Alert, once. Focus goes to the `h1` |
| Token reply | There isn't enough space left in this account for this image. Delete images in Tuckaway to make room. Links and notes can still be saved. | | | |
| Confirm finds no file and `my_limits()` is full (plan section 3) | The same words as above for that place | | | |

* **Built in USE-101:** the last row is reached another way. The app takes the image's bytes and answers `storage_full` itself, before storing them or when storage refuses them, as said under "Built in USE-101" above; the confirm is never reached. Without `limitBytes` the add sheet leaves out " (25 MB)" and the share page's second sentence reads "There isn't enough space left for this image."

### 4. Import: what fits now, and continuing another day

**Fits** = min(items left, saves left today). **Items left** = `items_max − items`. **Saves left today** = `items_per_day − items_today`. A value below 0 counts as 0. When the space for images is full (`files_bytes ≥ files_bytes_max`), fits = 0.

**The import cap (USE-189).** Imports stop once the day's new items, however they were saved, reach the **import cap**, `import_cap` from `my_limits()`: 40 of the day's 50. **Kept** = the day − the import cap, 10. **Cap left** = the import cap − `items_today`, at least 0. With a cap, **fits** = min(U, items left, cap left), and 0 when the space for images is full. When the server sends no cap, or it isn't below the day (Kept is 0), cap left is the saves left today and the page reads as it did before USE-189, except that a full space for images is now named first.

**Which limit is named,** checked in this order (since USE-189; before, the one that gave the smaller number, with the item limit named on a tie):

1. The space for images is full.
2. Items left ≤ cap left: the item limit, because waiting a day doesn't help.
3. No cap, or the day is full (saved ≥ the day): the daily limit.
4. Otherwise: the import cap.

**U** is the usable images chosen. On Continue, it is "To import", including "Also import…" when that is on.

**Where.** On Chosen and on "Continue your last import", 12px below the summary line, or below its "aren't JPEG…" line, and before the USE-56 estimate note. It uses the page's Note style (16px icon, 8px gap, `meta`). The estimate note's count becomes the number being imported now.

| Case | Exact words | Icon | Button |
| -- | -- | -- | -- |
| Fits ≥ U | No note | | Import 400 images (unchanged) |
| 0 < fits < U, the daily limit named, some saved today | Only 38 of these fit today. Your account takes 50 new items a day, and 12 are saved already. The first 38 are imported now; the rest can be imported from 1:00 tomorrow. | pause-circle `pending` | **Import 38 images** |
| The same, none saved today | Only 50 of these fit today. Your account takes 50 new items a day. The first 50 are imported now; the rest can be imported from 1:00 tomorrow. | pause-circle `pending` | Import 50 images |
| 0 < fits < U, the import cap named, nothing saved today (USE-189) | Only 40 of these fit today. Your account takes 50 new items a day. Imports stop at 40 of them, so the last 10 are kept for everything else you save later today. The first 40 are imported now; the rest can be imported from 1:00 tomorrow. | pause-circle `pending` | Import 40 images |
| The same, some saved today | Only 28 of these fit today. Your account takes 50 new items a day, and 12 are saved already. Imports stop at 40 of them, so the last 10 are kept for everything else you save later today. The first 28 are imported now; the rest can be imported from 1:00 tomorrow. | pause-circle `pending` | Import 28 images |
| 0 < fits < U, the item limit named | Only 20 of these fit. Your library holds up to 500 items and has 480. The first 20 are imported now. To import the rest, delete items you don't need. | info `muted` | Import 20 images |
| Fits = 0, the daily limit | None of these fit today. Your account takes 50 new items a day, and they're all saved already. Choose these again from 1:00 tomorrow. | pause-circle `pending`, text `label` `foreground` | No Import button. "Choose again" is the only action, as for "None usable" |
| Fits = 0, the import cap: the cap ≤ saved < the day (USE-189) | None of these fit today. Your account takes 50 new items a day, and 43 are saved already. Imports stop at 40 of them, so the 7 left are kept for everything else you save later today. Choose these again from 1:00 tomorrow. | pause-circle `pending`, text `label` `foreground` | the same |
| Fits = 0, the item limit | None of these fit. Your library has reached its limit of 500 items. Delete items you don't need, then choose these again. | info, `label` `foreground` | the same |
| Fits = 0, the space for images is full | None of these fit. Your space for images is full: 25 MB. Delete images you don't need, then choose these again. | info, `label` `foreground` | the same |
| Space left < the images to import × `TYPICAL_IMPORT_BYTES` | Your space for images has 3.2 MB of 25 MB left, which may not hold all of these. If it fills, the import stops and says so. | info `muted` | unchanged |
| `my_limits()` couldn't be read | No note. Refusals part-way are handled by the end states below | | |

* For one image: "Only 1 of these fits today.", "The first 1 is imported now", "None of these fit" stays as it is, and "Choose this again". "Import 1 image" as USE-82.
* **Screen readers.**
  * The Import button's `aria-describedby` is the fit note, then the space note, then the estimate note, in that order.
  * When fits = 0 there is no Import button. The summary line's description gains the note, so it is heard when focus lands on the summary line.
  * None of these notes is a live region.
* **`TYPICAL_IMPORT_BYTES`.** The developer measures it: the size of a typical phone screenshot after the app's own shrinking, rounded up. It goes in `src/lib/limits/` with a comment saying how it was measured.
* **The import cap's notes (USE-189).** "The 7 left" is the saves left today; with exactly 40 saved it reads "the 10 left". For one: "the last 1 is kept", "the 1 left is kept", "and 1 is saved already". **The library guard:** the clause "so the last 10 are kept…" (or "the 7 left…") shows only when the library can still take that many items after this import, that is, items left minus the images this import saves is at least the clause's number. Otherwise the sentence ends at "Imports stop at 40 of them.", so the words never promise room the 500 won't hold. There is no note when everything chosen fits, even when the import will use the whole cap; Finished says so at the end (below). The words never say "share" or "cap": "share" is the Android share sheet's word.
* **Built in USE-102:** the page reads `my_limits()` when it loads and again when images are chosen. Only the first "fits" images still to send are sent, in the import's order; the rest stay in the device's record as not imported (`held`), so choosing the same images again carries them on with the same item ids.

**End states when a limit stops the import.** These cover the planned cut (the last of the N saved), and a refusal part-way, for example from a save on another device. "The other N" is the Left count, not the failed ones. The counts, the failure lists and the Reading block stay. "Try N again" and "Import more" are **not** offered. The one button is primary **Go to your items**, which keeps the device's record; the record's 7 days count from the last time this device worked on the import, so an import of more than 280 can be finished at 40 a day.

| Cause | Status line | Heading | Paragraph | Announced |
| -- | -- | -- | -- | -- |
| `daily_limit`, planned or part-way | pause-circle, **Done for today**, `pending` | 38 of 400 imported | Today's limit of 50 new items is reached. The other 362 can be imported from 1:00 tomorrow: open Import and choose the same images. The ones already saved are skipped. | status: "Import done for today. 38 of 400 imported." |
| `import_cap`, planned or part-way (USE-189) | pause-circle, **Done for today**, `pending` | 40 of 400 imported | Imports stop at 40 of the day's 50 new items, so the last 10 are kept for everything else you save later today. The other 360 can be imported from 1:00 tomorrow: open Import and choose the same images. The ones already saved are skipped. | status: "Import done for today. 40 of 400 imported." |
| `item_limit` | stop icon, **Stopped**, `foreground` | 20 of 400 imported | Your library has reached its limit of 500 items, so the other 380 weren't imported. To import them, delete items you don't need, then open Import and choose the same images. The ones already saved are skipped. | alert: "Import stopped. 20 of 400 imported. Your library is full." |
| `storage_full` | stop icon, **Stopped**, `foreground` | 120 of 400 imported | There isn't enough space left for images, so the other 280 weren't imported. To import them, delete images you don't need, then open Import and choose the same images. The ones already saved are skipped. | alert: "Import stopped. 120 of 400 imported. No space left for images." |
| `slow_down` for the day | pause-circle, **Done for today**, `pending` | 143 of 400 imported | Tuckaway has had too many requests from your account today, so the other 257 weren't imported. They can be imported from 1:00 tomorrow: open Import and choose the same images. The ones already saved are skipped. | status: "Import done for today. 143 of 400 imported." |

* Focus goes to the `h1`.
* When nothing was saved, the USE-91 rule applies. The heading is "Nothing was imported", and the paragraph names "the 400 images" instead of "the other 400", and leaves out "The ones already saved are skipped."
* With one left: "The other 1 can be imported…" and "the other 1 wasn't imported. To import it, …". "Choose the same images" stays plural (USE-88).
* "Your last import didn't finish", "Continue your last import" and Settings' "Your last import didn't finish: 38 of 400 saved." are unchanged. They already carry the import on.
* **`import_cap` (USE-189).** A part-way refusal by the cap comes when another tab's or device's import, or other saves, used the cap first. With nothing saved: "Nothing was imported", and "Imports stop at 40 of the day's 50 new items, so the last 10 are kept for everything else you save later today. The 400 images can be imported from 1:00 tomorrow: open Import and choose the same images." When a number is missing, or the refusal's cap isn't the one planned with, the first sentence is "Imports leave room in the day for everything else you save." The library guard applies: without it the first sentence ends at "…of the day's 50 new items." When the day itself is full, the `daily_limit` row shows, unchanged.

**Every image imported, and imports done for today (USE-189).** When the images to import were exactly what imports had left today (U = cap left, and less than the saves left today, when the import started), every one was saved, and the library still has room after it, Finished "All saved" keeps its status line (check-circle, **Done**), its heading ("40 screenshots imported") and its announcement ("Import finished. 40 of 40 imported."), and gains a paragraph 12px below the heading, `body-sm` `muted`: "Imports are done for today: they stop at 40 of the day's 50 new items, so the last 10 are kept for everything else you save later today. You can import more from 1:00 tomorrow." "Import more" isn't offered, because nothing more fits today; primary **Go to your items** is the one button, and drops the device's record, as now. The page works this out from what it planned when the import started, kept with the batch in memory only; when it can't tell, or that time has passed, Finished is as before. With failures, Finished is unchanged and "Try 9 again" stays; if the cap is reached meanwhile, the retry ends in the `import_cap` row above. The library guard applies.

### 5. Whole-app AI ceiling: reading paused for everyone

There are two new kinds of `paused`.

* **`"app"`.** Everyone's AI use together has reached the app's daily limit.
* **`"app_imports"`.** Imports and background embeds are held at 80% of that limit (owner answer 4).

The ranking becomes **off, credit, app, user, app_imports, imports**. Neither new kind shows an amount: not the app's total, not its limit, and not the person's own use. The signal is a single bit.

**How it differs from the other pauses:**

| | Line 1 | What it tells the person |
| -- | -- | -- |
| user (today) | Reading is paused until 1:00 tomorrow at the latest | Their own use and their own limit, with amounts |
| **app** | Reading is paused for everyone until 1:00 tomorrow at the latest | A limit everyone shares. No amounts. Their own limit is not the cause |
| credit (owner's words, unchanged) | Reading is paused: this Tuckaway's AI credit has run out. | No time. It lifts only when someone adds credit |

**`"app"`.** The notice layout of USE-38: a 20px pause-circle in `pending`, line 1 in `label` `pending`, line 2 in `meta` `muted`.

| Place | Line 1 | Line 2 |
| -- | -- | -- |
| Home, under the search box | Reading is paused for everyone until 1:00 tomorrow at the latest | Everyone using this Tuckaway shares one daily AI limit, and it has been reached. The pause can end sooner if that limit is raised. What you save is kept and read after that, with nothing for you to do. |
| Item page, pending item: it replaces the paragraph "The summary and tags will show here…". 8px below the status line, and "Check now" stays below it | the same | Everyone using this Tuckaway shares one daily AI limit, and it has been reached. The pause can end sooner if that limit is raised. This item is read after that, with nothing for you to do. |
| Settings, in the Limits section (section 6) | the same | the same as home |
| Import, the Reading block | the same | Everyone using this Tuckaway shares one daily AI limit, and it has been reached. The pause can end sooner if that limit is raised. The 292 waiting are read after that by themselves, which may take about 2 days. You can close this screen. |
| Import, the Start note | 292 imported images are waiting. Reading is paused for everyone until 1:00 tomorrow at the latest. | |

**On home** the notice shows whether or not anything is waiting, as the credit notice does, because search also turns to keywords. It is not shown while loading, in the empty state, in the error state or in the out-of-date state. The same rule applies in Settings.

**Small cases.**
* For one image: "The 1 waiting is read after that by itself, which may take about a day." and "1 imported image is waiting. Reading is paused for everyone…".
* When there is no estimate, ", which may take about 2 days" is left out.

**What the server renders first.** Line 1 stops at "Reading is paused for everyone". The browser adds " until 1:00 tomorrow at the latest".

**Spinners and search.** Every pending row and the import row show the still clock. Search answers by keyword, with no sign that it did.

**`"app_imports"`.** Only imported images wait. Only the import row shows the clock, and home shows the notice only while imported images wait, as `"imports"` does.

| Place | Line 1 | Line 2 |
| -- | -- | -- |
| Home | Reading imported images is paused for everyone until 1:00 tomorrow at the latest | When this Tuckaway's shared daily AI limit is nearly reached, imported images wait so that what everyone saves is still read. The pause can end sooner if that limit is raised. They're read after that, with nothing for you to do. |
| Import, the Reading block | the same | The first sentence and the second as on home, then: The 292 waiting are read after that by themselves, which may take about 2 days. You can close this screen. |
| Import, the Start note | 292 imported images are waiting. Reading them is paused for everyone until 1:00 tomorrow at the latest. | |

**Assistive tech.**
* The notices are not live regions. They are read in page order: on home after the search box, and on the item page after the status line.
* The import page announces once a visit, through its status region: "Reading paused for everyone until 1:00 tomorrow at the latest." (for `app_imports`: "Reading imported images paused for everyone until 1:00 tomorrow at the latest.").

**The item page for the other pauses.** The item page uses the same slot for `user`, `credit` and `off`. It takes home's words, with the last sentence changed for the item:
* user: "… This item is read after that, with nothing for you to do."
* credit: "This item is kept and read once credit is added."
* off: "This Tuckaway's daily AI limit is $0, so this item won't be described. You can find it by its link and your note."

The `app` case is required by USE-100. If the others are left out, those pauses show today's words on the item page, as now.

### 6. Settings: the "Limits" section

**Place.** A new section, 5th: New items, Save from other apps, Import, Export, **Limits**, Capture tokens, Sign-in, Account. It is 40px above, as every section is. The rows use the summary-row component of "Continue your last import": label on the left, value on the right, and hairlines above, between and below, at every width.

| Element | Exact words | Follows |
| -- | -- | -- |
| Section label (`h2`) | Limits | |
| Paragraph, `body-sm` `muted`, 16px below | Every account on this Tuckaway has the same limits. | |
| Row | Items · 312 of 500 | `items`, `items_max` |
| Row | New items today · 12 of 50 | `items_today`, `items_per_day` |
| Row | Space for images · 3.2 MB of 25 MB | `files_bytes`, `files_bytes_max` |
| At or over a limit, the value | Full: 500 of 500 · Reached: 50 of 50 · Full: 25.0 MB of 25 MB | The same numbers. A word, not a colour |
| Line 1, `meta` `muted`, 12px below the rows | New items today counts everything saved, imported or added with a token, including items deleted since. The count starts again at 1:00 tomorrow. | `resets_at`. The server renders it up to "since." |
| Line 2, 8px below | Space for images counts images still uploading or not yet saved. Links and notes don't use it. Deleting an image frees its space at once. | |
| The reading notice, 16px below | Section 5, for `off`, `credit`, `app` and `user` (not the import kinds) | `ai_budget_for_me` |
| Couldn't load | Couldn't load your limits. Check your connection and try again. Then an outlined "Try again" | |

**Values and assistive tech.**
* The space row and line 2 are left out while `files_bytes` is null, which was the case before USE-101 and is now only so for a database without its migration.
* "Full" is shown only when `files_bytes ≥ files_bytes_max`. Rounding down keeps "25.0" from showing too early.
* The rows are a `dl` and not live. A screen reader hears "Items, Full: 500 of 500".

### Built in USE-100

* **Built:** the `app` notice on home, on a waiting item's page and in Settings; `app_imports` on home and the import page; the import page's Reading block, Start note and announcement for both. On the item page only `app` is shown: `user`, `credit` and `off` keep today's words there, as section 5 allows.
* **Settings.** The notice is in the Limits section, 16px below line 1 (or below "Couldn't load your limits" and its "Try again"), for `off`, `credit`, `app` and `user`. It is not shown while the section loads.
* **The AI Gateway's own daily budget** (402 `quota_for_entity_exceeded`, at $1.50): the owner decided on 9 December 2026 ("sounds good for now") that it shows `app` with no time, not the credit words. Line 1: "Reading is paused for everyone". Line 2: "This Tuckaway's daily AI limit has been reached. What you save is kept and read once it resets, with nothing for you to do." On the item page the last sentence is "This item is read once it resets, with nothing for you to do."; in the import page's Reading block, "The 292 waiting are read by themselves once it resets. You can close this screen." and for one, "The 1 waiting is read by itself once it resets. You can close this screen." (confirmed by the designer, 9 December 2026). It lasts until a job goes through again or the UTC day ends, and the import Start note and announcement say "Reading is paused for everyone." and "Reading paused for everyone." with no time.
* **A whole-app limit of $0** shows "Reading is turned off", as a per-account limit of $0 does.

### 7. Too many requests (`slow_down`, 429)

**The words for one minute and for the day.**

* **Minute:** "Too many requests at once. Wait a minute, then try again."
* **Day:** "You've reached today's limit for {searching | loading items | loading images | exporting | images}. It works again from 1:00 tomorrow." ("loading images" and "images" since USE-130: the image limit, under the item page's picture and in an export stopped while it downloads images.)

| Kind | Place | One minute | For the day |
| -- | -- | -- | -- |
| Search | The error block | Heading **Too many searches**. Paragraph "Wait a minute, then try again." "Try again" and "Clear search" as today. Announced: "Too many searches" | Heading **Too many searches today**. Paragraph "Search works again from 1:00 tomorrow." "Clear search" only. Announced: "Too many searches today" |
| Item data | Home's "Show more", "Check now" and "Show all". Home shown again (USE-154) is counted too, and says nothing: it stays as it was left | The minute sentence, in that place's existing slot and style, with its button. "Check now" gets the line under the button | The day sentence with "loading items". No button |
| Images (USE-130) | The picture's "Try again" on the item page | The minute sentence under the picture, with "Try again" | The day sentence with "loading images". No button. A thumbnail on home or in search shows its placeholder |
| Export | Counting | "Couldn't count what you've saved. Too many requests at once. Wait a minute, then try again." and "Try again" | "Couldn't count what you've saved. You've reached today's limit for exporting. It works again from 1:00 tomorrow." No button |
| Export | Building | It waits by itself. A note under the counts (clock icon `muted`): "Too many requests at once. The export carries on by itself in a minute." Status, once: "Export waiting a minute." | Status pause-circle, "Stopped", `pending`. Heading **Export stopped for today**. Paragraph "Parts 1 and 2 are saved. You've reached today's limit for exporting. Start the export again from 1:00 tomorrow; it begins from part 1." (when the image limit stopped a download, USE-130: "…today's limit for images…") (nothing saved: "Nothing was saved. You've reached today's limit for exporting. Start the export again from 1:00 tomorrow.") Primary "Done". Alert: "Export stopped. Parts 1 and 2 are saved." (nothing saved: "Export stopped. Nothing was saved.") Focus goes to the `h1` |
| Capture | Add sheet | "Couldn't save: too many requests at once. Wait a minute, then try again." (the error slot as today) | "Couldn't save: too many requests from your account today. You can save again from 1:00 tomorrow." (pause-circle `pending`) |
| Capture | Share page | It stays in "Saving" and waits by itself. Paragraph: "Too many requests at once. This saves by itself in a minute." Status, once: "Waiting a minute, then saving." | Status pause-circle, "Not saved", `pending`. Heading "This wasn't saved". Paragraph "Tuckaway has had too many requests from your account today. Share it again from 1:00 tomorrow." Outlined "Go to your items" only |
| Capture | Import | It waits by itself. A note under the counts (clock icon `muted`): "Too many requests at once. The import carries on by itself in a minute." Status, once: "Import waiting a minute." | Section 4, the end states |
| All | Token reply | Too many requests. Try again after the number of seconds in Retry-After. | The same |

The search and export kinds count every request, not only embeds. The search embed cap (200 a day) is separate and silent: past it, search answers by keyword with no sign, as today.

**Waiting by itself.** A `slow_down` is waited out by itself only for a minute (`Retry-After` of 60 seconds or less), and only in the import, the share page and the export. Everywhere else the person is asked to try again, and for the day nothing waits. Since USE-194 the import's requests are turned away at four fifths of the minute (48 of 60), so that other saves keep room. It waits with the same note and status.

### 8. Stopped account (USE-116)

**Where:** sign-in, at the point where the sign-in service gives its "banned" answer (after the code, or after Google). It goes in the step's error slot. Since USE-265 also on the sign-in page when the app signs out a session of a stopped account: the same line, in the same place, as after Google.

**Words:** "This account can't sign in. If you think this is a mistake, ask whoever runs this Tuckaway."

**The code request:** if the "banned" answer comes when the code is asked for, USE-31's rule of one reply for every outcome wins, and nothing new shows.

**Assistive tech:** the step's alert, once.

The stopped account is not a limit state: it uses the error icon in `danger`, as a refusal in the sign-in step does. The code field is not marked wrong (no red border, not invalid), because the code was right.

### 9. What must not change

* Numbers come from the server, never from constants in the copy. Times are local, with "from" for limits and "until … at the latest" for AI pauses. Never "midnight", never UTC.
* `daily_limit`, `item_limit` and `storage_full` are never retried automatically. The add sheet keeps the draft.
* "Saved" still means confirmed by the server. A refused save never shows or announces "Saved".
* No limit state uses `danger` or the error icon, except the per-minute `slow_down` in an existing error slot.
* The AI notices never show the app's total, its limit or a price. `app` and `app_imports` show no amount at all. Search looks the same at every AI pause.
* The credit words are the owner's and are unchanged.
* Nothing tells the person to raise a limit, and no screen has a control for one.
* Only imports stop at the cap; every other save can use the whole day (USE-189).
* "Delete" is the only way to make room that the words offer. Waiting is offered only for the daily limits and the request limits.

### Built in USE-116

* **Built:** sections 7 and 8, everywhere the table names; and section 9, which no earlier pull request had added. `src/lib/limits/slow-down.ts` holds the words. "One minute" is a `Retry-After` of 60 seconds or less, and the time for the day is now plus `Retry-After`, in the browser's own time zone and clock style, as section 0 says.
* **The minute in an existing error slot** keeps that slot's error icon and `danger`, as section 0 allows: search's error block, the add sheet, the item data's slots, and the export's counting line. The day's sentence in the same slots has the pause-circle in `pending` and `foreground` text, and where the table says "No button", the slot's button (Check now, Show all, Show more, the image's Try again, the export's Try again) is not drawn.
* **Waiting by itself.** The import and the export wait out the `Retry-After` and send the same request again, spending none of their tries; while any lane waits, the note shows under the counts, and the status says it once each time a wait starts. The share page saves again after the wait, staying in "Saving".
* **Search's pace** (fix round 1 of PR #120). A slow typist's search runs after each key, so while search is turned away for a minute the page sends nothing, not by typing, Enter or "Try again" (disabled until then); what is typed shows the same block at once. When `Retry-After` has passed, the text in the box is searched once, after the usual pause. After a refusal for the day nothing is sent until the page is loaded again. A refusal holds even when it answers a search typed over since, and leaving home and coming back while it holds sends nothing either. The default limit is 30 searches a minute, not the owner's 20, recommended on 10 December 2026 and standing, since the owner did not object (USE-116): natural typing measured 16 searches in 49 seconds, and "invoice from the plumber" typed at 600 ms a key sends 20.
* **Focus.** When a day's refusal takes away the button that was pressed ("Show more", "Check now", "Show all", and the picture's "Try again" or "View full size"), focus moves to the line that replaces it, which takes `tabindex="-1"`. "Check now"'s line then sits 8px under the paragraph.
* **After Google**, the stopped account's words are the sign-in page's Google notice ("stopped"): first line "This account can't sign in.", second line "If you think this is a mistake, ask whoever runs this Tuckaway.", with the error icon, as "Google sign-in didn't work." has. The code step shows the one sentence in the code field's error slot, with the error icon, but the field keeps its usual border and is not marked invalid; focus goes to "Sign in", as for "Sign-in is busy".

## This item can't be read (USE-136)

Designed on 11 December 2026 for USE-136. Since USE-136 the app reads saved content stored plain or encrypted. When an item's saved text won't open, the item shows one fixed state on home, in search results and on its page, and its export record is marked unreadable. The issue and the plans call the state "This item can't be read". On screen it says "This item can't be shown": see [Decisions (USE-136)](#decisions-use-136). Which fields each screen opens, and so when an item is in this state, is in the architect's plan on USE-136, section 4.

The state never says why, and shows nothing that was saved. No word, name or announcement mentions a key, encryption, damage, tampering or another account.

There is no Stitch render: the spec is complete in words, from the tokens under [Design system](#design-system). Copy in quotes and tables is exact. For an item in this state, this section wins over [Item row](#components), [Item detail (USE-21)](#item-detail-use-21), [Search (USE-20)](#search-use-20), [Delete an item (USE-45)](#delete-an-item-use-45) and [Export (USE-46)](#export-use-46).

### Decisions (USE-136)

- **The words are "This item can't be shown".** In Tuckaway "read" is what the app does to a page, a picture or a note: "Reading this page…", "Page couldn't be read" ("Couldn't read this page" before USE-207). A failed item that can never be read already says "This can't be read, and trying again won't help. What you saved is still here.", which is the opposite of this state. "Can't" is the house word for a standing fact ("can't be exported", "can't be opened from here"); "Couldn't" is for an attempt that another try may fix.
- **One look for every kind and status.** A pending, failed, not-analyzed, edited or token-added item in this state looks like any other. Status words, "Not analyzed", the token line and the edited line would each make the state vary, so none of them shows.
- **The app's words, in the app's type.** On a row the words take the title's place in sans and `muted`, never in the serif of saved titles, so they can't pass for a title someone saved. On the item page they are the `h1`, serif like every heading.
- **Still a row, still a page.** The item keeps its place on home and can appear in search results. Its row opens its page, where "Delete item" is, and it has the Delete every row has (USE-214).
- **Calm, not an error.** No `danger`, no error icon, no try button and no "Couldn't". The page has one action, "Delete item", and does not urge it: an item in this state may show again later (the architect's plan on USE-136, question 1).
- **No picture either.** An image item in this state shows no picture or thumbnail, though its export still holds the file. Part 7 (USE-140) uses this same state for a picture that won't open.
- **A picture that won't open (USE-140).** An image item turns into this state on its page when the image route answers that its picture's file won't open: the page draws the state as for a reply that turns the item (focus to the heading), and keeps it for the rest of the visit, whatever the item's later replies say. Until the page is opened, home and search can't know, and its row shows the kind's icon in place of the thumbnail, as for any picture that fails to load. No new screen; the export lists the picture as missing.

| Words | Verdict |
|---|---|
| This item can't be shown | **Taken** |
| This item can't be read (the study's) | Not taken. "Read" means the app's reading, as above |
| This item can't be opened | Not taken. Its row still opens its page |
| This item is unavailable | Not taken. It sounds like a passing fault, so it invites a retry |
| This item is damaged | Not taken. It names a cause |

| Row | Verdict |
|---|---|
| A. The words in the title's place, then the kind and the time | **Taken.** The same words lead the row and the page |
| B. The kind word as the title, and the words as a status in the metadata line | Not taken. A link titled "Link" reads as a saved title, and the status line holds states that change, such as "Page couldn't be read" (USE-207; "Couldn't read this page" before) |
| C. Left out of home and search | Not taken. It would look deleted, and with no row the owner could not find it to delete it |

### 1. The row, on home and in search results

| Part | Spec |
|---|---|
| First line | "This item can't be shown" in `body-sm` (Geist 15px), weight 500, `muted`, where the title would be. It is the row's link, as a title is. Never cut at two lines: the words wrap whole |
| Metadata line | As on every row, `meta`, `muted`: the kind icon and the kind word ("Link", "Image" or "Note"; for a link, never the site), " · ", the time. Nothing else |
| Right side | Links and images: the thumbnail placeholder (56px, `sunken`, the kind icon in `muted`), never a picture. Notes: nothing |
| Search reason line | None, whatever matched |
| Hover, press, focus | As on every row: the `sunken` fill, and the 2px `accent` outline just inside the row |

- Left out: the title, the site, the picture, the status words ("Reading this page…", "Page couldn't be read" and the others) and "Not analyzed".
- In search results the row counts as a match ("3 matches") and keeps the server's order. It can be found by meaning, or by a field that still opens.
- Back from its page, focus is on the row, and the row shows what the page found (`noteSeen`), as it does for status today.

### 2. The item page

Header, paragraph, "Delete item". Nothing else.

| Part | Spec |
|---|---|
| Title | The `h1`: "This item can't be shown". `heading` (Newsreader 22px, weight 500), `foreground`, 24px below the top bar, wrapping as needed |
| Metadata line | 8px below. `meta`, `muted`: the kind icon, the kind word, " · ", "Saved 12 Nov 2026 at 14:05", as today. No "Not analyzed" |
| Paragraph | 20px below, where a status block would be. `body-sm`, `muted`. No icon and no label. By kind, below |
| Delete item | After the 1px `border` hairline with 20px above and below: **Button, outlined danger**, as on every item page |

| Kind | Paragraph |
|---|---|
| Link | The link and any note, title, summary, tags and page text can't be shown. You can still delete it. |
| Image | The image and any note, title, summary, tags and text read from it can't be shown. You can still delete it. |
| Note | The note and any title, summary and tags can't be shown. You can still delete it. |

- **Left out:** the token line, the edited line, "Edit title and tags", the pending and failed blocks ("Check now", "Try again"), the picture ("View full size"), the link block ("Open link", "Copy link", "Show full address", the address it led to), "Your note", "Summary", "Tags", the read text ("Show all"), and the not-analyzed paragraph ("Analyze this"). None is drawn disabled: each is simply not there.
- **The confirmation** is Delete's, with one change: its title line reads "This item can't be shown", as the `h1` does. Its paragraph, pending line and provider line keep their own rules, and so do its answers and what happens after deleting.
- **Tab title:** "Saved item · Tuckaway", as for every item.
- **Unchanged:** loading, "Couldn't load this item", "Page not found", signed out and the out-of-date notice. "Couldn't load this item" is a fault to try again. This state is not, and the two share no words.
- **A reply that brings the item back in this state** (after "Check now", "Try again", "Analyze this", or the read after a save): the page redraws as above, an open edit sheet closes and keeps nothing, and focus goes to the `h1` (tabindex -1, no visible outline), which is read out. Nothing else is announced.

### 3. Export, the Done screen

Each item in this state is a record in `items.json` with `unreadable: true` (the architect's plan on USE-136, section 5). The Done screen says how many.

| Element | Spec |
|---|---|
| Line | Under the summary rows, only when at least one item is in this state: 16px error icon, 8px gap, `meta`, `muted`, like the images line. 12px below the rows, or 8px below the images line when that shows |
| Rows | No new row. "Items" already counts these items: each is in `items.json` |

| Count | Text |
|---|---|
| Several | {n} items can't be shown in Tuckaway, so the export has no link, note, title, summary, tags or read text for them. In items.json they're marked as unreadable. |
| One | 1 item can't be shown in Tuckaway, so the export has no link, note, title, summary, tags or read text for it. In items.json it's marked as unreadable. |

- `{n}` has a thousands separator, as everywhere on the page.
- **The Finished announcement** gains, after the images part, " {n} items can't be shown, and are marked as unreadable." (one: " 1 item can't be shown, and is marked as unreadable."). Example: "Export finished. 4 images couldn't be included. 2 items can't be shown, and are marked as unreadable."
- The same in an export without images. Nothing changes before Done.

### 4. Accessibility

- **Names.** The row's link: "Link: This item can't be shown" (or "Image: ", "Note: "), with the kind word visually hidden and the words visible, both text nodes; then the metadata, as on every row. The page's `h1` reads the same. Fixed words only.
- **Focus.** On the page: wordmark, "Back", "Delete item". Back on home or in search, focus is on the row that was opened. Delete's focus rules are unchanged. A reply that turns the item into this state moves focus to the `h1` (section 2).
- **A fixed state, not an error.** No `danger`, no error icon, no try button, and "can't", not "couldn't". The page's one action is "Delete item". The row has the Delete every row has (USE-214), whose red shows only when the owner reveals it.
- **Contrast**, light then dark: the row's words, `muted` on `background`, 5.6 and 6.9 to 1, and on the `sunken` hover fill 5.1 and 5.5; the `h1`, `foreground`, 16.0 and 14.8; the paragraph, the metadata and the export line, `muted`, 5.6 and 6.9; "Delete item", `danger`, 6.9 and 9.1.
- **Targets.** The row is at least 64px tall and all of it is the link, apart from its Delete (USE-214). "Delete item" is 48px tall.
- **Not by colour alone.** The state is said in words.

### 5. Phone, desktop, 320px, 200% text and dark theme

- **390px.** The row's words fit on one line beside the thumbnail. The paragraph runs to two or three lines, and "Delete item" is in the first screen.
- **320px.** The row's words still fit on one line at the default text size. Nothing scrolls sideways.
- **200% text.** The row's words wrap to two or three lines and the row grows; the thumbnail stays 56px; the metadata wraps by the row's rule for " · ". The `h1` and the paragraph wrap; "Delete item" grows with its label; icons keep their size.
- **Desktop.** From 768px, the 640px column, as for home and the item page. Rows have 12px side padding inside it.
- **Dark theme.** Tokens only: `muted` `#A99F92` and `foreground` `#EFE9E0` on `background` `#1A1714`, the hover fill `sunken` `#2E2924`, `danger` `#F2A69E`.

### 6. Do not approximate

- The same words on the row, the `h1` and the confirmation's title line, and nothing saved anywhere near them.
- Only the kind and the date show. No title, site, picture, status words, "Not analyzed", token line, edited line, reason line, link, note, summary, tags or read text.
- "Delete item" is the only control on the page, and no control is drawn disabled.
- No `danger`, no error icon and no "Couldn't" on the row or the page, apart from the row's Delete when the owner reveals it (USE-214).
- The row stays in home's list and in search results, and opens its page.
- Never a cause, in any word, name or announcement.
- The export line counts these items apart from images left out, and says how `items.json` marks them.

### 7. For the developer (USE-136)

| Words | Where |
|---|---|
| "This item can't be shown" | One constant in `src/lib/items/summary.ts`, which client components import, used by the row, the `h1` and the confirmation's title line |
| The page's paragraph, by kind | `src/lib/items/detail-view.ts`, beside `FAILED_PARAGRAPH` |
| The export line and the Finished announcement | `src/lib/export/copy.ts`, beside `notIncludedLine` and `finishedAnnouncement` |

- The row and the page draw the constant, never a title from the reply.
- Decision 128's row in `docs/ARCHITECTURE.md` quotes "This item can't be shown" (words in docs/DESIGN.md).
- `README.txt` and the README's format table describe `unreadable` in the page's words: "true when the item can't be shown in Tuckaway. Then url, finalUrl, note, description and edited are null, and a link is left out of bookmarks.html."

### Decisions to confirm (USE-136)

- Designer's decisions, which the owner may change: the words; the row's words in sans `muted`; no reason line in search; "You can still delete it."; the export's line without a summary row.
- **No picture for an image item in this state**, though its export holds the file. Recommended: keep. It keeps one state for every kind, and part 7 (USE-140) needs it for a picture that won't open.
- **The architect's question 1** (one state even when the main key is wrong) is the owner's. This design follows its option (a). If (b) is chosen, its notice is designed then.

## Image allowance (USE-166)

*Designer, 17 December 2026.* Each account has an image allowance per billing cycle. It is the owner's number, 300 MB by default, and the owner changes it with one SQL line. What counts: each image the app sends to the account (home, search, the item page, export) and each file the worker reads for it (describing, the clean copy, retries, "Analyze this"). A 304 is free. Deleting never gives anything back. At the allowance, images stop loading and new images wait to be read until the cycle turns. Saving of every kind, notes, links, search, corrections, delete and settings carry on. The architect's plan is the comment e568d2b9 on USE-166. The owner's decisions (17 December 2026) are the comment aa6072de. No Stitch: every state reuses a built layout.

### Decisions (USE-166)

- **One term: "image allowance".** It is defined once wherever it first appears: "Each account has an image allowance of 300 MB a month for loading and reading images". Later it is just "your image allowance". The words never say "egress", "data transfer", "bandwidth", "billing" or "quota".
- **"Reached", never "used up" or "you used".** "Your image allowance for this month is reached." The sentence states a fact and doesn't say who did it.
- **"A month" and "this month", with the exact time it starts again.** The period is the billing cycle, not the calendar month, so every sentence that says "this month" also names the time, or sits beside a line that does.
- **"Load" for pictures shown and exported, "read" for describing.** "Read" is the app's existing word for the AI step ("Reading this image…").
- **Pause-circle in `pending`, never `danger` or the error icon.** It is a wait with a known end (Limits, section 0). That covers the notice, the lines, the export rows and the thumbnails (in `muted` there).
- **No "at the latest".** Nothing a person can do ends the hold sooner. Only the owner raising the number does, and a page drawn before that drops the notice at its next load. "At the latest" would add doubt to a time that is exact.
- **No home warning before it is reached** (owner point 1). Export warns before starting when its images may not fit.
- **The add sheet doesn't change.** Saving an image while the allowance is reached shows nothing new. Home's notice, behind the sheet, already says "new images are read after that". The new row arrives pending with the still clock. A line in the sheet would add reading to the capture moment and tell nothing new.
- **The capture-token reply doesn't change.** Telling the token path would need a new service-key read (Done when, rule 2).
- **Export finishes, not stops** (owner decision 3). The part being built is completed with the images that arrived and becomes the last part.

### 0. Values and rules for every string

| Value | Source | Written |
|---|---|---|
| `{time}` | `resets_at` from `data_budget_for_me()`, or `resetsAt` in the image route's 429 `data_budget` | `localDateTime(resetsAt, now)` from `src/lib/limits/limits.ts`: "5:30 on 24 January", or "5:30 tomorrow" / "19:00 today" when it is that close. It uses the browser's own time zone and clock style ("5:30 AM on January 24" in a US browser). Never UTC, never "midnight". In the examples, "5:30 on 24 January" stands for any of these |
| `{allowance}` | `budget_bytes` | `budget_bytes ÷ 1,000,000`, a whole number, then a no-break space and "MB": "300 MB". **Decimal MB here**, because the owner's number is 300,000,000 bytes (plan section 1). Dividing by 1,048,576, as the space row does, would show "286 MB" |
| `{used}` | `used_bytes` | The same division, **rounded down**, a whole number. 0 is "0 MB". Above 0 and below 1 MB is "under 1 MB". Over the allowance it shows as it is, not clamped: "302 MB". It is prefixed "about", because a small image counts as a 256 KiB unit |
| `{left}` | `budget_bytes − used_bytes`, at least 0 | As `{used}` |
| Reached | the `reached` boolean from the server | Never worked out in the browser from the two numbers |

- **The time is drawn in the browser** (Limits, section 0). Where the server renders first (home, Settings, the item page, the import Start note), it leaves out the clause holding the time, and the browser adds it. The server's version of each line is given below.
- **No other account's numbers and no app total**, anywhere.
- **Not live** unless a row below says it is announced.

### 1. Home: the notice (plan state 1)

Shown when `reached` is true. It is not shown while loading, in the empty state, in "Couldn't load your items" or in "This tab is out of date" (the USE-38 rule). It stays while the search box holds a query, so it also covers search results (plan state 3). Layout: the USE-38 [Notice layout](#notice-layout). It sits 16px below the search box, with "Recent" 20px below it. It has a 20px pause-circle in `pending`, line 1 in `label` `pending`, and line 2 in `meta` `muted`. There is no box and no control.

| Element | Exact words |
|---|---|
| Line 1 | Images are paused until 5:30 on 24 January |
| Line 1, server's render | Images are paused |
| Line 2 | Each account has an image allowance of 300 MB a month for loading and reading images, and yours is reached. Your images are kept and load again then. Saving, notes, links and search work as usual, and new images are read after that, with nothing for you to do. |

- **With an AI notice as well** (USE-38, USE-56, USE-100): both show. The allowance notice comes first, because it explains what is on screen (the thumbnails), and the AI notice follows 16px below it. "Recent" stays 20px below the last notice.
- **When `{time}` passes with home open:** the notice stays until home is read again, on reload, on "Show more" or when home is shown again (USE-154). It is never announced. Thumbnails that already fell back to the placeholder stay as placeholders until then.
- **Home learns `reached` and `resets_at`** with the page and with every `GET /api/items` reply, as it does `ai_budget_for_me` (see section 14).

### 2. Home and search: thumbnails and rows (plan states 1 and 3)

| Part | While `reached` is true |
|---|---|
| Image row's placeholder | The built [Thumbnail placeholder](#components): 56px, `sunken`, 6px radius. The centred icon is a **20px pause-circle in `muted`** instead of the image icon. The picture is still requested as today, and a picture the browser already holds is drawn over the placeholder, as today. A picture that is refused leaves the placeholder showing. It never shows the browser's broken-image icon (USE-130's rule stands) |
| Link row's placeholder | Unchanged: the link icon. Links are not affected |
| Pending image row | The **still clock** in place of the spinner, with "Reading this image…" unchanged, as under the AI pauses (USE-38) |
| Pending link and note rows | Unchanged: the spinner. They are still read |
| Import row (plan state 9) | Line 2's icon is the still clock. **Line 3 ("The rest may take about 2 days") is left out**, because the wait is set by the allowance, not by that estimate |
| Failed and ready rows | Unchanged apart from the placeholder |

An image row with no picture to ask for keeps the image icon, because there is nothing on hold.

- The placeholder's icon is `aria-hidden`, as now. A row's accessible name and description don't change. The notice explains it once, read in page order after the search box.
- `muted` on `sunken`: 5.1 to 1 light, 5.5 dark. It passes 3 to 1 for an icon.
- When `reached` is false, or could not be read, every placeholder shows its kind icon, as today. A picture refused part-way through a visit then shows the image icon, which is the existing "didn't load" look and is calm.

### 3. Item page: the image block (plan state 4)

The USE-130 flow is unchanged: a picture that does not load is asked for once more, without a press, so the page learns why. When that answer is the 429 `data_budget`:

| Part | Spec |
|---|---|
| Box | The placeholder box stays: `sunken`, 4:3. Its centred icon becomes a **24px pause-circle in `muted`** |
| Line, 8px below | A 16px pause-circle in `pending`, 8px gap, text in `label`, `foreground`. This is the slot and style of the day's image limit (Limits, section 7) |
| Exact words | Your image allowance for this month is reached. This image loads again from 5:30 on 24 January. |
| Buttons | **No "Try again"** and no "View full size" |
| Focus | Unchanged when the page asked without a press. When the person pressed "Try again" and this is the answer, the button goes and focus moves to the line (`tabindex="-1"`), as for the day's limit (USE-116) |

- A picture the browser already holds shows as usual. No line appears, which is true.
- The `{time}` comes from the 429's `resetsAt`, so this works even when the page was drawn before the allowance was reached.

### 4. Item page: an image waiting to be read (plan state 5)

For an image item that is pending while `reached` is true. The status block keeps its status line, with the **still clock** in place of the spinner and "Reading this image…" in `pending`. The pending paragraph ("The summary and tags will show here…") is replaced by a notice. It is the slot the AI pauses use (Limits, section 5): 8px below the status line, with "Check now" staying below it.

| Element | Exact words |
|---|---|
| Line 1 | Reading images is paused until 5:30 on 24 January |
| Line 1, server's render | Reading images is paused |
| Line 2 | Each account has an image allowance of 300 MB a month for loading and reading images, and yours is reached. This image is kept and read after that, with nothing for you to do. |

- **Ranking, one slot:** off, credit, **image allowance**, app, user. The allowance comes before the daily pauses because it lasts longer. A note or a link never shows it.
- Not announced on arrival. It is read in page order after the status line.

### 5. Item page: "Try again" and "Analyze this" on an image (plan state 6)

**Before the press.** The button is offered as today, because the press works: it queues the image, which then waits. One line tells the person first.

| Where | Line |
|---|---|
| Failed image: 8px below the failed paragraph, before "Try again" | `meta`, `muted`, 16px pause-circle in `pending`, 8px gap: "Your image allowance for this month is reached. If you try again now, this image is read after 5:30 on 24 January." |
| Not-analyzed image (USE-61): 8px below the sending line, before "Analyze this" | The same style: "Your image allowance for this month is reached. If you analyze it now, this image is read after 5:30 on 24 January." |
| Server's render of either | It stops after "is reached." The browser adds the second sentence |

**After the press**, when the answer is `queued` or `already_pending`, the pending block shows with the section 4 notice, and the line above goes.
- **Said** (the page's polite status region): "Reading images is paused until 5:30 on 24 January." This replaces "Reading this image…" for this case only.
- **Focus:** "Check now", as built.

Every other answer is as built (USE-33, USE-61).

### 6. Add sheet (plan state 7)

**Nothing changes.** The sheet shows no new line before or after saving, and the "Saved." announcement is unchanged. The image row arrives as "Uploading…", then pending with the still clock (section 2), under home's notice, which already says that new images are read after that time.

### 7. Android share page (plan state 8)

Saved state only, for an image, when the owner's "Don't analyze new items" setting is off and the save's reply says the allowance is reached (see section 14):

| Element | Spec |
|---|---|
| Line | 8px below the privacy line. 16px pause-circle in `pending`, 8px gap, `meta`, `muted` |
| Exact words | Your image allowance for this month is reached, so this image is read after 5:30 on 24 January. |
| Item row | Home's row, pending, with the still clock (section 2) |

- Not announced. "Saved." is announced as today, and the line is read after the privacy line.
- With the setting on, or for a link or a note, there is no line.
- If the reply carries no time, there is no line. The page never guesses.

### 8. Capture tokens

**The reply doesn't change:** 201, `{ "id": "…", "status": "saved" }`. The image is saved and waits like any other. The person sees why in the app. This keeps the token path from reading the allowance, which would be a new service-key use (Done when, rule 2).

**The image route's 429 body**, for any client:

```json
{ "error": "data_budget", "message": "This account's image allowance for this month is reached. Images can be loaded again after the time in resetsAt.", "resetsAt": "2027-01-24T00:00:00Z" }
```

### 9. Screenshot import (plan state 9)

The rules of USE-56 apply, with the allowance ranked after off and credit and before app, user, app_imports and imports. Only analyzed batches change: an import with "Don't analyze" has nothing to read.

| Place | Exact words | Style |
|---|---|---|
| Chosen, and "Continue your last import": the note before starting. It **replaces** the USE-56 estimate note | Your image allowance for this month is reached, so these are imported now and read after 5:30 on 24 January. | The page's Note style: 16px pause-circle in `pending`, `meta`, `muted`. In the Import button's `aria-describedby`, where the estimate note was |
| Reading block, line 1 | Reading images is paused until 5:30 on 24 January | The USE-56 state 7 notice layout, 12px below the counts |
| Reading block, line 2 | Each account has an image allowance of 300 MB a month for loading and reading images, and yours is reached. The 292 waiting are read after that by themselves, which may take about 2 days. You can close this screen. | |
| Reading block, one waiting | … The 1 waiting is read after that by itself, which may take about a day. You can close this screen. | |
| Reading block, no estimate | ", which may take about 2 days" is left out | |
| Start page note | 292 imported images are waiting. Reading them is paused until 5:30 on 24 January. (one: "1 imported image is waiting. Reading it is paused until 5:30 on 24 January.") | Pause-circle in `pending` in place of the spinner |
| Server's render | Line 1 "Reading images is paused". The Start note "… Reading them is paused." | |
| Announcement, once a visit (status) | Reading images paused until 5:30 on 24 January. | One pause announcement a visit, whatever its kind (USE-38) |

Uploads carry on as usual. Nothing about the allowance shows in Running, Paused or Connection lost.

### 10. Export (plan states 10 and 11)

**10a. Before starting, already reached.** The plan has images and `reached` is true. The layout is the weekly image limit's ([Export](#export-use-46), "Weekly image limit"): Plan ready's rows, then, in place of the parts line, paragraph, note and button, a notice.

| Element | Exact words |
|---|---|
| Notice line 1 (pause-circle, `label` `pending`) | Images can be exported again from 5:30 on 24 January |
| Notice line 2 (`meta` `muted`) | Each account has an image allowance of 300 MB a month for loading and reading images, and yours is reached. Your items, notes and links can be exported now. |
| Primary button | Export without images |
| Line under it, `meta` `muted` | Your items, notes and links, in one file. Images aren't included, so this doesn't use your image allowance. |

- **If the weekly limit also applies**, show whichever ends later: the allowance's `{time}` or the weekly `fullExportFrom`. Never show both. The other one would then still hold when the first one passes.
- **When the weekly notice shows and `reached` is true**, its line 2 becomes: "You can export up to {cap} images in 7 days. {left} are left this week, and your library has {images}." (with "is" when one is left). Pictures don't keep loading in the app while the allowance is reached, so that reason is left out (the designer, 17 December 2026, reviewing USE-166).
- The plan with no images shows nothing about the allowance.

**10b. Before starting, may not fit** (the one early warning). Shown in Plan ready when `reached` is false and the export's images would count more than `{left}`. Count each planned image as the route will: its bytes rounded up to whole 256 KiB units. It goes 12px below the rows, or below the missing-images line, in the page's Note style: 16px info icon, `meta`, `muted`.

> Your image allowance has about 30 MB left this month, and the images in this export need about 44 MB. If it runs out, the export finishes without the rest of the images.

"Start export" stays. Nothing else changes. The note is not announced. It is added to "Start export"'s `aria-describedby`.

**10c. Reached part-way.** A download is answered 429 `data_budget`. No lane takes another image (the USE-130 rule for the day's limit). Then:
- The images that already arrived are kept.
- The part being built is finished with them and becomes **the last part**.
- Parts after it are not built.
- Images refused for the allowance are **not** "Couldn't download". They are counted as **Not exported yet**: those planned for this part and every later part.
- The last part's `missing.json` lists all of their ids, so their items in `items.json` are marked as missing an image, as the line says.

**Part ready, when the allowance ended it:**

| Element | Exact words |
|---|---|
| Status line (check-circle, `foreground`) | Part 2 ready (unchanged) |
| Heading | Your export ends with part 2 (one planned part: "Your export is ready", unchanged) |
| Paragraph | Your image allowance for this month was reached while this part was built. Save it to finish the export. (one planned part: "Save it now. Your image allowance for this month was reached while it was built.") |
| Summary rows | As built (Items on part 1, This part, Images in it, Couldn't download, Can't be exported above zero), then **Not exported yet 1,770**: the value in `foreground` with a 16px pause-circle in `pending` after it. Not `danger` |
| Line under the rows, after any USE-58 lines, 8px apart | 16px pause-circle in `pending`, `meta`, `muted`: "1,770 images weren't downloaded because your image allowance for this month is reached. Their items are in the export, marked as missing an image. Images can be exported again from 5:30 on 24 January: start a new export then." (one: "1 image wasn't downloaded … Its item is in the export, marked as missing an image. …") |
| Primary button | Save part 2 (one planned part: "Save export", unchanged). The file keeps its planned name, such as `…-part-2-of-5.zip` |
| Try button | **None** while the allowance is reached, even when "Couldn't download" is above zero. Another try would be refused |
| Outlined button | Cancel export |

**If the part holds no images** (refused on its first image, part 2 or later), it isn't built. The page goes straight to Done, focus goes to the `h1`, and the Finished announcement is said.

**Done, when the allowance ended it:**

| Element | Exact words |
|---|---|
| Paragraph | 3,012 items and 1,210 images in 2 files, named tuckaway-export-2026-12-06-part-1-of-5.zip and so on. Parts 3 to 5 weren't built. (one file: "… in 1 file, tuckaway-export-2026-12-06-part-1-of-5.zip. Parts 2 to 5 weren't built." When the last planned part was built, or for one planned part, the second sentence is left out) |
| Summary rows | Items / Images / Files / Images not included (USE-58's reasons only, above zero, `danger`, unchanged) / **Not exported yet 1,770** (`foreground`, pause-circle in `pending`) |
| Line | The Part ready line above, word for word. It follows any USE-58 line, 8px below |
| Not encrypted, buttons | Unchanged |

**Announcements (status region):**

| Moment | Text |
|---|---|
| Part ready, ended by the allowance | Part 2 is ready to save, and it's the last. 1,770 images weren't downloaded: your image allowance for this month is reached. (Then USE-58's counts, each only above zero.) One planned part: "Your export is ready to save. 1,770 images weren't downloaded: …" |
| Finished | Export finished. Then USE-58's " 4 images couldn't be included." above zero. Then " 1,770 images weren't exported: your image allowance for this month is reached." |

Focus is as built: Part ready puts it on the Save button, and Done on the `h1`.

### 11. Settings: the Limits section (plan state 12)

A fourth row after "Space for images". It uses the same summary-row component, inside the same `dl`.

| Element | Exact words | Follows |
|---|---|---|
| Row label | Image allowance | |
| Row value | About 120 MB of 300 MB (0: "0 MB of 300 MB". Under 1 MB: "Under 1 MB of 300 MB") | `used_bytes`, `budget_bytes` |
| Row value, reached | Reached: about 302 MB of 300 MB | `reached` |
| Line 3, `meta` `muted`, 8px below line 2 | Image allowance counts each time Tuckaway loads one of your images for you to see or export, or reads one to describe it, including images deleted since. Images already on this device don't count again. It starts again at 5:30 on 24 January. | `resets_at`. The server renders it up to "don't count again." |
| Notice, when reached, 16px below line 3 | Section 1's notice, word for word. The reading notice (USE-100) follows 16px below it | `reached` |
| Couldn't read `data_budget_for_me` | The row, line 3 and the notice are left out. Nothing else changes | |

- A screen reader hears "Image allowance, About 120 MB of 300 MB", or "Image allowance, Reached: about 302 MB of 300 MB". The rows are not live.
- **At 320px with 200% text the value must wrap.** "Reached: about 302 MB of 300 MB" can't fit beside its label. When the two don't fit on one line, the value drops below the label, left aligned (the export's summary-row rule). The built rows use `whitespace-nowrap` on the value. Apply the drop-below rule to all four rows. It isn't blocking for the three built rows, which are shorter.

### 12. Accessibility, sizes and themes (plan state 13)

- **Contrast**: the existing tokens only. `pending` on `background` is 6.7 to 1 light and 9.3 dark. `muted` on `background` is 5.6 and 6.9. `foreground` is 16.0 and 14.8. The `muted` icon on `sunken` is 5.1 and 5.5.
- **Not by colour alone**: every state has its words and the pause-circle or the still clock. The thumbnails' pause-circle is a shape, not a colour.
- **No new controls.** "Export without images" is the built primary button, at least 52px. Nothing new needs a 44px check.
- **What a screen reader hears:**
  - The notices are plain `p`s, read in page order (home after the search box, the item page after the status line, Settings after line 3).
  - Thumbnails don't change a row's name.
  - The item page's image line is read when focus moves to it after a press.
  - The import and export announce as in sections 9 and 10.
  - Item page, after "Try again" or "Analyze this": "Reading images is paused until 5:30 on 24 January."
- **Phone, 390px:** home's notice line 1 takes one or two lines, and line 2 five or six.
- **320px with 200% text:** icons keep their size and stay level with the first line. The text wraps under its own indent. Nothing scrolls sideways. Home's notice is about 15 lines (line 1 three, line 2 about twelve), shorter than the USE-69 notice's 21, which was accepted. With an AI notice as well, home's first row starts below the fold at 320px and 200%. That is accepted: it happens only while both hold, and search stays at the top.
- **Desktop:** the 640px column. Notices line up with "Recent", 12px inside the column.
- **Dark theme:** tokens only. Check on the real screen in review that the pause-circle in `#A99F92` on `#2E2924` reads as a pause and not as a stain.
- **Reduced motion:** nothing new moves. The still clock is already the reduced-motion icon.

### 13. Do not approximate

- "Image allowance", "reached" and "a month" / "this month". Never "egress", "data", "bandwidth", "quota", "billing", "used up", "exceeded" or "you used".
- Every sentence that stops something gives `{time}` in the browser's time, through `localDateTime`. Never UTC, never "midnight", never "at the latest".
- `{allowance}` and `{used}` are in decimal MB (÷ 1,000,000). `{used}` is rounded down and prefixed "about". "Reached" comes only from the server's `reached`.
- Pause-circle and `pending`, never `danger` or the error icon, for anything the allowance causes. That includes "Not exported yet" in export.
- No "Try again" on the item page's picture, and no "Try the N again" in export, while the allowance is reached.
- Line 2 always says what still works: "Saving, notes, links and search work as usual", or in export, "Your items, notes and links can be exported now".
- No warning on home before the allowance is reached.
- The add sheet and the capture-token reply are unchanged.
- Never another account's figure or the app's total.

### 14. For the architect and developer (USE-166): what the screens need from the server

1. **Home and `GET /api/items`** carry `{ reached, resetsAt }` from `data_budget_for_me()`, read with the session, next to the AI status. That covers sections 1 and 2, and "Show more" and home shown again refresh it.
2. **The item page's server render** carries `{ reached, resetsAt }` for sections 4 and 5. Section 3 uses the 429's `resetsAt`.
3. **Settings** reads all four fields.
4. **The export plan reply** (or the page's server render) carries `{ reached, resetsAt, usedBytes, budgetBytes }` for 10a and 10b. The image download needs a new failure kind for the 429 `data_budget` that carries `resetsAt`. It is not a `slow_down`.
5. **A session save of an image** learns whether the allowance is reached, for the share page (section 7). Suggested: the capture reply for `auth === "session"` gains `imageWaitsUntil` (the `resets_at`) when the item is an image, is analyzed and `reached` is true, the way `skipAi` is session-only today. The other choice is for the share page to read `data_budget_for_me()` after "Saved". Never on the token path.
6. **The import page's 30-second check** carries `{ reached, resetsAt }` for section 9.
7. **The last part's `missing.json`** lists every image not exported because of the allowance (section 10c).

### Decided (USE-166)

- The allowance (300 MB), the free 304, export finishing without the pictures, and the clean copy waiting: the owner, 17 December 2026 (comment aa6072de).
- The words, the placeholder, no home warning, the unchanged add sheet and token reply: the designer, 17 December 2026. Owner points 1 (no home warning) and 2 ("a month", not "billing month") are open to the owner.

## Small copies of saved images (USE-115)

*Designer, 19 December 2026, overnight* (the comment 147361bc on USE-115), against main at `5b2ae7f`. **Decided overnight; the owner may revisit.** This covers only what the home list and search results show for an image item. Where the small copy is made is the architect's plan.

**No Stitch render.** Every state reuses parts already built: the [Thumbnail placeholder](#components) (`Thumbnail` in `src/app/(app)/item-row.tsx`) and the image row. A render would only repeat "Home - Loaded", whose failed rows show the placeholder. USE-136 and USE-166 had no render for the same reason.

### What changes on screen

One thing: **an image row with no small copy shows the placeholder and asks for nothing.** Today it loads the full file. Everything else looks as it does now; it just loads less.

### The image row's thumbnail, on home and in search results

| State | Shows | Notes |
| -- | -- | -- |
| The small copy is loading, or not yet near the screen | The placeholder: a 56px square, 6px radius, `sunken` fill, with the 20px image icon in `muted`, centred | Unchanged from today. The copy draws over the placeholder when it arrives: no fade, no spinner, no shimmer. `loading="lazy"` as today |
| The small copy is shown | The small copy, filling the 56px square, cropped from the centre (`object-cover`) | It looks as today. A copy about 400px on its longest side is sharp on a 3× screen (168 device pixels needed) for shapes up to about 2.4 to 1. Phone screenshots, at about 2.2 to 1, are sharp. A longer panorama is a little soft in the crop, which is fine at 56px |
| No small copy yet | The placeholder with the image icon. **Nothing is asked for, and never the full file** | An image saved before this change, until it gets a copy, and a capture-token save until its copy is made. Once the copy exists, it shows from the next load of home or search. No live update, no words, no "processing" mark |
| A small copy that can't be shown | The placeholder with the image icon, as for any picture that fails to load | A copy that won't decrypt, isn't in the account's own folder, is missing, or is refused. Never another account's picture, never the browser's broken-image icon. The row's words don't change (next section) |
| The image allowance is reached (USE-166) | As USE-166 says: where there is a small copy to ask for, the pause-circle in `muted`; where there is none, the image icon ("nothing on hold") | Small copies count toward the allowance (architect note 1) |

**Unchanged:**

* Rows and pages:
  * A just-saved row: it uses the device's own preview, and nothing is fetched.
  * The share page's row.
  * Link rows: the link icon.
  * Note rows: no thumbnail.
  * The item page: the full picture, as in USE-130.
  * Export: the originals only. Small copies are not exported.
* Accessibility:
  * `alt=""` on the picture and `aria-hidden` on the icons.
  * Row names stay the same, and nothing is announced.
* Themes and text size:
  * The dark theme: tokens only, `#2E2924` with `#A99F92`, 5.5 to 1.
  * 200% text: thumbnails stay 56px.

### "This item can't be read" and a small copy

The issue says a small copy copied from another account's folder, or one that won't decrypt, "shows the 'This item can't be read' state, never the other account's image". In the list, that means **the state's right side: the placeholder, never a picture.**

The row's words become "This item can't be shown" only when the app knows the item itself can't be read:

* from its saved text ([USE-136](#this-item-cant-be-read-use-136)), or
* after its page found that the original picture won't open (USE-140, part 7). The row then shows what the page found, as it does now.

A small copy alone never turns the row, for two reasons:

* An `<img>` can't tell the list why a picture didn't load.
* The original may be fine, and then the item page shows it in full. Turning the row would tell someone their item is lost when it isn't.

If the architect's plan lets the server learn that a small copy won't open, the row may show the full USE-136 state from its next load, with no new words or layout. The item page never uses the small copy, so it decides from the original, as it does today.

### Notes for the architect (USE-115)

1. **Allowance units.** USE-166 counts each image the route sends in 256 KiB units. A small copy is tens of KB, so counting each as 256 KiB would use the allowance several times faster than its real size and give back much of what this issue saves. Count small copies by their bytes, or by a smaller unit, if possible. No words change either way: "about" already covers the rounding.
2. **Space for images (USE-101).** Small copies count. The row's words ("Space for images · 3.2 MB of 25 MB") don't change.
3. **No fallback to the original** in the list or search, for any failure. That includes a copy that would pass the space limit. The list has only two outcomes: the copy, or the placeholder.
4. **No copy, no address.** A row's `thumbUrl` is null when there is no small copy, so the browser asks for nothing. The row already draws the placeholder for null.

### Do not approximate (USE-115)

* Never load the full file in the list or in search results, not even as a fallback.
* Never the broken-image icon, and never another account's picture.
* No new words, spinner or badge on the thumbnail.
* A failed small copy never turns the row into "This item can't be shown" by itself.

## Policy links (USE-169)

*Designer, 18 December 2026* (the comment a4743c4c on USE-169), against main at `c279121`. No Stitch render: the change is one line of links in two places, built from parts the app already has. Copy in quotes is exact. The owner's three open points went ahead as recommended (logged as defaults by the coordinator, 18 December 2026): quiet `muted` links, a footer in Settings, and no link to the public delete-account page.

### Decisions (USE-169)

1. **The links show on the sign-in email step and at the foot of Settings.** On sign-in they go under the padlock line ("Private by default…"), because the privacy policy explains that promise. In Settings they go in a footer after "Delete account".
2. **They open in a new tab, as the create step's links already do.** The public pages have no way back into the app, and an installed app on a phone has no back button. A new tab also keeps the typed address on sign-in. On Android the installed app opens the page in the browser, over the app. For the TWA later, leave usetuckaway.com out of its trusted origins, so the pages open in the browser's own view with its close button; check this on the device when the TWA is built.
3. **Order: "Privacy policy", then "Terms of use"**, as in the public site's footer. The create step keeps "Terms of use" first, matching the order of its box's words.
4. **Quiet, not accent.** Here the links are for reference, so they are `muted`, as "Settings" and "Back" are. On the create step they belong to a choice, so they stay `accent`.
5. **No link to usetuckaway.com/delete-account** from Settings or sign-in. That page only sends people to Settings. The privacy policy links it for anyone who can't sign in, and the Play listing uses it as its web link.
6. **The create-account step's words don't change.** Only its addresses become the live ones, which is the owner's setting.

### The link (one part, used in both places)

`PolicyLink` in `src/components/policy-link.tsx`, the create step's link with a colour option, so the two can't drift apart.

| Part | Spec |
| -- | -- |
| Element | `<a href={url} target="_blank" rel="noopener noreferrer">` |
| Text | `label` (14px) weight 500, underlined (offset 2px), **`muted`** here (`accent` on the create step) |
| Icon | 16px external-link icon after the last word, `ml-1`, the text's colour, `aria-hidden` |
| Name | Its words, then " (opens in a new tab)" as visually hidden text: "Privacy policy (opens in a new tab)" and "Terms of use (opens in a new tab)" |
| Target | At least 44px tall (`min-h-11`), as wide as its words and icon |
| Focus | The usual 2px `accent` outline with a 2px offset, for keyboard focus |
| Line | `flex flex-wrap`, 16px between links (`gap-x-4`), no gap between rows: each link is already 44px tall. No "·" is drawn |
| Contrast | `muted` on `background`: 5.6 to 1 light, 6.9 dark. The underline means colour isn't the only sign it's a link |

### 1. Sign-in, email step

| Element | Measurement | Text |
| -- | -- | -- |
| Padlock line | Unchanged, 32px below the "New to Tuckaway?" line (or below "Send code" / Google) | Private by default. Nobody else using Tuckaway can see what you save. |
| **Links line** | **8px below the padlock line** (`mt-2`). Starts at the column's left edge, not indented under the padlock text. The page's 40px bottom padding follows | Privacy policy · Terms of use |

* Only on the email step. The code step, the app-code step, the create step (it has its own links) and the closed and full views don't get this line.
* **Tab order:** after "Create an account" (or after "Send code" / "Continue with Google" when that line isn't shown). These are the last two stops on the page.
* Nothing is announced. A notice above, such as the Google notices, doesn't change this line.

### 2. Settings, the footer

| Element | Measurement | Text |
| -- | -- | -- |
| "Delete account" | Unchanged | Delete account |
| **Footer hairline** | **40px below "Delete account"** (`mt-10`). 1px `border`. On a phone it runs to the screen's edges, like the section labels' hairlines; on desktop it spans the 640px column | |
| **Links line** | **8px below the hairline**, 16px side margins on a phone (`px-4 md:px-0`). The page's 40px plus safe-area bottom padding follows | Privacy policy · Terms of use |

* **No heading.** It's a footer, not a setting, and each link's name says where it goes. No `h2` and no landmark label.
* **"Delete account" is no longer the last control on the page; these two links are.** USE-105's rule was about the account section's order, which hasn't changed.
* **Every state that shows the Account section shows the footer:** loaded, loading (`SettingsLoading`), and when tokens or the authenticator state couldn't be read. It reads nothing from the account. It goes with everything else when the tab is out of date. The page reads the addresses on the server and passes them to both `SettingsLoading` and `SettingsScreen`.
* **Tab order:** after "Delete account", last on the page.

### 3. When the settings are unset

`readPolicyLinks()` in `src/lib/auth/sign-up-settings.ts` gives each address on its own, with the check `readSignUpSettings` uses: `https:` only, no user name or password, no spaces around it, at most 2048 characters. Anything else counts as unset. `SIGN_UPS` doesn't affect it.

| `PRIVACY_URL` | `TERMS_URL` | Sign-in | Settings |
| -- | -- | -- | -- |
| set | set | Both links | Hairline and both links |
| set | unset | "Privacy policy" alone | Hairline and "Privacy policy" alone |
| unset | set | "Terms of use" alone | Hairline and "Terms of use" alone |
| unset | unset | **No line and no space.** The padlock line is last, as before | **No hairline, no line and no space.** "Delete account" is last, as before |

The create step stays as built: it opens only when both addresses and `TERMS_VERSION` are set, so its links line is always complete.

### 4. Phone, desktop, 320px, 200% text, dark

* **390px:** both links fit on one line in the 342px column (about 230px).
* **320px:** they still fit on one line (272px column on sign-in, 288px in Settings).
* **200% text:** the two links stack, each on its own 44px+ row, with the icon after the last word. Nothing scrolls sideways.
* **Desktop:** sign-in's 400px column; the Settings 640px column. Nothing else changes.
* **Dark:** tokens only. `muted` `#A99F92` on `#1A1714`, focus `#8FC7B4`.
* **Offline:** the link still opens a new tab, where the browser shows its own offline page. The app is untouched.

### 5. Do not approximate

* A new tab, with `noopener noreferrer`, the hidden " (opens in a new tab)", and the icon hidden from screen readers.
* The words "Privacy policy" and "Terms of use", in that order, here.
* No address in the code: both come from the settings, and an unset one leaves no link, no empty line and no hairline.
* No link to usetuckaway.com/delete-account.
* The links never go inside the padlock line's sentence, the checkbox's label or any heading.
* The proxy and the content security policy don't change. A link to another site needs nothing from either.

## Play test invitation (USE-174)

*Designer, 19 December 2026, overnight* (the comment 030f4a06 on USE-174, which replaces e642739f), against main at `5b2ae7f`. Every decision here was made overnight while the owner was asleep. **Decided overnight; the owner may revisit.** Copy in quotes and tables is exact.

Google Play lists Tuckaway publicly only after at least 12 testers have stayed in a closed test for 14 days (USE-112). The owner decided on 18 December 2026 to ask early users with one notice in the app, on Android only, with no email and no reward. A closed test admits only the people on its email lists or in its Google Groups. So the people the owner doesn't know join in two steps: the test's Google Group, then Google Play's opt-in page (the architect's plan, comment a2bd8eb5, and the product owner's scope update, comment 07cdf677). Whether the privacy policy gains a line about the group is the owner's question A on USE-174.

Stitch:

* **Build from:**
  * "Home - Play test invitation, two steps": the layout taken.
  * "…, two steps, group opened".
  * "…, two links, after Become a tester": the only render with the final words.
  * "…, two steps, dark".
  * "…, closed".
* **For the order with other notices only:** "…, under a reading notice".
* **Superseded, build nothing from them:** "Home - Play test invitation", "…, opened" and "…, dark (B)" (one link), "…, two steps, after Become a tester", and "…at the end of the list (variant, not taken)".

The ids are in the [screen table](#stitch-project). The words table below is the text.

### Decisions (USE-174)

1. **Under the search box, after any other notice, before "Recent".**
2. **Quiet, like the other home notices.** It has no box, fill, border or colour of its own, and no Google logo. The icon is a 20px phone in `muted`.
3. **It hides while the search box holds a query.** It comes back as it was when the box is cleared. The pause notices stay during search because they explain the results; this one doesn't.
4. **Two steps, in order, each with its own link:** "Join the group", then "Become a tester". Each step's words come before its link, and the second step starts "Then, once you're in the group".
5. **"Join the group" records nothing.** Only "Become a tester" and "No thanks" close the invitation, with the same single record, for good, on every device.
6. **After "Become a tester", the invitation stays until home is next loaded.** "No thanks" goes. A line under the links says the invitation won't show again, and what to do if Google Play turns the person away. Someone who skipped the group can still reach "Join the group".
7. **"No thanks" answers at once.** A done line replaces the invitation, and the record is sent in the background.
8. **The words say who sees what:** joining the group shows whoever runs this Tuckaway the person's name, profile picture, email address, the date they joined and their email setting for the group.
9. **On Android, wherever Tuckaway runs:** in a browser tab and in the app installed from Chrome. The page can't tell that app from the Play app, so it may show in the Play app too (product owner, 19 December 2026). Never on iPhone, iPad or a computer.
10. **In the page as first drawn.** Android is decided on the server, so the list never jumps when the invitation appears.
11. **Not on the empty-library guide or on `/guide`** (USE-107). When a first save turns the guide into the list, the invitation shows from the next load of home.

| Where it sits | Verdict |
| -- | -- |
| A. Under the search box, after any other notice. Stitch: Home - Play test invitation, two steps | **Taken.** People see it on arrival, it adds no step before search, and the search box stays where it is |
| B. At the end of the list's first page, above "Show more". Stitch: Home - Play test invitation at the end of the list (variant, not taken) | Not taken. Most visits never scroll there, and the floating Save button covers its words |
| C. A one-time sheet on arrival | Not taken. It puts a step between the person and search, and reads as a tour |
| D. A banner above the search box | Not taken. It moves the search box, which is home |

| After "Become a tester" | Verdict |
| -- | -- |
| A. The invitation stays until home is next loaded, without "No thanks", with a line and a hint under the links. Stitch: Home - Play test invitation, two links, after Become a tester | **Taken.** Google Play turns away someone who skipped the group, and their click has already closed the invitation. This way "Join the group" is still there when they come back. Focus stays on the link, so nothing has to move |
| B. A done line replaces the invitation at once, as in the architect's plan and the first spec's "…, opened" | Not taken. Someone who skipped the group would lose its link for good |
| C. "Become a tester" shows only after "Join the group" is pressed | Not taken. People already in the group would need a pointless step, and the page can't know who joined |

### 1. Where it shows

Order on home, top to bottom:

1. The search box.
2. "Item deleted." (USE-45), when it shows.
3. The image allowance notice (USE-166).
4. The AI notice (USE-38, USE-56, USE-100).
5. **The invitation.**
6. "Recent".

It is shown only when all of these hold:

* **On the server:**
  * Both owner settings are set and valid (section 7).
  * The account has no "closed" record.
  * The request comes from Android (section 6).
  * Home shows the list: not loading, not the empty guide, not "Couldn't load your items", and not "This tab is out of date".
* **In the browser:** the search box is empty.

It shows on no other page: not Settings, `/guide`, the item page, import, export, the share page or sign-in.

### 2. Layout

Phone at 390px. Stitch: Home - Play test invitation, two steps, for the layout; Home - Play test invitation, two links, after Become a tester, for the words.

| Part | Spec |
| -- | -- |
| Block | A `section` with `aria-labelledby` pointing at line 1. No box, fill, border or shadow. 16px below the search box or the last notice. Side padding 16px on a phone; from 768px, 12px inside the 640px column (`px-4 md:px-3`, as the other notices). "Recent" 20px below the block's last line |
| Icon | 20px outline phone (`PhoneIcon`), `muted`, `aria-hidden`, top-aligned with line 1 (`mt-0.5`). 8px gap to the text |
| Wrap | The icon and the text sit in `flex flex-wrap items-start`. The text column is `min-w-0 flex-1 basis-[calc(80px+7.5rem)]`, as in the guide's rows. When the column would be narrower than 200px (320px at 200% text), the icon moves 8px above line 1 and everything else takes the full width |
| Line 1 | `h2`, `label` (Geist 14px) weight 500, `foreground` |
| Paragraph | `p`, 4px below line 1, `meta` (13px, line height 1.4), `muted` |
| Step 1 | `p`, 12px below the paragraph, `meta`, `muted` |
| "Join the group" | 8px below step 1, on its own line. A link styled as the guide's outlined action (`ACTION` in `ways-to-save.tsx`): at least 48px tall, 16px side padding, 1px `border-strong`, 6px radius. Label in `body-sm` weight 500, `accent`, then a 16px external-link icon (8px gap), `aria-hidden` |
| Between the steps | A `role="status"` region under "Join the group", empty and taking no space until that link is pressed. Then it holds one line, 8px below the link: `meta`, `muted`, no icon |
| Step 2 | `p`, 16px below "Join the group", or below the line under it, `meta`, `muted` |
| Links row | 8px below step 2: "Become a tester" and "No thanks" in `flex flex-wrap items-center gap-x-4 gap-y-1` |
| "Become a tester" | As "Join the group" |
| "No thanks" | Text button: `label` weight 500, `muted`, at least 44px tall and wide, 8px side padding, no underline |
| After "Become a tester" | A `role="status"` region under the links row, empty and taking no space until the record is confirmed. Then, 12px below the row: a 16px check-circle, an 8px gap and the line in `label` weight 500, `foreground`. 4px below it, indented with its text, the hint in `meta`, `muted` |
| Focus | The usual 2px `accent` outline with a 2px offset |

### 3. Words

| Part | Exact text |
| -- | -- |
| Line 1 (`h2`) | Help bring Tuckaway to Google Play |
| Paragraph | Before Tuckaway can be on Google Play, it needs testers. It's the same Tuckaway, with your Tuckaway account and items. |
| Step 1 | First, join the test's Google Group. Joining shows whoever runs this Tuckaway your name, profile picture, email address, the date you joined and your email setting for the group. |
| Group link, visible | Join the group |
| Group link, accessible name | Join the group on Google Groups (opens in a new tab) |
| Between the steps | Opened in a new tab. When you've joined the group, go on to the next step. |
| Step 2 | Then, once you're in the group, become a tester with the same Google account. Install Tuckaway from Google Play and stay in the test for 14 days. |
| Play link, visible | Become a tester |
| Play link, accessible name | Become a tester on Google Play (opens in a new tab) |
| Text button | No thanks |
| After "Become a tester", line | Opened in a new tab. This invitation won't show again. |
| After "Become a tester", hint | If Google Play won't let you in, join the group above, then press "Become a tester" again. |
| Done line after "No thanks" | Invitation closed. It won't show again. |
| If "No thanks" couldn't be recorded | Invitation closed for now, but that couldn't be saved. It may show again next time. |

In each accessible name, the part after the visible label is visually hidden text inside the link, not an `aria-label`, so the name starts with what is seen.

Leave out any reward, "thank you", count of testers, urgency, or mention of iPhone.

Two things are left unsaid on purpose:

* **Two Tuckaway icons.** Someone who installed Tuckaway from Chrome and then installs it from Play has two icons and two share entries (USE-74, phone check 8).
* **"You'll only be asked once."** It would be untrue: the invitation shows on every visit until it's closed or followed.

### 4. The ways out

Stitch: Home - Play test invitation, two steps, group opened; Home - Play test invitation, two links, after Become a tester; and Home - Play test invitation, closed.

**"Join the group"**

* It opens the group in a new tab (`target="_blank" rel="noopener noreferrer"`). It records nothing and calls nothing on the server.
* On `click` and `auxclick` (middle button), the line between the steps shows under it. Pressing it again changes nothing more.
* Everything else stays as it is.

**"Become a tester"**

* **Right away:** Google Play's page opens in a new tab (`target="_blank" rel="noopener noreferrer"`). On `click` and `auxclick`, the record is sent in the background, without waiting and without `preventDefault`. Nothing changes on screen yet: the person is in the new tab.
* **When the server confirms the record:** "No thanks" goes, and the line and the hint show under the links. Everything else stays, both links included, until home is next loaded. Focus stays on the link.
* **If the record fails:** nothing changes and nothing is said. The invitation may show again on a later visit, and "No thanks" still closes it.
* **Pressing it again** opens the page again and sends the same record again, which changes nothing.
* A long-press "Open in new tab" isn't caught. The invitation then shows again until it's closed, which is acceptable.

**"No thanks"**

* **Right away:** the done line "Invitation closed. It won't show again." replaces the invitation and takes focus. The record is sent in the background.
* **If the record fails:** the failure line replaces the done line and takes focus: a 16px error icon and `label` in `danger`. There's no retry; closing it on a later visit records it then.
* **If the answer comes late,** after the person has moved focus elsewhere (the request can take up to 10 seconds), the failure line or the signed-out line still replaces the done line, but focus stays where they put it, as when counting finishes on the export page. The line isn't a live region, so it is not read out then; it stays on screen. (Decided overnight on 19 December 2026, after the design review; the owner may revisit.)
* It answers at once because the person is looking at it. After "Become a tester" the person is in the other tab, so that line can wait for the server and never says anything untrue.

**Signed out or out of date,** after either way out, are shown as for other home actions: "You've been signed out. Sign in again to continue." with the text button "Sign in again" below it, or home's "This tab is out of date" state.

**The done lines** use the "Item deleted." style ([After deleting](#delete-an-item-use-45)): a 16px check-circle, an 8px gap, then the words in `label` weight 500, `foreground`.

* The one after "No thanks" sits in the invitation's place, with "Recent" 20px below. It has `tabindex="-1"` and no visible outline. It goes when the person types in search, saves, presses "Show more" or leaves home, and the next home shows nothing in its place.
* They are not a toast, have no close button and are never stored.
* "Item deleted." and a done line here are independent; both may show at once.

**Until home is next loaded** means until a reload, a return to home from another page, or a new visit. A query hides the invitation as usual, and clearing it brings it back as it was.

* Keep the links the invitation was drawn with in its own state, so that refreshing home's data after a record doesn't remove it mid-visit.
* After either way out, going Back to home or reloading never shows it again.

### 5. Focus, reading order and screen readers

* **Reading and tab order:** search box, other notices, line 1, the paragraph, step 1, "Join the group", the line under it, step 2, "Become a tester", "No thanks", the line and hint after the links, "Recent", then the rows. The floating Save button comes after the list, as now.
* **Appearing and hiding aren't announced.** The invitation itself is not a live region.
* **The two `role="status"` regions** are in the page from the start, empty. So the line between the steps and the line after "Become a tester" are read politely when they fill, and focus doesn't move.
* **After "No thanks",** the done line takes focus and a screen reader reads it; Tab goes on to the first row. A failure line takes focus the same way, as a new element, so it is read too. An answer that comes after focus has moved on leaves focus where it is (section 4).
* **Names come from text,** with the hidden part inside each link (section 3). All icons are `aria-hidden`.
* **Keyboard:** each link opens with Enter; "No thanks" with Enter or Space.

### 6. Android, wherever Tuckaway runs

For the architect and the developer. The product owner decided on 19 December 2026 that it shows on Android in a browser tab and in the app installed from Chrome. The page can't tell that app from the Play app, so it may show in the Play app too; keeping it out is out of scope.

* **Android is decided on the server,** from the request's `User-Agent`, with `platformOf(userAgent, 0) === "android"` (`src/lib/share/install.ts`). Any Android browser counts. There's no `display-mode` check.
* **In the page as first drawn,** so the list never jumps. A check in the browser after load would move the list down by about 348px on every visit until the invitation is closed, just as the person may be pressing a row. Don't draw it after load.
* **Chrome's "Desktop site"** sends a computer's user agent, so the invitation doesn't show there. That's accepted.
* **Nothing tells the apps apart:** no referrer check, no `sessionStorage` marker and no inline script.
* **The one-line choice,** if the product owner revisits it: a browser tab only adds `(display-mode: browser)` as a CSS condition on the section (`hidden [@media(display-mode:browser)]:block`). That leaves out the app installed from Chrome as well as the Play app.

### 7. The owner's settings

The architect's plan and the product owner's scope update set these. The design depends on them only as follows.

* **Both are needed.** `PLAY_TEST_OPT_IN_URL` turns the invitation on, and blank means off. While it's set, the invitation shows only if it's this app's own opt-in link and `PLAY_TEST_GROUP_URL` holds a Google Group address. Otherwise nobody sees it.
* **When off,** nothing is drawn and no space is kept.
* **Turning it off:** blank the opt-in link when the production release (USE-74) is live. The invitation then goes for everyone at their next load of home.

### 8. Phone, 320px, 200% text, desktop and dark

* **390px:**
  * The block is about 348px tall. The paragraph and step 2 take 3 lines each, and step 1 takes 4.
  * "Recent" starts about 498px from the top, so the first rows are still in the first screen of an 844px phone.
  * After "Become a tester", the line and hint add about 90px.
* **320px:** the text column is 260px. The paragraph takes about 3 lines, step 1 about 5 and step 2 about 4. "No thanks" drops below "Become a tester". Nothing scrolls sideways.
* **320px at 200% text:**
  * The margins grow to 32px, and the icon moves above line 1.
  * The paragraph takes about 6 lines, step 1 about 9 and step 2 about 8. Each link's label may wrap inside its border, and "No thanks" drops below "Become a tester".
  * The block is about two screens tall, so the first row is well below the first screen. This is accepted, because one press closes it for good, as the USE-38 notices accept their height.
* **Desktop:** never shown on a computer. An Android tablet at 768px or wider uses the 640px column.
* **Dark:** tokens only. Stitch: Home - Play test invitation, two steps, dark.
  * `#EFE9E0`: line 1, the done lines, and the line after "Become a tester".
  * `#A99F92`: the paragraph, the steps, the line between them, the hint, "No thanks" and the phone icon.
  * `#8FC7B4` with a `#8C8275` border: the links.
  * `#F2A69E`: the failure line.
* **Contrast, light and dark:**
  * Line 1, the done lines and the line after "Become a tester": 16.0 and 14.8.
  * The paragraph, the steps, the line between them, the hint and "No thanks": 5.6 and 6.9.
  * Link labels: 7.0 and 9.4.
  * Link borders: 3.5 and 4.7 (3 to 1 needed).
  * The failure line: 6.9 and 9.1.
* **Targets:** 48px for the links, 44px for "No thanks". Nothing depends on colour alone, and nothing moves.

### 9. Do not approximate

* **The words:** exactly as in the table, including the hidden parts of the links' names, with no reward or thanks. The sentence that says what joining shows stays in step 1.
* **The order:** the group step and its link first, then Google Play's. The second step starts "Then, once you're in the group".
* **The links:**
  * The addresses come only from the owner's settings.
  * Each uses `target="_blank" rel="noopener noreferrer"`.
  * "Join the group" records nothing. Only "Become a tester" and "No thanks" send the record.
* **After "Become a tester":** the invitation stays until home is next loaded, without "No thanks". The line and hint show only once the record is confirmed.
* **Where it shows:**
  * It hides while the search box holds a query.
  * It never shows on the empty guide, on `/guide` or on any other page.
  * It's in the page as first drawn; the list never jumps when it appears.
* **The record:** both ways out write the same single record per account, and nothing else is recorded: no click counts, no time, no link.
* **The look:** no box, no Google logo, and no image or font from another site.

### 10. For the owner (not decided overnight)

1. **The privacy policy (question A on USE-174, publishing).** Joining the group shows you each tester's Google name and email address. I recommended no change before the group step was known. I now agree with the architect and the product owner: add one line before you set the links. The notice says it once, at the moment of choice; the policy is where people look later. (USE-204, 19 Dec 2026: the member list also shows each member's profile picture, join date and email setting; step 1 and the privacy policy now name them.)
2. **The group's settings (question B on USE-174).** Step 1 says joining shows *you* the person's Google name and email address. That stays the whole truth only while the group lets only its managers see its members. Recommended: yes to question B. (USE-204, 19 Dec 2026: the member list also shows each member's profile picture, join date and email setting; step 1 and the privacy policy now name them.)
3. **No way back.** As the issue says, once the invitation is closed or followed there is no way back to it. Someone who wants the links later would have to ask you. Recommended as is.

## Review account (USE-110)

*Designer, 20 December 2026* (the comment cfc725d0 on USE-110, with the change in bdf3acc9), against main at `b45841b`. The owner approved the words on 20 December 2026 (comment fc012ae9), keeping the second sentence of each Settings line. No Stitch render: every place reuses a layout that is already built, as USE-166 and Limits did. Words in quotes and in the table are exact, with straight apostrophes.

Google Play's reviewers sign in to one shared review account with a fixed code (docs/ARCHITECTURE.md, "The review account"). The database refuses that account capture tokens, the authenticator app and its own deletion. Its screens say so where each control was, and home says the account is shared.

### Words

| Where | Exact words |
|---|---|
| Home notice, line 1 | This is a shared review account |
| Home notice, line 2 | Anyone who signs in to it can see what's saved here, so don't save anything private. Capture tokens, the authenticator app and account deletion are turned off for it. |
| Settings, "Capture tokens", in place of "Create a token" | Capture tokens are turned off for this shared review account. With any other account, you can create them here. |
| Settings, "Sign-in", in place of "Turn on" | The authenticator app can't be turned on for this shared review account. With any other account, you can turn it on here. |
| Settings, "Account", in place of "Delete account" and its paragraph | This shared review account can't be deleted. With any other account, you can delete it here. |
| `/delete-account`, in place of its form | The same words as the "Account" line above |
| Refusal, only if a line wasn't drawn: the token sheet | Couldn't create the token: capture tokens are turned off for this shared review account. |
| Refusal, only if a line wasn't drawn: the turn-on sheet | Couldn't get a setup key: the authenticator app can't be turned on for this shared review account. Nothing changed. |
| Refusal, only if a line wasn't drawn: `/delete-account`, code view | Couldn't delete your account: this shared review account can't be deleted. Nothing was deleted. |

### Decisions (USE-110)

1. **The words don't name Google or Play.** The same account is meant for Apple's review later, and anyone who runs their own Tuckaway can use it for their own app store. Play Console's sign-in details already tell Google's reviewer why they are here.
2. **One term, "shared review account".** Home introduces it and each line repeats it, so each line makes sense on its own, read aloud or reached by a link. "Shared" is also the reason the three features are off.
3. **A line in place of each control, never a disabled control,** following the rule for paused controls and the "10 active tokens" line, which already stands in for "Create a token".
4. **Home: the first notice under the search box,** above the image and AI notices. It never changes during a visit, so the notices that come and go sit below it and it never moves. It stays while a search is typed, and it also shows on the empty-library guide, where a first save starts.
5. **The Play-test invitation never shows on the review account.** It asks people to join a Google Group, which would show the owner the reviewer's name and address, and it asks Google's reviewer to test the app they are reviewing.
6. **`/delete-account` keeps its explanation and loses its form.** The reviewer still sees what deleting does for any account. The line sits right under the first paragraph, so it is read first and isn't mistaken for a sixth "What is deleted" line.

### 1. Home notice

* **Place:** first in home's notice slot, in this order: the search box; "Item deleted.", when it shows; **this notice**; the image allowance notice; the AI notice; "Recent".
* **Layout:** USE-38's notice layout in its "Off" colours, as `PausedNotice` draws `off`: a 20px `InfoIcon` in `muted`, top-aligned with line 1 with no offset, as `PausedNotice` draws its icon, since the 20px icon matches `label`'s 19.6px line (the designer's comment said `mt-0.5`, which sets it 2px low; for the designer to confirm), with an 8px gap; line 1 in `label`, weight 500, `foreground`; line 2 4px below, in `meta`, `muted`. No box, fill, border, link, button or close control. Not `pending`, because nothing waits, and not `danger`, because nothing is wrong.
* **Spacing:** 16px below the search box or "Item deleted." (`mt-4 px-4 md:px-3`). The next notice sits 16px below it. When it is the last notice, "Recent" sits 20px below it (`mb-5`).
* **Empty-library guide:** 24px below the top bar, or 16px below "Item deleted.", with the guide's 24px side margins (`px-6 md:px-0`). "Save your first item" sits 24px below it, instead of 40px.
* **When it shows:** only when the server's `my_review_account()` read says true. The server draws it, so it is in the page as first drawn and the list never jumps. It doesn't change during a visit; a change shows at home's next load.
* **Not shown:** while home loads; on "Couldn't load your items" and "This tab is out of date"; when the read failed; while the review setting is blank, because the flag isn't read then.
* **Home only:** not on Settings, which has its own lines, and not on the item page, import, export, share, `/guide` or sign-in.
* **Play-test invitation:** in `src/lib/items/deps.ts`, `playTest` is null when the flag is true, and also when the flag couldn't be read while the review setting is set (architect's addendum acb0a7b6, part D).

### 2. Settings

All three lines use the "10 active tokens" line's style: a `p` with a 16px `InfoIcon` top-aligned with the first line (`mt-1`) and an 8px gap, in `body-sm`, `foreground`, with the margins of the control it replaces (16px on a phone, the column's edge from 768px). No id, no `tabindex`, and not a live region.

| Section | What the line replaces | Where it goes |
|---|---|---|
| Capture tokens | "Create a token" (or the 10-token line), and the empty-list paragraph "No tokens yet. Create one…" | 16px below "Items saved with a token count…". The intro and that line stay. Revoked tokens, if any, are listed below, as today |
| Sign-in | "Turn on" | 16px below the "off" paragraph. "Authenticator app", "Off" and the paragraph stay |
| Account | The paragraph "Delete your account and everything in it…" and "Delete account" | 32px below "Sign out everywhere", last in the section. The policy links follow, as today |

* **Loading:** as today. The flag arrives with the page, and the lines then take the place of the token stand-in and the delete block.
* **Tokens couldn't be read:** the line still replaces the button, and the error and "Try again" show below it.
* **Authenticator state couldn't be read:** the error and "Try again" show, as today; once read, "Off" shows with the line.
* **The flag couldn't be read, or the review setting is blank:** the controls show as for any other account, and the database still refuses (section 4).

### 3. `/delete-account`

View 1 for the review account, top to bottom: the `h1` and its paragraph, unchanged; **the line**, 16px below the paragraph, in the Settings style; "Keep a copy", 32px below the line, with its line and "Download everything"; "What is deleted" and its lines, unchanged; the page's bottom space. Not drawn: the code line, the security check (not loaded), the error area, "Email me a code", "Cancel" and the status region. The top bar's "Back" is the way out. View 2 can't be reached.

### 4. Refusals, only if a line wasn't drawn

The server functions `createToken`, `startSecondStep` and `deleteAccount` answer `review_account` for a page drawn before the account was marked, or when the flag couldn't be read. The design's rule applies: a failure another try can't fix offers no try.

* **Place:** the token sheet's error above "Create token"; the setup-key view, in place of the key, with no "Try again"; `/delete-account` view 2's error area.
* **Style:** the 16px info icon with `label` text in `foreground`, as `item_limit` in the add sheet (Limits, section 0). Not the error icon or `danger`.
* **Behaviour:** read once from that place's alert region, as its other failures are. Focus stays where it is.

### 5. Screen readers and focus

* **Home's reading order:** the search box; "Item deleted."; this notice, line 1 then line 2; the other notices; "Recent" and the rows; the Save button. The notice is two `p` elements in a `div`: not a heading, not a live region and never announced (USE-38's rule). Icons are `aria-hidden`; the words carry the meaning.
* **Settings:** each line is read in its section's order, after the text before the control it replaces. Nothing is announced and nothing takes focus. The tab order loses "Create a token", "Turn on" and "Delete account".
* **`/delete-account`:** focus on arrival goes where it does today. The line is read after the first paragraph.
* **Never in the words, an attribute or an announcement:** the review code, how this account signs in, "Google" or "Play". Settings' "Signed in as" line is unchanged.

### 6. Sizes and themes

* **390px:** the home notice is about 5 lines, about 100px tall, and the first rows stay in the first screen. Each Settings line takes two or three lines.
* **320px at 200% text:** everything wraps; icons keep their size and stay top-aligned with the first line; nothing scrolls sideways. The home notice is about 13 lines, accepted as for the USE-38 notice, because it carries the warning.
* **Desktop:** the 640px column. The notice lines up with "Recent" (`md:px-3`).
* **Themes:** tokens only. Line 1 and the Settings lines: `#EFE9E0` on `#1A1714`, 14.8 to 1; line 2 and the home icon: `#A99F92`, 6.9 to 1. Light theme: 16.0 and 5.6 to 1.
* **No new control,** so no new touch target. Nothing rests on colour alone: each line has an icon and words.

### 7. Unchanged on purpose

Sign-in, "Sign out" and "Sign out everywhere" (its paragraph's "a new code from your email" is true for this account's mailbox); the "New items", "Save from other apps", Import, Export and Limits sections; the token list's revoked rows; the add sheet, the share page and the item page.

### 8. Where the words go

One constant per line, shared by the line and its refusal, next to each place's other words: `settings-screen.tsx` and `token-sheet.tsx` for the tokens line and its refusal; `second-step.tsx` for the authenticator's; `src/lib/account/delete-state.ts` for the deletion's, used by Settings' delete block and the delete page; `review-notice.tsx`, beside `PausedNotice` and `AllowanceNotice`, for the home notice.

### 9. Do not approximate

* The words, exactly.
* A line in place of each control. Never a disabled control, and never a link on a line.
* On the notice and the lines: no `danger`, no `pending`, no warning triangle, no box and no close control.
* The notice is in the page as first drawn, first under the search box, and it stays during a search.
* The Play-test invitation never shows on the review account.

### 10. Later

* **Apple's review.** On an iPhone, the empty-library guide's "Set up a capture token" button leads to the tokens line. To be designed with Apple's review.
* **Trying the three features for real.** The Play instructions say why they are off and that every other account has them (README, "Google Play's review sign-in (USE-110)"). The fallback, if Google ever asks, is in the same place.

## A link whose page can't be read (USE-207)

*Designer, 20 December 2026* (the comments "Design: words and states" and "Addendum: import page count" on USE-207), against main at `b45841b`. Built in USE-207. No Stitch: every state reuses a built layout, and the change is words, one icon and colour tokens. The designer checked wrapping at 320px with 200% text, and the dark theme, in a throwaway mock built from this file's tokens; it is not in the repository.

An item whose reading failed is a saved item, so it looks like one. Its row is the same as any saved item's, with a quiet note at the end. There is no red, no error icon, and no line that starts with "Couldn't". The item page says why, in fixed words, and shows "Try again" only when another try could work.

### 1. The values

The item keeps one value that says why its reading failed (decision 184 in `docs/ARCHITECTURE.md`, which lists the codes in each). The item page gets it with the item. Rows carry none.

| Value | Kinds | "Try again" |
|---|---|---|
| `refused` | link | No |
| `gone` | link | No |
| `unsupported` | link, image | No |
| `not_allowed` | link | No |
| `missing` | link, image, note | No |
| `unreachable` | link | Yes, after the automatic tries |
| none | all | Yes |

* **The browser gets only the value.** Never the status number, the reason code, anything the site sent, or anything from the address (threat 30).
* **Older failures** (decision 186). One stored as `http_status` is sorted by when it failed: before its job's last try it becomes `refused`, and on the last try `unreachable`. An old refusal and an old missing page both become `refused`, so the `refused` words must be true of both. An older `timeout` gets none.
* **A value the page doesn't know is read as none.** The page then shows today's words and "Try again", and the database still decides.

### 2. Home and search: the row

The same for every value:

* **Title.** As built: the item's title, or for a link with none, its address without `https://`, in `foreground`.
* **Metadata line.** `meta`, `muted`, with the row's " · " wrap rule. Three parts:
  1. The kind icon, then the site for a link or the kind word ("Image", "Note") otherwise, as on a ready row.
  2. "Saved " and the time: Saved just now / Saved 1 minute ago / Saved 2 hours ago / Saved yesterday / Saved 3 days ago / Saved 12 Nov / Saved 12 Nov 2025. Only the time words are inside the `time` element. If the time can't be written, the part is just "Saved".
  3. A 16px info icon, a 6px gap, then **Page couldn't be read**, **Image couldn't be read** or **Note couldn't be read**, in `muted` at weight 400. When this part wraps, the icon is top-aligned with its first line.
* **Unchanged:** the right side, the search reason line, hover, press and focus.
* No `danger`, no error icon and no button.

| Variant | Metadata line | Verdict |
|---|---|---|
| A | example.com · Saved 2 hours ago · Page couldn't be read | **Taken.** It looks like any saved link, says "Saved" in words, and keeps the site. It follows the "Not analyzed" pattern: the normal line, then a quiet note at the end |
| B | Link saved · Page couldn't be read · 2 hours ago | Not taken. It drops the site, as a pending row does |
| C | example.com · 2 hours ago · Page couldn't be read | Not taken. Home wouldn't say in words that the link is saved |

### 3. The item page

The status block stays where it is, 20px below the header. What shows follows this order:

1. An item that can't be shown (USE-136) shows that state instead, as built.
2. An item marked "don't analyze" never gets "Try again", as built.
3. `refused`, `gone`, `unsupported`, `not_allowed` and `missing` (the final values) get their reason and no "Try again". They get no paused sentence either, even with "Don't analyze new items" on.
4. `unreachable` and none get "Try again", or the paused sentence (USE-54) while that setting is on.

| Part | Spec |
|---|---|
| Status line | A 16px info icon, a 6px gap, then the words in `label` at weight 500. Words and icon are both `foreground`, and the icon is top-aligned with the first line. The words, for every value: **Page couldn't be read**, **Image couldn't be read** or **Note couldn't be read** |
| Paragraph | 8px below, `body-sm`, `muted`. Up to three sentences, below |
| After the paragraph | `unreachable` and none: "Try again" as built (USE-33), with the image allowance line (USE-166) and the paused sentence (USE-54) as built. The final values, and an item marked "don't analyze": nothing |

**The paragraph** is sentence 1 by kind and value, then sentence 2 by kind and tags (unchanged from USE-21 and USE-50), then "Trying again won't help." for the five final values only.

| Kind | Value | Sentence 1 |
|---|---|---|
| Link | `refused` | The link is saved, but the site didn't give Tuckaway the page. |
| Link | `gone` | The link is saved, but the site says the page doesn't exist. |
| Link | `unsupported` | The link is saved, but it leads to something Tuckaway can't read, such as a PDF. |
| Link | `not_allowed` | The link is saved, but for safety Tuckaway doesn't open addresses like this one. |
| Link | `missing` | The link is saved without an address, so there is nothing to read. |
| Link | `unreachable` | The link is saved, but the page couldn't be reached. The site may have been down or busy. |
| Link | none | The link is saved, but the page couldn't be read. *(unchanged)* |
| Image | `unsupported` | The image is saved, but it's too large or in a format Tuckaway can't read. |
| Image | `missing` | The image's file is missing or damaged, so there is nothing to read. |
| Image | none | The image is saved, but it couldn't be read. *(unchanged)* |
| Note | `missing` | The note is saved, but it's empty, so there is nothing to read. |
| Note | none | The note is saved, but it couldn't be read. *(unchanged)* |

| Kind | Sentence 2, no tags to show | Sentence 2, tags to show |
|---|---|---|
| Link | There is no summary, tags or page text. | There is no summary or page text. |
| Image | There is no summary, tags or text from it. | There is no summary or text from it. |
| Note | There is no summary or tags. | There is no summary. |

A value a kind has no sentence 1 for, which the database never writes for it, takes that kind's sentence 1 for none (see [Built in USE-207](#built-in-use-207) for the rest).

* **`refused`** is true of a refusal and of a page that doesn't exist, which older failures can't tell apart. It is also true of an answer that isn't a refusal (such as 400 or 418), too many redirects, a broken redirect and a failed secure connection (TLS). Never write "refused" or "blocked".
* **`unreachable`** is true of no answer, a busy site (429, 503), a name that doesn't resolve and a failed connection. It always comes after the automatic tries, but the words don't count them.
* **`missing` for an image** is the one sentence 1 that doesn't say "saved": its file may be gone or may not open, and the words must stay true. Its row still says "Saved {time}", which is when it was saved. A link or note whose saved value won't open shows the "can't be shown" state instead (rule 1 above).
* **none** keeps today's words. It holds a failure on Tuckaway's side, or an older `timeout`, which could have been the page's own time limit. Today's words are true of both, and "Try again" is offered.

**Answers to "Try again".** A press can still be answered that trying again won't help (a race, or a page left open from before), or that the limit is reached. The words are as built; two lines are restyled so that nothing about the item itself is red:

| Answer | What shows |
|---|---|
| `not_retryable` | The line takes the button's place and gets focus, as built, with a 16px info icon and `body-sm` text in `muted`: "This can't be read, and trying again won't help. What you saved is still here." |
| `retry_limit` | The line sits 8px below the button, as built, with a 16px pause-circle in `pending` and `label` text in `foreground`, the Limits style for a wait with a known end: "This has been tried as often as allowed for now. Try again in 24 hours." |
| No answer, signed out | Unchanged, in `danger`. These are failures of the press, not of the item |

### 4. The states asked for

1. **The site refused, or the page doesn't exist** (`refused`, `gone`; `unsupported`, `not_allowed` and `missing` work the same way). The row is as in section 2. The item page gives the reason, ending "Trying again won't help.". There is no button.
2. **Worth trying again** (`unreachable`). The paragraph says the page couldn't be reached and that the site may have been down or busy. "Try again" shows.
3. **Failed before this change.** These items get no words of their own: each takes its value from what was stored and reads like a new failure, so all of them read as saved.
   * An `http_status` failure that stopped before its last try is `refused`, with no button. The owner's two links from 20 December will most likely show "The link is saved, but the site didn't give Tuckaway the page."
   * One that ended on its last try is `unreachable`, with "Try again".
   * An older `timeout` gets none, with "Try again".
4. **Waiting for an automatic try: no change.** While an item is pending, the system can't tell a first read from an automatic retry. The row keeps "Reading this page…" and the page keeps "The summary and tags will show here when it's done. That can take a few minutes."
   * **How long the tries really take.** A new save gets 5 tries. The waits add up to about 40 minutes: about 30 seconds, then 2, 8 and 32 minutes. Each try also waits for the next run of the 15-minute backstop, unless another save starts one. So a site that doesn't answer keeps its link reading for about 40 minutes to 2 hours, and for 1.5 to 2 hours when nothing else is saved (README health check 8). A press of "Try again" or "Analyze this" gets 3 tries.
   * **The designer's call:** keep "That can take a few minutes" here. It is true for nearly every save, and USE-172 owns the reading state. Suggested to USE-172 for links: "That usually takes a few minutes, but can take up to 2 hours if the site doesn't answer."

**The share result screen** doesn't change. Its "Saved" state shows the row as the save's reply gives it, "Reading this page…" or ready with "Not analyzed", and reading starts only after the save, so it never shows a page that couldn't be read.

### 5. Screen readers and focus

| Where | What is heard |
|---|---|
| Row | The link's name is unchanged: "Link: " and the title. Then the metadata in order: the site, "Saved 2 hours ago", "Page couldn't be read". The info icon is hidden from screen readers. Nothing is announced |
| Status block | "Page couldn't be read", then the paragraph, in page order |
| "Check now", "Try again" or "Analyze this" turns the page into a failed item that has "Try again" | Announced politely: "Page couldn't be read" (or "Image …", "Note …"). Focus goes to "Try again", as built |
| The same, with no "Try again" (a final value, or an item marked "don't analyze") | Focus goes to the status line and paragraph. Both sit in one `div` with `tabindex="-1"` and no visible outline, so they are read once. Nothing goes in the status region, so nothing is read twice. For an item marked "don't analyze", this replaces the move to the title (USE-33), so the reason is heard |
| `not_retryable` | Focus goes to its line, as built |
| `retry_limit` | Read through the alert region, as built |

* The tab order is unchanged. "Try again" is in it only when it shows. Nothing is announced when the page opens.
* An announcement never holds anything saved, a value's name or anything from the site.

### 6. The import page's count

The Reading block counts images that were saved but couldn't be read. That count follows the row rule. "Couldn't import" stays exactly as built, because those files were never saved.

| Part | Before | Now |
|---|---|---|
| Label | Couldn't read | **Not read** |
| Number | `danger` above zero | `foreground`, as "Read" is |
| Icon | 16px error icon above zero | 16px info icon in `muted`, after the number, above zero. No icon at zero |

The order is unchanged: Read, Waiting, Not read. The label doesn't change with the number. While any image waits, the line under the counts is unchanged. Once none wait:

| Not read | Line |
|---|---|
| 0 | As built: "All 388 are read.", or "The 1 image is read." |
| 1 | Reading is done. The 1 image not read is saved in your list; open it to see why. |
| 2 or more | Reading is done. The 3 not read are saved in your list; open one to see why. |

* Numbers are written as on screen (1,000). Each image's row says it couldn't be read, and its page gives the reason, where it is known, and "Try again" where one could work.
* The line is announced once, in the polite status region, with the same text as on screen, as "All 388 are read." is. The count itself is never announced; moving to it reads "Not read, 3". Nothing goes in the alert region.

### 7. Phone, 320px, 200% text, desktop and dark

* **412px.** The row's metadata takes two lines: the site and "Saved …", then "Page couldn't be read". On the item page the status block and "Open link" fit in the first screen. On the import page the line under the counts takes two lines.
* **320px and 360px, default text.** With a long site name the metadata takes three lines, one part per line, each part whole.
* **320px, 200% text.** Nothing scrolls sideways. The site is truncated, as today. "Saved 2 hours ago" and "Page couldn't be read" each wrap inside their own part, with the info icon 16px and top-aligned with the first line; the thumbnail stays 56px and the row grows. On the item page the heading wraps to as many lines as it needs, the status line wraps with its icon on the first line, and "Try again" grows with its label. On the import page the line under the counts wraps to four lines.
* **Desktop.** From 768px wide, the 640px column, as today.
* **Dark.** Tokens only.

### 8. Accessibility

* **Contrast**, light then dark: the row's metadata, `muted`, 5.6 and 6.9 (5.1 and 5.5 on the `sunken` hover fill); the status line, `foreground`, 16.0 and 14.8; the paragraph, `muted`, 5.6 and 6.9; the limit line's `pending` icon, 6.7 and 9.3.
* **Targets.** No new controls. "Try again" stays 48px tall. The row stays at least 64px tall, and all of it is the link, apart from its Delete (USE-214).
* **Not by colour alone.** The state is said in words with the info icon, and no longer uses colour at all.
* **Focus.** As in section 5. Every control keeps the visible 2px `accent` ring.

### 9. Do not approximate

* No `danger` and no error icon on the row, or in the status block of an item whose reading failed. The only red that can appear on its page is a failed press (no answer, signed out).
* The row keeps the site and says "Saved {time}".
* The status words start with the thing ("Page", "Image", "Note"), never with "Couldn't", because that is how the app's error messages start.
* The `refused` words stay "didn't give Tuckaway the page". Never "refused" or "blocked", which an old missing page would make untrue.
* "Try again" shows only for `unreachable` and none. It is never shown disabled. The paused sentence never takes its place for a final value.
* none keeps today's paragraph word for word.
* The import page's line is exactly as in section 6, with its pointer: "open it to see why" for one image, "open one to see why" for more.
* Every word is fixed: no status number, no words from the site, nothing from the address. A title the sharing app sent (USE-209) is the item's title only.

### Built in USE-207

Built to the sections above, with the words word for word. Where the build settles something:

* **The page reads the value leniently.** A value it doesn't know, or none at all from a server before USE-207, is read as none, and the reply is never turned away for it: the deploy is push first, so a later value must not stop the page.
* **The status line and paragraph are one focus target** even when "Try again" shows; it takes focus only when the button is not there.
* **A value a kind has no sentence 1 for** (a link's value on an image or a note, which the database never writes) keeps that kind's sentence 1 for none, but, like every final value, ends "Trying again won't help." and has no "Try again": `retry_item` refuses the value whatever the kind, so a button would only ever be refused.
* **"Saved" and the time on the row** lower only "Just now" and "Yesterday" to "just now" and "yesterday"; a date stays as written ("Saved 12 Nov").

### Decisions (USE-207)

* **The designer's, which the owner may change:** variant A for the row, with "Saved {time}"; the words; the info icon; the retry-limit line in the Limits style; one focus rule for a failed item without "Try again"; keeping "That can take a few minutes"; "Not read" on the import page.
* **Agreed with the architect, and fixed as final by the team lead:** the seven values (six and none); rows without a value; older `http_status` items sorted by when they failed; no waiting state.
* **For USE-209** (the title a sharing app sends): no word here changes with a title, and none refers to one, so every state reads right with the shared title and without it. With one, the row's title and the page's heading are that title, shown as plain text like every title; it never goes into the status words, the paragraph or an announcement, and the link block still shows the address. Recommended to that issue: the shared title brings no "You edited the title." line (USE-50); a line saying where the title came from belongs in the header with the other quiet lines, not in the status block; while an item is read, its shared title is muted like any title of an item being read.
* **For USE-172:** the reading times and the suggested sentence in section 4.

## Tuckaway is busy (USE-162)

*Designer, 22 December 2026* (the comment "Design: busy (USE-162)" on USE-162), against main at `4f4371c`, fitted to the architect's plan (comment 04b915ca on USE-162, "Pull request 1: busy", as edited later on 22 December) and to the issue as the product owner split and edited it the same day. Built in pull request 1, with W1 and the words B1 to B14 word for word. The designer checked wrapping at 320px with 200% text, in light and dark, in a throwaway mock built from this file's tokens. The mock is not in the repository. On 26 December 2026 the designer checked the built busy page the same way, against pull request 1 at `119db1f5`, and it matches section 1.

Sometimes a session can't be refreshed. Either the sign-in service turns the refresh away because the project's refresh allowance is used up (threat 253), or the service is down or can't be reached (threat 124). When that happens, Tuckaway keeps the session and says it is busy, in the place where something didn't happen. It carries on once the service answers again. After a used-up allowance, that is usually within a minute. A save made meanwhile waits, or stays on screen. It is never lost to a sign-out.

USE-162 covers the busy page, search, "Show more", the add sheet, the share page, the import, the export while it builds, and "Sign out". Settings, the item page's actions, the Play test invitation, account deletion, the export's count before it starts, starting an import, the import's setting for new items, and pictures keep their own words for now. Their busy words are proposed in [Later (USE-226)](#later-use-226).

### Decisions (USE-162)

* **It never looks like being signed out.** None of these appears:
  * the sign-in page or its email field;
  * "Sign in again" or "You've been signed out";
  * the padlock or the session-ended line;
  * `danger` or the error icon.

  Busy never sends a sign-in code or asks for one.
* **One phrase everywhere: "Tuckaway is busy".** Headings say "Tuckaway is busy". Sentences say "Tuckaway is busy right now.", after the place's own lead where there is one, then what is kept and what to do. Nothing starts with "Sign-in", so nobody reads it as being signed out. It names no cause, so the same words fit a used-up allowance and an outage. This is the same voice as the code steps' busy notices (USE-122, agreed with its designer).
* **The words make no promise about the session** (the plan, 1g). They never say "You're still signed in". The same page shows when the service gave no answer about the session, so that can't be promised. The page shows it instead: there is no sign-in form, and there is a "Sign out" button. The owner chose W1 on 22 December 2026, so the issue's first wording, choice W2 in [the words](#words-for-the-owners-approval-use-162), is not used.
* **A page opened while busy shows the busy page at its own address,** not the sign-in page. The proxy draws it, and its "Try again" loads the same address. This is variant A below.
* **The busy page never checks by itself.** Each check would be one more refresh request, using up the allowance it waits for (the plan, 1e).
* **A press on a page that is already open** leaves the page as it is. One busy line goes in that place's own error slot, in the Notice style (the clock and `pending`, never `danger`). The control stays usable.
* **A save is never lost to busy.**
  * The add sheet keeps everything while the screen is open, and "Save" sends the same item again.
  * The share page, once it has loaded, waits and saves by itself.
  * If the share page can't load, the busy page says that what was shared is kept on the device. Its "Try again" loads the share page, which asks before saving.
* **Only these try again by themselves:** the share page once it has loaded, the import and the export. Everywhere else the person presses again.
* **"Sign out" works while busy,** from Settings and from the busy page (the plan, 1h).
* **The end is quiet.** The next try that works carries on as normal, with no "welcome back", banner or announcement.

| Variant | The busy page | Verdict |
|---|---|---|
| A | Heading "Tuckaway is busy", then "Wait a minute, then try again.", "Try again" and a quiet "Sign out". Stitch: Tuckaway is busy; Tuckaway is busy, dark | **Taken.** The heading says what happened, as the app's other headings do. The same phrase is in every busy line, so it is learned once |
| B | Heading "You're still signed in", then "Tuckaway is busy right now. Wait a minute, then try again." Stitch: You're still signed in | Not taken. It reassures before it gives the cause, which raises a worry the person didn't have yet. It also makes the promise the plan rules out |
| C | The sign-in page, with a notice above the email field (USE-123's plan of 16 December 2026). Not rendered | Not taken. It looks exactly like being signed out, and it offers to send a code. Each code sent uses one of the emails that everyone shares each hour |

### 1. The busy page

It shows whenever a page is loaded while busy (the plan, 1d), and the browser keeps the address:
* a new visit, a reload, or a link from another app;
* a link pressed inside the app: the app's router doesn't keep a busy answer, so it loads the address as a new page;
* the share page's first load;
* every sign-in page and both Google steps. A press on the sign-in app-code step that meets busy reloads the page, so it shows the busy page too;
* a form posted before the page's scripts have run.

Stitch: Tuckaway is busy; Tuckaway is busy, dark.

The proxy draws the page, as the service worker draws its offline page (`public/sw.js`; see [Android share and install (USE-22)](#android-share-and-install-use-22)). It uses the offline page's layout and style block, with other words and one more button:

| Part | Spec |
|---|---|
| Tab title | Busy · Tuckaway |
| Top bar | The wordmark as plain text, not a link, with nothing on the right. At least 3.5rem tall, 16px side padding, Georgia at 1.125rem, weight 500. A 1px `border` hairline below |
| Heading | 48px below the top bar. Georgia at 1.375rem, weight 500, line height 1.3, `foreground`. The page's `h1`: Tuckaway is busy |
| Paragraph | 12px below. The system sans at 0.9375rem, line height 1.5, `muted`: Wait a minute, then try again. |
| "Try again" | 24px below. A link with `href=""`, so it loads the same address again, with its query. The offline page's button: full width, at least 3.25rem tall, `accent` fill, `on-accent` label at 1rem weight 500, a 6px radius |
| "Sign out" | 24px below "Try again". A text button in a form that posts to `/api/sign-out` (the plan, 1h). Full width and at least 2.75rem (44px) tall, with no fill and no border. Its label is centred, `accent`, at 1rem weight 500. It sets `font: inherit`, because a button doesn't take the page's font by itself |
| Focus | Both controls show the 2px `accent` outline, 2px outside |
| Side margins | 24px on a phone. From 768px, the 640px column with no side padding |
| Fonts | System fonts only, as on the offline page: Georgia for the wordmark and the heading, `system-ui` for the rest. The page loads no font file, so it doesn't match the app's fonts |
| Colours | The tokens, light and dark. One `prefers-color-scheme` rule follows the system setting, as the offline page and the app do |

* **"Sign out" is quiet on purpose.** It sits below "Try again" and apart from it, as a text button, so "Try again" reads as the way forward. Signing out while busy works. But signing back in needs a code, and every code uses one of the emails that everyone shares each hour.
* **Nothing else is on the page:**
  * no icon, except at a share address (below);
  * no Settings;
  * no "Go to your items", because home would be busy too;
  * nothing of the account: no items, no address, no setting. Nothing from the request goes into the page (the plan, 1e).
* **It never checks by itself.** There is no countdown, no "Checking…" and nothing announced. "Try again" pressed too early shows the same page again. That is the only sign, as on the offline page.
* **It clears nothing:** not the session's cookies, not the share inbox, not an import's record. The answer is `503`, with `Retry-After: 60`, `Cache-Control: private, no-store` and `X-Tuckaway-Busy: 1` (the plan, 1d).

**At a share address** (`/share` with exactly one `id` of the share inbox's shape and no `missed`: the plan's addendum, 2). That is the address the service worker opens for each share it receives. Any other address gets the plain page above, a bare `/share` and the share target's `/share?missed=1` included. Stitch: Share - Tuckaway is busy.

| Part | Spec |
|---|---|
| Status | 48px below the top bar, above the heading: a 20px clock icon, an 8px gap, then "Not saved yet" at 0.875rem, weight 500, line height 1.4. Icon and words are both `pending`. The icon is hidden from screen readers. The heading then sits 8px below the status, as on the offline page |
| Paragraph | In place of the plain one: What was shared is kept on this device for up to 10 minutes. Wait a minute, then try again. |
| "Try again" and "Sign out" | As above |

* **The address alone decides** (the plan, 1e, and its addendum, 2). The page never reads, prunes or deletes the share, so it doesn't know whether one is held. "Up to" keeps the line true when there is none.
* **There is no "What was shared" block.**
* **"Try again" loads the share page, which asks before saving** ("Save this to Tuckaway?"), as it does after any reload (decision 187). So a share that arrives while Tuckaway is busy is saved with one more press, "Save". Nobody has to share or type it again.
* **"Up to 10 minutes" is the share inbox's limit** (`MAX_AGE_MS` in `src/lib/share/inbox.ts`). If that changes, this sentence changes with it.
  * Once it has passed, the share page shows its existing state "The share has expired or was handled already".
  * Keeping a share longer while busy is out of scope (threats 98 to 100).
* **USE-208 doesn't change this line** (the plan, 1e). With USE-208, when the server answers busy, a share the service worker keeps, or hasn't yet decided on, shows the worker's own page instead, in USE-208's words. A share the worker doesn't keep is held on this device and gets this page, with "Not saved yet" and this line unchanged. So at a share address only a share held on this device sees the busy page, and the line stays true as written. The busy page never carries a script, at any address.
* **The page never says the person shared anything** (threat 271). "What was shared" is the share page's own phrase. Nothing shared is in the page or its title.

### 2. A press on a page that is already open

When a press gets a busy answer, the page stays as it is. One line shows in the place that answered, in the slot where that place's errors go:

| Part | Spec |
|---|---|
| Look | The Notice style (Text field, under [Components](#components); USE-31): a 16px clock icon, top-aligned with the first line, an 8px gap, then the words in `label` size, weight 400. Icon and words are both `pending`. Never `danger` or the error icon, even in slots whose errors are red, and even where a one-minute `slow_down` keeps the red ([Limits](#limits-use-100-use-101-use-102-use-116-use-189), section 0) |
| Words | The place's own lead, then its busy sentences (below) |
| The control | Stays where it is, enabled, with the label it has after any failure ("Show more" reads "Try again"). A press sends the same request again |
| What stays | Everything on screen: rows, results, what was typed, the switch and a chosen image |
| Announced | Once, from that place's alert region, as its errors are |
| Focus | Stays on the control that was pressed |
| Cleared | By that place's next answer, as errors are |

| Place | Line |
|---|---|
| Home, "Show more" | Couldn't load more. Tuckaway is busy right now. Wait a minute, then try again. Stitch: Home - Show more, Tuckaway is busy |
| Add sheet, "Save" | Section 3 |

* **The leads are the built ones,** word for word: "Couldn't load more." (`src/app/(app)/item-list.tsx`) and "Couldn't save." (the add sheet's errors, [Built in USE-18](#built-in-use-18)).
* **Home's "Couldn't load your items" block** gets no busy version. Its "Try again" refreshes the page, and while busy that loads the busy page (the plan, 1e).
* **Checks that nobody pressed show nothing new while busy.** These are the tab's session check, thumbnails, home shown again (USE-154) and the import page's 30-second reading check. They keep what is on screen and try again on their own schedule. A thumbnail shows its placeholder.
* **Until USE-226,** Settings, the item page's actions, account deletion, the tokens, the Play test invitation, starting an import, reading the import's setting for new items, and the export's count before it starts keep the screen and the control, and show their existing try-again line (the plan, 1f).

### 3. The add sheet

Stitch: Home - Add sheet, Tuckaway is busy.

The line, after the lead "Couldn't save.":

> Tuckaway is busy right now. What you added stays here while this screen is open. Wait a minute, then choose “Save” again.

From 768px it says "while this tab is open".

* **The line goes where the sheet's errors go,** above "Save", in the Notice style. The sheet stays open with the field, the image, the switch and the helper as they were. The field is not marked wrong.
* **"Save" stays enabled.** A press sends the same item, with the same id, so it can never make two items. While the request is in flight, the button reads "Saving…", as always. It never sends by itself (the plan, 1f).
* **"While this screen is open" is there because the draft lives only in this page's memory.** The plan says the words must say so.
  * Closing the sheet keeps it, as always ("Closing does not discard").
  * A reload, or a link pressed while busy, loads a new page and loses it.
  * "Screen" shows below 768px and "tab" from 768px, the rule the export's notes use ([Export (USE-46)](#export-use-46)).
* **"Which error shows"** ([Built in USE-18](#built-in-use-18)) gains one rule, checked first: a reply that says busy shows the busy line. That comes before the rule for a 5xx answer ("Something went wrong on our side") and before the signed-out reply.
* **"Saved." is announced only after the server confirms,** as always.

### 4. Search

Stitch: Search - Tuckaway is busy.

* **The layout is the error block's**, with other words:
  * the heading "Tuckaway is busy", in `foreground`;
  * 12px below, "Wait a minute, then try again." in `body-sm`, `muted`;
  * 20px below, the outlined "Try again";
  * 4px below that, "Clear search".
* **The query stays in the box.** Previous results are removed, as for the error block.
* **Announced** through the status region: "Tuckaway is busy".
* **"Try again" sends the same query** and puts focus in the box, as for the error block. Typing a different query also searches again. Unlike `slow_down`, nothing is held back for a minute.

### 5. Saves that wait by themselves

**The share page, once it has loaded.** This covers "Save" in "Check before saving", and a share it saves at once. Stitch: Share - Saving, Tuckaway is busy.

* **It stays in "Saving".** The status line keeps the spinner and "Saving…", and the heading stays "Saving to Tuckaway". "What was shared" stays below, with no buttons, as in Saving.
* **The paragraph becomes:** Tuckaway is busy right now. Keep this screen open: it tries again by itself every minute.
  * For an image, this replaces "Made smaller and location removed before upload."
  * It says "screen" at every width: the share page opens from a phone's share sheet, or in the installed app's own window.
* **It waits `Retry-After`,** then sends the same save again with the same id, for as long as the screen is open. It never deletes the share for busy.
* **Announced once,** when the first wait starts, through the status region: "Tuckaway is busy. Waiting a minute, then saving." Later waits announce nothing.
* **When a try works,** the page shows Saved and announces "Saved.", as always. Any other answer shows its own state, as today.
* **With USE-208,** a share that was saved at once and meets busy goes to the service worker's waiting state instead, with USE-208's words. A share the person pressed "Save" on keeps this wait (the plan, 1f).

**The import** behaves as for a one-minute `slow_down` ([Limits](#limits-use-100-use-101-use-102-use-116-use-189), section 7), with other words in the note under the counts (clock icon, `muted`):

| Note | Status, announced once |
|---|---|
| Tuckaway is busy right now. The import tries again by itself every minute. | Import waiting: Tuckaway is busy. |

It waits `Retry-After`, sends the same file again and spends none of its tries. The note goes when the import moves again.

**The export, while it builds,** also behaves as for a one-minute `slow_down` ([Limits](#limits-use-100-use-101-use-102-use-116-use-189), section 7), with other words in the same note under the counts (clock icon, `muted`):

| Note | Status, announced once |
|---|---|
| Tuckaway is busy right now. The export tries again by itself every minute. | Export waiting: Tuckaway is busy. |

It waits `Retry-After` and sends the same request again (the plan, 1f). The note goes when the export moves again.

* **Neither the import nor the export shows its minute's note for busy,** such as "Too many requests at once. The export carries on by itself in a minute." It would give the wrong cause, and an outage can last longer than a minute. A real `slow_down` keeps those words.
* **Counting, before the export starts,** keeps its own words until USE-226 ([Later](#later-use-226)).

### 6. Sign out while busy

The plan makes "Sign out" a plain form post to a new route, `/api/sign-out` (1h), used by Settings and by the busy page. It never asks for a refresh, so it works while busy.

* **Settings' "Sign out" looks and reads as today,** in the account row. Nothing changes on screen.
* **Both land on the sign-in page,** as today. That page shows no new line: no "session ended", and nothing about being busy. Its email field is the next step, as after any sign-out. No new words are needed.
* **While busy, it signs out this browser only** (the plan, 1h). The person can't see the difference, so nothing says it.
* **It never falls through to the error page "Couldn't load this page".** Someone leaving a shared device has to know that they signed out, and landing on sign-in tells them.

### 7. How it ends

* **The allowance refills** at 30 a minute (threat 253), so a busy spell from a used-up allowance usually ends within a minute. An outage lasts as long as the outage. The next request that works carries on as if nothing had happened.
* **Nothing marks the end:** no message, banner, toast or announcement.
  * The busy page shows the page asked for when "Try again" is pressed after the spell.
  * A busy line goes with that place's next answer.
* **Saves go through:**
  * The add sheet saves on the next press.
  * The share page saves by itself and shows Saved. After the busy page, the share page asks, and one press saves.
  * The import moves on, and its note goes. So does the export.
* **If the session really ended meanwhile,** for example through "Sign out everywhere" on another device, the first answer after the spell is the usual signed-out one, as today. That is why the words promise nothing about the session.
* **The tab's session check reads busy as "unknown" and does nothing,** as it does today with a 503 (`src/lib/auth/session-watch.ts`). It never sends anyone to sign-in because of busy.

### 8. Phone, 320px, 200% text, desktop and dark

* **Phone.** As above. Buttons sit in the page flow.
* **320px, 200% text,** checked in the mock. Nothing scrolls sideways.
  * The busy page's heading takes two lines and its paragraph two. "Try again" is 104px tall and "Sign out" 88px.
  * At a share address, the status takes one line and the paragraph five.
  * "Show more"'s busy line takes five lines and the add sheet's eight, beside a 16px clock that stays top-aligned with the first line. The control below grows with its label.
  * The search block's heading takes two lines and its paragraph two.
  * The share page's waiting paragraph takes five lines, and "What was shared" wraps anywhere.
  * The import's note and the export's note take five lines each.
  * With choice W2, the busy page's paragraph takes three lines.
* **Desktop.** From 768px, the busy page sits in the 640px column, as the offline page does, and both its buttons are the column's full width. Busy lines sit where their places' errors sit on desktop. The add sheet says "tab".
* **Dark.** Tokens only. Stitch: Tuckaway is busy, dark. The busy line is `pending` `#E0B565` on `#1A1714`, 9.3 to 1.

### 9. Accessibility

* **Contrast,** light then dark:

  | Text | Token | Light | Dark |
  |---|---|---|---|
  | Busy lines and the status "Not saved yet" | `pending` | 6.7 | 9.3 |
  | Paragraphs, and the import's and the export's notes | `muted` | 5.6 | 6.9 |
  | Headings | `foreground` | 16.0 | 14.8 |
  | The busy page's "Try again" | `on-accent` on `accent` | 7.5 | 8.5 |
  | "Sign out", outlined and text buttons | `accent` | 7.0 | 9.4 |
* **Targets.** The busy page's "Try again" is at least 3.25rem (52px) tall and "Sign out" at least 2.75rem (44px), both full width, with 24px between them. Everything else keeps its size.
* **Not by colour alone.** Busy is shown by the clock icon and the words "Tuckaway is busy". On the busy page, the heading says it. At a share address, "Not saved yet" says it in words.
* **Focus.** Every control keeps the visible 2px `accent` ring.
  * After a busy answer, focus stays on the control that was pressed.
  * Search keeps focus in the box.
  * The share page keeps it on the `h1`.
  * The busy page is a new page, so a screen reader starts at the top: the tab title, the wordmark, then the `h1`. Tab order is "Try again", then "Sign out".
* **Nothing changes by itself** on the busy page. Nothing is typed on it, so nothing is lost when it reloads.
* **Announced once.** Busy lines are announced from their alert regions. Search, the share page's wait, the import's wait and the export's wait are announced through their status regions. Nothing is announced again on each retry.

### 10. Do not approximate

* **The busy page is not the sign-in page.** It has no field, and its address is the one that was asked for.
* **"Sign out" is the quiet text button below "Try again".** Never filled or outlined, and never above "Try again".
* **No sign-out look anywhere while busy:**
  * no "Sign in again" and no "You've been signed out";
  * no padlock and no session-ended line;
  * no request for a code, and no code sent.
* **"Tuckaway is busy" is in every busy state,** and the words are exactly the table's. There is no "You're still signed in" unless the owner chooses W2.
* **The busy line is `pending` with the clock, never `danger`,** even in slots whose errors are red.
* **Busy never borrows the minute's words.** The import and the export show B11 to B14, never "Too many requests at once…".
* **The control stays enabled and keeps its label.** Nothing on screen is cleared.
* **At a share address, the status and its paragraph always show.** The address decides, not the inbox.
* **When "Try again" loads the share page, the share page asks before saving.** Busy never weakens decision 187.
* **"Saved" only after the server confirms.**
* **The busy page never checks by itself.** No countdown, no "Checking…", and no message when the spell ends.
* **No font file and no image file on the busy page.** System fonts, and the clock as inline SVG.

### Later (USE-226)

The busy words for Settings, the item page, the Play test invitation, account deletion, the export's count, starting an import, the import's setting for new items, and pictures are in [Tuckaway is busy in the other places (USE-226)](#tuckaway-is-busy-in-the-other-places-use-226).

### Words for the owner's approval (USE-162)

Every new word in USE-162. The leads "Couldn't load more." and "Couldn't save.", and the buttons "Try again" and "Sign out", are existing words. The owner approved every word in the table, word for word, on 26 December 2026 (comment 54ed6d35 on USE-162). They are built in `src/lib/auth/busy-words.ts`.

| # | Where | Words |
|---|---|---|
| B1 | Busy page, tab title | Busy · Tuckaway |
| B2 | Busy page and search, heading. Search also announces it | Tuckaway is busy |
| B3 | Busy page and search, paragraph | Wait a minute, then try again. |
| B4 | Busy page at a share address, status | Not saved yet |
| B5 | Busy page at a share address, paragraph, in place of B3 | What was shared is kept on this device for up to 10 minutes. Wait a minute, then try again. |
| B6 | Home, after "Couldn't load more." | Tuckaway is busy right now. Wait a minute, then try again. |
| B7 | Add sheet, after "Couldn't save.", below 768px | Tuckaway is busy right now. What you added stays here while this screen is open. Wait a minute, then choose “Save” again. |
| B8 | Add sheet, after "Couldn't save.", from 768px | Tuckaway is busy right now. What you added stays here while this tab is open. Wait a minute, then choose “Save” again. |
| B9 | Share page, waiting, paragraph | Tuckaway is busy right now. Keep this screen open: it tries again by itself every minute. |
| B10 | Share page, waiting, announced once | Tuckaway is busy. Waiting a minute, then saving. |
| B11 | Import, note | Tuckaway is busy right now. The import tries again by itself every minute. |
| B12 | Import, announced once | Import waiting: Tuckaway is busy. |
| B13 | Export, while it builds, note | Tuckaway is busy right now. The export tries again by itself every minute. |
| B14 | Export, announced once | Export waiting: Tuckaway is busy. |

**One choice for the owner: whether the busy page says "You're still signed in".**

| Choice | Words | Verdict |
|---|---|---|
| W1 | B1 to B14 as above. Nothing says whether the person is signed in. The busy page shows it instead: no sign-in form, and a "Sign out" button | **Recommended,** with the architect |
| W2 | As W1, except on the busy page. B3 there becomes "You're still signed in. Wait a minute, then try again." B5 becomes "You're still signed in. What was shared is kept on this device for up to 10 minutes. Wait a minute, then try again." Search and the lines on open pages stay as in W1: the page around them shows the person is signed in | The issue's first wording. The architect advises against it. The same page shows when the service gave no answer about the session, or when it already ended on another device, so it can't always be promised |

The owner took W1 on 22 December 2026 (comment 898fbca7 on USE-162). The issue's Done when 2 fits either choice, and USE-226 follows W1.

### For the architect and the developer (USE-162)

1. **Build to the plan** (04b915ca, 1d to 1h). This section adds the words and the looks.
2. **The busy page's style block** is the offline page's, plus three rules: the status in `pending` with its clock, the "Sign out" text button, and its focus ring. One `prefers-color-scheme` rule gives dark.
3. **Draw the clock as inline SVG** with presentation attributes only (`stroke="currentColor"` and the like) and no `style` attribute, so the page's policy allows it. Hide it from screen readers.
4. **The add sheet's words** follow the export notes' width rule: "screen" below 768px, "tab" from 768px.
5. **The busy reply's `message`** is for developers, in the style of `slow_down`'s. The app never shows it.
6. **The words live in one module,** word for word from the table (the plan's file list). The busy page reads the same module.
7. **The busy page has no script at any address,** the share address included (1e). With USE-208, its service worker shows its own page for a share it keeps, and tells busy from any other server error by `X-Tuckaway-Busy: 1`. The share line stays as written (section 1).
8. **A real `slow_down` keeps its own words** in the import and the export. Only a `session_busy` answer shows B11 to B14 (1f).

### Agreed with the architect (USE-162)

The architect's plan (04b915ca) took the states the designer sent on 21 and 22 December (its 1g), and its later edits took the designer's answers. The designer confirmed the edited plan to the architect on 22 December, and the architect checked this design against the plan's last edit the same day. Checked against it:

* **Agreed:**
  * The busy page is the proxy's own page, at the same address, with status `503`, for every page load. That covers the sign-in pages, both Google steps, and links pressed inside the app (1d, 1e).
  * It never checks by itself. "Try again" is a plain reload of the same address (1e).
  * At a share address it always shows "Not saved yet" and the share line (1e). USE-208 doesn't change the line: its service worker shows its own page for a share it keeps, so only a share held on this device sees the busy page.
  * "Sign out" is on the busy page and works while busy (1h). The sign-in page shows no line after it, so no new words are needed.
  * Endpoints answer `session_busy`, and the add sheet, the share page, the import and the export tell it apart from signed out and from a plain 503 (1d, 1f).
  * Busy is answered in the proxy before anything runs, so no code is checked or used, nothing is written, and nothing is cleared (1c, 1d).
  * The behaviour of each place (1f, 1g):
    * the add sheet keeps the draft and retries with the same id when pressed;
    * the share page stays Saving and retries every minute, and never deletes the share;
    * the import and the export wait, and the import spends no tries;
    * search shows a block, and "Show more" a line.
  * The rules for the words (1g): no "signed out", no request to sign in, not `danger`, no promise that the session is fine, no cause named and no account shown.
  * The session checks and the real signed-out and session-ended states are unchanged.
* **Changed here to follow the plan since the first design:**
  * "You're still signed in" is gone from every line. It is offered to the owner as W2.
  * The busy page uses system fonts, because the proxy draws it with no font file.
  * The "Sign out" failure line is gone, because "Sign out" works while busy.
  * Settings, the item page, account deletion, starting an import, the export's count before it starts, and pictures moved to [Later (USE-226)](#later-use-226), as the issue was split.
  * The export's busy words while it builds are back in this issue (B13 and B14), as the plan's 1g.6 and the issue's Done when 3 say.
  * The busy page carries no script at any address, and the share line no longer has to change with USE-208. The plan's later edit on 22 December replaced the script first agreed with the service worker's own page (des110's option A).
* **Decided since:** the owner took W1 on 22 December 2026 and approved the words word for word on 26 December 2026. Nothing is still open.

### Decisions to confirm (USE-162)

* **The designer's, which the owner may change:**
  * variant A;
  * one phrase, "Tuckaway is busy", with "right now" in sentences;
  * the Notice style for busy lines;
  * "Sign out" as a quiet text button under "Try again";
  * the status "Not saved yet" at a share address;
  * "while this screen is open" in the add sheet.
* **The architect's, which the design follows:** the proxy draws the busy page in system fonts, it never checks by itself, and "Sign out" works while busy.
* **The product owner's, which the design follows:** the export's busy wait and its words are in this issue (Done when 3, edited on 22 December). Its count before it starts waits for USE-226.
* **The owner's:** the words in the table, word for word, and W1 or W2. Both are decided: W1 on 22 December 2026 (898fbca7), and the words on 26 December 2026 (54ed6d35).

## Home fills in a waiting row by itself (USE-336)

**Nothing new to draw.** The row turns into states home already draws: Ready, Ready not analyzed, Failed (USE-207) and "can't be shown" (USE-136), from Item status under Components. The Stitch screens that show them are Home - Saving and being read, R1 (USE-172) and USE-207's. This spec covers lines 2 and 3: what the row does as it changes, what stays still, and what a screen reader hears. How home learns of the change, and how often it asks, is the architect's plan (lines 4 to 6).

It builds on USE-172's design for live refresh. That is section 5, "Changing by itself while open", on USE-172's design branch, which is not on main. That section's home part had "nothing announced". Line 3 now asks for an announcement, so section 3 below replaces that one point. The rest of that section's home part agrees with this spec.

### 1. The row changes in place, and nothing else does

* **Which rows.** Home's waiting rows: those on the first page, on every page "Show more" brought, and those saved in this visit. Search results aren't asked about, because they stay in USE-172. A result that is also one of home's waiting rows shows the finished row too, through the same overlay the item page feeds today (the plan). While a search shows, the list behind it changes, so clearing the search shows the finished rows.
* **"Saved in this visit" too.** When the list couldn't load, the rows saved in this visit show above "Couldn't load your items". They change by themselves in the same way (the plan). Every rule here holds for them: the row changes in place, section 2's focus rule holds, and section 3's line counts them. When a row there grows, the error block below it moves down at once, and it keeps its space below "Try again" (USE-297).
* **What changes.** The row takes its finished state exactly as home draws it on a load, except for its picture:
  * the title: a link's address becomes the page's title, and `muted` becomes `foreground` (a failed row's title stays, in `foreground`);
  * the metadata line: the ready line, the ready line with "Not analyzed", or USE-207's failed line.
* **No fade on the words, no tint, no movement.** The new title and metadata line replace the old ones at once, and the spinner goes with them. The reasons:
  * A6's first rule: motion confirms something the person did, and this the person didn't do.
  * A failed row keeps its title, so a fade would make unchanged words flicker.
  * Moment 6's tint means "new here", and this row isn't new.
  * Line 3 asks for the row exactly as a ready or failed row is today.
* **The picture stays as it was.** An answer never adds or changes a picture (the plan). A waiting image row normally shows its picture already, and keeps it. One first drawn without its picture gets it on the next load, as today. A link row keeps its kind's placeholder in its fixed 56px box, as every link row on home does. A row that turns "can't be shown" shows its kind's placeholder, as that state always does.
* **Height.** A row can grow or shrink by a line, for example when a long address becomes a short title, or at 200% text by more. The new height is drawn at once and moves only what is below the row, at once. A6 animates no layout.
* **Place.** The row keeps its place, which is by save time. **Home never adds, removes or reorders a row by itself.** Rows saved elsewhere, rows deleted elsewhere and imported images read meanwhile join or go when home is next read, as today (USE-154). The import row and its counts don't change by themselves (out of scope).
* **Everything else stays as it was:**
  * the scroll position;
  * focus;
  * the search box and what is typed in it;
  * the rows from "Show more", and "Show more" itself;
  * an open sheet;
  * the notices above the list (section 4).

### 2. Focus and scroll

* **The row stays the same element.** If its link has focus, focus stays on it with its ring, whichever finished state it turns into, including "can't be shown". Focus is never moved to say that something changed.
* **Nothing on screen above the row moves.** A row that is on screen grows downward: what is above it stays, and what is below it moves down. A row that grows above the part on screen moves nothing that is on screen, because Chrome's scroll anchoring keeps it still. There is nothing to turn off.
* **On a phone, USE-297's rule holds for the row's own growth too.** If the row that grew, or the focused control below it, would end under the floating Save button or below the screen, the page moves just enough. The control comes back into the room above the button: a row whole, its ring 12px above the button at the default text size and 28px at 200%. The move is made in the same task as the change, before paint, with no animation. It happens only when some of the focused control was on screen just before the change, and never otherwise. This is the case USE-297 named, "as rows will when their titles fill in on their own". The change has to reach the code that keeps focus clear (see the issue's agent notes).
* From 768px, where the button isn't shown, the page never moves.

### 3. What a screen reader hears

* **Each change is said once, politely.** Home has one visually hidden polite status region (`role="status"`), always in the page and outside the list, so it survives the list being redrawn or replaced by search results.
* **One line per answer, at most.** When an answer finishes one or more rows, home says one line that counts every row it finishes. The plan draws them all from that one answer. An answer that finishes nothing says nothing. A row is counted once, when it changes, and never again, even when it also shows in search results.
* **Fixed words only.** No title, no site, nothing from an item or a reply, as USE-172's announcements: the line could be spoken aloud where others hear it, and the person didn't ask for it. To hear which row changed, the person goes to it: its name and status now read the finished row.
* **While a sheet is open,** the line waits and is said once the sheet has closed, after anything the sheet itself announces, such as "Saved.". A sheet over home makes the rest of the page inert, so a line said then would be lost.
* **A focused row's name** changes with its title. Nothing more is said for it.
* **Nothing is said on a Back,** as today (USE-154). Nothing is said when home stops asking (section 5).

| An answer finishes | Said |
|---|---|
| One row, ready (also "Not analyzed", and "can't be shown") | A page you saved is ready. / An image you saved is ready. / A note you saved is ready. |
| One row, failed | A page you saved couldn't be read. / An image you saved couldn't be read. / A note you saved couldn't be read. |
| More than one, all ready | 3 items you saved are ready. |
| More than one, all failed | 2 items you saved couldn't be read. |
| Some of each | 2 items you saved are ready, and 1 couldn't be read. (and "1 item you saved is ready, and 2 couldn't be read.") |

"Page" matches the row's own "Reading this page…" and USE-207's "Page couldn't be read". The numbers are digits, as everywhere in the app.

### 4. The pause notices

* **While reading is paused,** a home tab left on screen asks at most 5 times an hour (line 4), and once when the pause's time passes (the plan). Waiting rows show the still clock, and the notice explains why, as today.
* **The answer carries the pause while a row waits** (the plan), as a "Show more" reply does. **If an answer says reading is now paused,** the notice shows as it would on a reload:
  * it fades in by moment 14 (USE-312), and shows at once with reduced motion;
  * USE-297's rule holds for what it pushes down;
  * the rows take the still clock;
  * it is announced once per visit, in the words the import page already uses for that pause ("Reading paused until 1:00 tomorrow at the latest.", "Reading imported images paused until 1:00 tomorrow at the latest.", "Reading is paused: this Tuckaway's AI credit has run out.", "Reading is turned off.", and the whole-app forms). These are not new words.
* **When the pause ends,** by its time as today or by an answer, the notice is taken away at once with no announcement, the spinners come back, and home goes back to its usual pace (the plan).
* The image allowance notice (USE-166) is unchanged. It stays until home is read again.

### 5. When home stops asking

What follows is the plan's, as it stood at 18:44 UTC on 25 December 2026, with the product owner's rule for failed asks of 26 December 2026:

* **It stops asking** when no row waits, when home is hidden, when the page is out of date, on an answer that finds the person signed out or is refused for the account (401 or 403), and while the database isn't upgraded yet.
* **It waits, then asks again,** when a minute's or a day's limit is reached, no sooner than the time the answer gives (line 5). It slows down after 10 minutes, and while reading is paused it asks at most 5 times an hour (line 4). After an ask that fails or is turned away by a limit, it waits 16, 32, then 60 seconds, and 14 minutes after each later one in a row. It never waits less than it would after an answer it can use, so once it has slowed down, such an ask also waits 14 minutes. When the connection returns after such an ask, it asks at once, but only while it still asks every 10 seconds, and only once until an answer it can use comes. No ask comes sooner than 10 seconds after the last answer, or before the time a limit's answer gives. So a tab left on screen all day, with nothing new saved, asks at most about 170 times a day, whatever the answers. Once it has slowed down, one failed ask means a finished row can take about 28 minutes to turn (line 1's note).
* **It asks again at once** when the tab comes to the front or home is shown again, even while it waits after a failed ask, at the soonest 10 seconds after the last answer. It also asks at once when the connection returns, as above. A new save starts the pace again from the save's answer, unless an ask is already due sooner. When a pause's known end passes, it asks once, at the soonest 13 minutes after the answer before.

On screen, through all of these:

* **Rows still waiting stay as drawn:** the spinner and "Reading this page…", "Reading this image…" or "Reading this note…", or the still clock in a pause. The words stay true, because the item is still being read. The item page's spinner turns in the same way.
* **Nothing says that asking stopped.** There is no line, no button and no error, as USE-172 section 5 has it when the day's asks run out. A reload, or opening the item and "Check now", still shows its state.
* **Home asks again at the times above,** so a row that finished while home was hidden turns within 12 seconds of home being shown again (line 4).
* **An answer that fails, is refused or finds no connection changes nothing on screen and says nothing.** The person's next press shows what is wrong, as today.
* **An answer that finds the person signed out** has the session checked at once, and the page goes to sign-in as it does today when the session is found ended (the plan). **An answer that finds another account** does what a Back does today: the out-of-date notice.

### 6. Phone, desktop, 320px, 200% text and dark

* No new parts and no new colours. Every finished state uses its existing tokens in both themes: `foreground` and `muted` for the title, `muted` for the line, the info icon. All are at least 4.5 to 1 (`muted` 5.6 light, 6.9 dark).
* At 320px and 200% text the finished row wraps as it does on a load, by the row's " · " rule, and section 2 holds.
* From 768px the row is in the 640px column, and nothing moves.

### 7. Do not approximate

* No fade on a row's words, no tint, and no highlight. An answer never adds or changes a row's picture.
* Home never adds, removes or reorders a row by itself.
* Focus stays on the row's link through every change, and the page moves only by USE-297's rule.
* The announcement's words exactly as approved, one line per answer that finishes rows, never anything from an item.

## Tuckaway is busy in the other places (USE-226)

*Designer, 22 December 2026* (the comment "Design: busy in the other places" on USE-226). Built in USE-226, with the words B16 to B36 word for word. This section follows [Tuckaway is busy (USE-162)](#tuckaway-is-busy-use-162) and arch194's plan (comment 04b915ca on USE-162, 1f and 1g). It replaces that section's proposal in [Later (USE-226)](#later-use-226). The designer checked wrapping at 320px with 200% text, in light and dark, in a throwaway mock built from this file's tokens. The mock is not in the repository.

USE-162 tells people that Tuckaway is busy on the busy page, in search, in "Show more", in the add sheet, on the share page, in a running import and while the export builds. USE-226 does the same in every other place, which until now shows its own failure words:
* Settings: capture tokens, limits, "Don't analyze new items", the authenticator app and "Sign out everywhere";
* the item page's actions and its picture;
* the Play test invitation;
* account deletion, with its code steps;
* the export's count before it starts;
* starting an import, and reading its setting for new items;
* thumbnails on home and in search.

### Decisions (USE-226)

* **Each place keeps its screen, its slot, its control and its lead.** The line is the place's own lead, then B6's busy sentences: "Tuckaway is busy right now. Wait a minute, then try again." The lead is the built one word for word, such as "Couldn't load your tokens." or "Couldn't delete this item. It is still saved." Only what follows the lead changes.
* **A lead that says what is still true stays true** ("It is still saved.", "It is still active.", "Nothing changed.", "Nothing was deleted."). Busy is answered before anything runs (the plan, 1c and 1d), so these hold.
* **Busy is never `danger`.** The line takes the Notice look (the clock and `pending`), even in slots whose errors are red. This is USE-162's rule.
* **Steps where a code is typed keep their notices word for word.** That covers turning the authenticator app on or off in Settings, and deleting the account with the email code. Their notices say "Sign-in is busy right now, so your code wasn't checked…". That is true, because busy is answered before any code is checked, used or spent (the plan, 1f; threat 150). One new notice is needed, for deleting an account with both codes (B33), because the existing one says the email code has been used.
* **The two controls that send to an AI provider start "Not started."** These are "Try again" on an item that couldn't be read, and "Analyze this". Nothing was sent, and every refusal of theirs starts that way ([Analyze this (USE-61)](#analyze-this-use-61)).
* **"Sign out everywhere" stops at "Nothing changed."** Its other failures go on "you're still signed in on every device". That is a promise about the session, which busy can't make (the plan, 1g): the session may have ended elsewhere. "Couldn't sign out everywhere. Nothing changed." still tells someone with a lost phone what matters: nothing was signed out, so they must try again. This is des206's proposal in USE-162.
* **The Play test invitation keeps "It may show again next time."** It has no "Wait a minute, then try again", because there is nothing to press.
* **Thumbnails try once more when the busy spell ends,** and never on a timer. The item page's picture says so in words and has its "Try again".
* **Nothing is cleared, and the end is quiet.** What was typed or chosen stays. The next press that works carries on as if nothing had happened, with no message (USE-162, section 7).

### 1. The line

| Part | Spec |
|---|---|
| Look | USE-162's Notice look (section 2 there): a 16px clock icon, top-aligned with the first line, an 8px gap, then the words in `label` size, weight 400. Icon and words are both `pending`. Never `danger` or the error icon |
| Words | The place's lead, then B6's sentences. Each place's full line is in section 2 |
| Where | The slot where that place's failure goes today |
| Announced | Once, from that slot's alert region, as its failure is today |
| Focus | Where that place's failure puts it today. Each section of this file already says where |
| The control | Stays where it is, enabled, with the label it has after any failure. A press sends the same request again |
| What stays | Everything on screen: what was typed in a sheet, chosen images, a switch's held state, the code in a code field |
| Cleared | When that place's failure is: at the press in most places, and by the next answer for B16 and B22 |

### 2. The places

| # | Place | Slot | Line |
|---|---|---|---|
| B16 | Settings, capture tokens, loading the list | In place of the list, with "Try again" | Couldn't load your tokens. Tuckaway is busy right now. Wait a minute, then try again. |
| B17 | Settings, the token sheet, "Create" | The sheet's error area. The label typed stays | Couldn't create the token. Tuckaway is busy right now. Wait a minute, then try again. |
| B18 | Settings, revoking a token | The confirmation's error area | Couldn't revoke the token. It is still active. Tuckaway is busy right now. Wait a minute, then try again. |
| B19 | Settings, limits | In place of the limits, with "Try again" | Couldn't load your limits. Tuckaway is busy right now. Wait a minute, then try again. |
| B20 | Settings, "Don't analyze new items", loading it | In place of the switch, with "Try again" | Couldn't load this setting. Tuckaway is busy right now. Wait a minute, then try again. |
| B21 | Settings, "Don't analyze new items", changing it | Under the switch, which shows the state it still has | Couldn't change this setting. It is still on. Tuckaway is busy right now. Wait a minute, then try again. (Or "It is still off.") |
| B22 | Settings, the authenticator app, reading whether it is on | In place of the section's status and button, with "Try again" | Couldn't check whether the authenticator app is on. Tuckaway is busy right now. Wait a minute, then try again. |
| B23 | Settings, the authenticator app, getting a setup key | The setup sheet's error area | Couldn't get a setup key. Nothing changed. Tuckaway is busy right now. Wait a minute, then try again. |
| None | Settings, the authenticator app, "Turn on" or "Turn off" with a code | The code field's notice, as today | Unchanged: "Sign-in is busy right now, so your code wasn't checked. Wait a minute, then try the newest code from your app." |
| B24 | Settings, "Sign out everywhere" | The confirmation's error area. Stitch: Settings - Sign out everywhere, Tuckaway is busy | Couldn't sign out everywhere. Nothing changed. Tuckaway is busy right now. Wait a minute, then try again. |
| B25 | Item page, "Check now" | Under the button | Couldn't check. Tuckaway is busy right now. Wait a minute, then try again. |
| B26 | Item page, "Try again" on an item that couldn't be read, and "Analyze this" | Under the button. Stitch: Item - Image, Tuckaway is busy | Not started. Tuckaway is busy right now. Wait a minute, then try again. |
| B27 | Item page, "Show all" | Under the button | Couldn't load the rest. Tuckaway is busy right now. Wait a minute, then try again. |
| B28 | Item page, the picture | Under the picture's placeholder, with "Try again" (section 4). Stitch: Item - Image, Tuckaway is busy | Couldn't show this image. Tuckaway is busy right now. Wait a minute, then try again. |
| B29 | Item page, the edit sheet's "Save" | The sheet's error area. The title and tags typed stay | Couldn't save your changes. Tuckaway is busy right now. Wait a minute, then try again. |
| B30 | Item page, "Delete" in the confirmation | The confirmation's error area | Couldn't delete this item. It is still saved. Tuckaway is busy right now. Wait a minute, then try again. |
| B31 | Home, the Play test invitation, after "No thanks" | In place of the done line, as its failure line is today. It takes focus as that line does | Invitation closed for now, but that couldn't be saved. Tuckaway is busy right now. It may show again next time. |
| B32 | Delete account, "Email me a code" and "Send a new code" | The page's error area | Couldn't send a code. Nothing was deleted. Tuckaway is busy right now. Wait a minute, then try again. |
| None | Delete account, "Delete account" with the email code | The code field's notice, as today | Unchanged: USE-105's busy notice, with the last sentence USE-122 adds ("Sign-in is busy right now, so your code wasn't checked. Your account wasn't deleted. …") |
| B33 | Delete account, "Delete account" with both codes | The app code field's notice (section 3) | Sign-in is busy right now, so your codes weren't checked. Your account wasn't deleted. Wait a few minutes, then enter the same email code and the code your app shows now. If the email code has expired by then, choose “Send a new code”. |
| B34 | Import, "Import" | Under the chosen images. They stay chosen | Couldn't start the import. Tuckaway is busy right now. Wait a minute, then try again. |
| B35 | Import, reading the setting for new items | In place of the choice, with "Try again" | Couldn't load your setting for new items. Tuckaway is busy right now. Wait a minute, then try again. |
| B36 | Export, counting before it starts | In place of the counting line, with "Try again" | Couldn't count what you've saved. Tuckaway is busy right now. Wait a minute, then try again. |

* **"Become a tester"** in the Play test invitation says nothing when its record fails, as today ([Play test invitation (USE-174)](#play-test-invitation-use-174), section 4). Busy changes nothing there.
* **The import's limits,** read again when images are chosen, keep what the page had when the read fails, as today. Nothing is shown.
* **A place that USE-162's pull request lists and this table doesn't** gets the same pattern: its lead, then B6's sentences. Its words come back to the designer and the owner before merge (Done when 5).

### 3. Deleting the account while busy

* **With the email code only:** the code field's notice, word for word as today, with USE-122's last sentence. Focus goes to "Delete account", as today. The code stays in the field.
* **With both codes:** B33, in the app code field's notice (clock icon, `pending`; the field isn't marked wrong). It is des206's proposal in USE-162, with the last sentence USE-122 adds to the email-code notice. Neither code was checked, so:
  * the email code stays in its field, which isn't emptied. Today's two-code notice empties it, because that code has been used;
  * focus goes to the app code field, with its text selected, as after any app code answer. The next thing to type is the code the app shows after the wait.
* **The page knows for certain that it was busy** (arch194's answer, 22 December 2026). While busy, the proxy answers the delete action with `503`, `text/plain` and "session_busy", before any of the app runs. The action call then fails with that message, so nothing was checked or deleted. The page shows the busy words above and doesn't ask the session check.
* **"Couldn't reach Tuckaway, so it isn't known whether your account was deleted…"** isn't shown for a busy answer. It stays, word for word, for one rare case: the action's reply was lost, and the session check that follows meets busy. Then it really isn't known.

### 4. Pictures

* **Thumbnails, on home and in search.** A thumbnail that fails shows its placeholder, as today. No words, because a row isn't the place for them.
  * A failed picture doesn't say why it failed, so every thumbnail that fails is marked (arch194's answer, 22 December 2026). Each one tries once more at the page's first answer that isn't busy to a request sent after it failed. That answer can come from anything on the page: a search, "Show more", home shown again, or the tab's session check.
  * An answer is busy when it carries `X-Tuckaway-Busy: 1`. Any other answer, whatever its status, means the spell is over. A request that gets no answer, as when offline, changes nothing.
  * A thumbnail that fails its second try keeps its placeholder until a later busy spell ends, so nothing loops. A thumbnail that failed for another reason, such as a missing file, gets that one extra try.
  * The second try draws the image again, still loaded lazily, so only rows near the screen load at once.
  * It never tries on a timer or while busy, and no thumbnail asks the session check: each check while busy uses up the allowance the proxy is waiting for.
* **The item page's picture.** Its placeholder stays, with the image icon. B28 shows under it, and "Try again" (named "Try again to show the image") below that, as for its other failures. A press loads the picture once busy is over, without reloading the page. It never tries by itself.
  * With USE-148's retry states ([Retry states (USE-148)](#retry-states-use-148)), a press under B28 keeps that line's space while the page asks, as a press under the picture's other lines does. Busy after a press is answered as the minute's limit is: B28 takes the message's space, "Try again" stays, and focus stays on it.
* **"View full size"** shows only once the picture has loaded, so it never meets busy.

### 5. Phone, 320px, 200% text, desktop and dark

* **320px, 200% text,** measured in the built pages (des207's review of PR #208): nothing scrolls sideways. Each line wraps beside its 16px clock, which stays top-aligned with the first line. The page's side margins and the clock's gap are set in rem, so at 200% they double, and the words get a 224px column. Each place's failure line wraps the same way.
  * B25 to B27 and B34: five lines each;
  * B16, B17, B19, B20, B28 to B30 and B36: six;
  * B18, B21, B31, B32 and B35: seven;
  * B22, B23 and B24: eight;
  * B33: seventeen, about as long as today's two-code notice in the same place.
* **At the default text size,** at 320px: two lines for B25 to B27, three for most, four for B22, and seven for B33.
* **Desktop.** Each line sits where its place's failures sit on desktop. Sheets become their 480px dialogs, as today.
* **Dark.** Tokens only: `pending` `#E0B565` on `#1A1714`, 9.3 to 1.

### 6. Accessibility

* **Contrast:** `pending` on `background`, 6.7 to 1 light and 9.3 dark. On a sheet, which uses `background` too, the same.
* **Not by colour alone:** the clock icon and the words "Tuckaway is busy" (or "Sign-in is busy" in a code field) say what it is.
* **Announced once** from the place's alert region. Nothing is announced when the spell ends or when thumbnails come back.
* **Targets** don't change: every control keeps its size.
* **Focus** goes where the place's failure puts it today, and keeps its 2px `accent` ring.

### 7. Do not approximate

* **The lead word for word,** then B6's sentences word for word. No other wording of "busy".
* **Never `danger` or the error icon** for busy, in any slot.
* **The code steps' notices unchanged,** except B33 for both codes on the delete page.
* **No "You're still signed in"** and nothing else about the session. B24 stops at "Nothing changed."
* **No retry on a timer** anywhere in these places. A failed thumbnail tries once more, at the first answer that isn't busy, never during a spell.
* **Nothing cleared:** sheets stay open with their text, chosen images stay chosen, codes stay in their fields (B33 keeps the email code).
* **Busy only for `session_busy`.** A plain `503` or any other failure keeps today's words (Done when 4).

### 8. For the developer (USE-226)

1. **Build to the plan's follow-up** (04b915ca, 1f): `explainFailure` and the remaining fetch helpers learn `session_busy`, and each place in section 2 shows its line.
2. **One module holds the words,** with USE-162's. The busy sentences are B6's string, reused, not copied.
3. **The Notice look is one component** for these lines, as USE-162 builds for "Show more" and the add sheet.
4. **B33 is the delete page's only new notice.** Its answer is in the app code's place, as a notice, and leaves out `emailCodeUsed`, so the email code isn't emptied.
5. **The thumbnails' second try** (arch194's answer, 22 December 2026). One small client module reads every answer the page already gets: with `X-Tuckaway-Busy: 1` it is busy, any other answer ends the spell, and a request that throws changes nothing. Mark each thumbnail that fails. At the first answer that isn't busy to a request sent after the failure, clear the mark so the row draws its `<img>` again, still `loading="lazy"`. Busy answers are `no-store`, so the browser asks for the same address again; a built test confirms it. No session check per thumbnail.
6. **Server actions tell busy for certain** (arch194's answer). While busy, the proxy answers a server action called by script with `503`, `text/plain` and "session_busy". Next 16.5.3's action client then rejects the call with `Error("session_busy")`.
   * A new helper beside `SESSION_BUSY` in `src/lib/auth/session-busy.ts`, `isSessionBusyError(error)`, is tested first in `runDeleteAccount`'s catch. Busy shows the busy words, without the session check.
   * Any other error asks the session check, as today. If that check meets busy, `UNKNOWN_TEXT` shows unchanged.
   * The same helper fits the other server actions that get busy words, such as the code steps.
   * Tests: a unit test where the call rejects with `Error("session_busy")` (the busy words, and the check is never asked); a unit test where it rejects otherwise and the check answers busy (`UNKNOWN_TEXT`); and a built test where, while busy, the delete action gets `503` `text/plain` "session_busy" and the page shows the busy words. The built test pins Next's behaviour, so an upgrade that changes it fails.

### Stitch (USE-226)

* Settings - Sign out everywhere, Tuckaway is busy (`5d79db9083924632b4fd9ba4e904dedf`): B24 in the confirmation.
* Item - Image, Tuckaway is busy (`c999411b0c744dbd836385e1f15357eb`): B28 under the picture's placeholder with "Try again", and B26 under "Analyze this".

Both draw the background as `#FCF9F4`. Build to the tokens instead: `#FAF7F2`.

### Words for the owner's approval (USE-226)

The leads, "Not started." and the code steps' notices are existing words. B6's sentences are USE-162's. These are the full new lines, numbered after USE-162's B1 to B14. B15 is not used: it was USE-162's withdrawn "Sign out" failure line. The owner approved every line in the table, word for word, on 22 December 2026 (comment 038f3bb2 on USE-226). They are built in `src/lib/auth/busy-words.ts`.

| # | Where | Words |
|---|---|---|
| B16 | Settings, loading capture tokens | Couldn't load your tokens. Tuckaway is busy right now. Wait a minute, then try again. |
| B17 | Settings, creating a token | Couldn't create the token. Tuckaway is busy right now. Wait a minute, then try again. |
| B18 | Settings, revoking a token | Couldn't revoke the token. It is still active. Tuckaway is busy right now. Wait a minute, then try again. |
| B19 | Settings, limits | Couldn't load your limits. Tuckaway is busy right now. Wait a minute, then try again. |
| B20 | Settings, loading "Don't analyze new items" | Couldn't load this setting. Tuckaway is busy right now. Wait a minute, then try again. |
| B21 | Settings, changing "Don't analyze new items" | Couldn't change this setting. It is still on. Tuckaway is busy right now. Wait a minute, then try again. (Or "It is still off.") |
| B22 | Settings, reading whether the authenticator app is on | Couldn't check whether the authenticator app is on. Tuckaway is busy right now. Wait a minute, then try again. |
| B23 | Settings, getting a setup key | Couldn't get a setup key. Nothing changed. Tuckaway is busy right now. Wait a minute, then try again. |
| B24 | Settings, "Sign out everywhere" | Couldn't sign out everywhere. Nothing changed. Tuckaway is busy right now. Wait a minute, then try again. |
| B25 | Item page, "Check now" | Couldn't check. Tuckaway is busy right now. Wait a minute, then try again. |
| B26 | Item page, "Try again" to read it again, and "Analyze this" | Not started. Tuckaway is busy right now. Wait a minute, then try again. |
| B27 | Item page, "Show all" | Couldn't load the rest. Tuckaway is busy right now. Wait a minute, then try again. |
| B28 | Item page, the picture | Couldn't show this image. Tuckaway is busy right now. Wait a minute, then try again. |
| B29 | Item page, the edit sheet's "Save" | Couldn't save your changes. Tuckaway is busy right now. Wait a minute, then try again. |
| B30 | Item page, deleting it | Couldn't delete this item. It is still saved. Tuckaway is busy right now. Wait a minute, then try again. |
| B31 | Home, the Play test invitation after "No thanks" | Invitation closed for now, but that couldn't be saved. Tuckaway is busy right now. It may show again next time. |
| B32 | Delete account, sending a code | Couldn't send a code. Nothing was deleted. Tuckaway is busy right now. Wait a minute, then try again. |
| B33 | Delete account, with both codes | Sign-in is busy right now, so your codes weren't checked. Your account wasn't deleted. Wait a few minutes, then enter the same email code and the code your app shows now. If the email code has expired by then, choose “Send a new code”. |
| B34 | Import, starting it | Couldn't start the import. Tuckaway is busy right now. Wait a minute, then try again. |
| B35 | Import, reading the setting for new items | Couldn't load your setting for new items. Tuckaway is busy right now. Wait a minute, then try again. |
| B36 | Export, counting before it starts | Couldn't count what you've saved. Tuckaway is busy right now. Wait a minute, then try again. |

If the owner chooses USE-162's W2, nothing here changes: W2 changes only the busy page.

### Decisions to confirm (USE-226)

* **The designer's, which the owner may change:**
  * each place's lead, then B6's sentences;
  * B24 stopping at "Nothing changed.";
  * no "Wait a minute, then try again" in B31;
  * "Wait a few minutes" in B33, as in the delete page's other code notices;
  * the thumbnails' one more try, for every thumbnail that fails (arch194's version: it also covers a spell in which only pictures were asked for).
* **The architect's, which the design follows:** "Not started." for the two AI controls, and the code steps' notices word for word (the plan, 1f).
* **The owner's:** B16 to B36, word for word. Decided on 22 December 2026 (038f3bb2).

## Accessibility checks

- Text contrast is at least 4.5 to 1 for every pair in the colour table, in both themes.
- Field and outlined button borders are at least 3 to 1 against the page.
- Every control is at least 44px tall and wide (48px once USE-296's sizes are built: [A7. Accessibility](#a7-accessibility)). The smallest are the 44px text buttons and the close button. Text links inside a sentence, such as "Don't analyze new items" in the guide's AI note, "Settings" in a privacy line and the contact address in "Lost your authenticator app?", are the one exception (WCAG 2.5.8 exempts inline links). Each is underlined, has the visible focus ring, and is the only control on its line.
- At 200% text size: fields, buttons and rows grow taller and thumbnails keep their size. "Try again" drops below the text when the row is narrower than 320px. Buttons never clip their label, and a field never clips the height of its text.
- A list never shows a picture from a file that won't open and never falls back to a larger file. A thumbnail alone never turns a row into "This item can't be shown" (USE-115).
- Screen readers: each row reads kind, title, status, then time; a failed row reads its site, when it was saved, then its status, as a not-analyzed row does (USE-207). After each row comes its Delete (USE-214). The countdown button announces only when it becomes available. Errors are announced when they appear.
- Deleting an account asks for a new code from the person's email, says what goes and when before it asks, offers the export first, and says in every failure that nothing was deleted (USE-105).
- The waiting "Send a new code" label uses `muted`, not a lighter grey.
- A field in error still shows focus: the `danger` border stays and the `accent` outline is added.
- A button that shows a busy label, such as "Loading…" or "Checking…", is a **Busy button** ([Components](#components)). It is marked `aria-disabled`, never `disabled`, from the press until the answer. Focus and a screen reader stay on it through the wait, and a second press sends nothing. After the answer, focus goes where the screen's design says.
- A link that leaves the app says so in its name: where it goes and that it opens a new tab.
- A first screen that says what is sent to an AI provider says it before the ways to save, and is built without storing whether it was seen.
- A box that records agreement is never ticked for the person, and its links are outside its label.
- A step that cannot create accounts says so to everyone, the same way, whatever address is typed.
- Two buttons with the same visible label on one page ("Show all", "Try again") have different accessible names.
- An accessible name that includes saved data is made of text nodes, visible or visually hidden, never of an attribute.
- Words that are not controls, such as tags, are never styled as controls. po111 chose tag chips for USE-321 ([A3. Components](#a3-components), "Tag chip"). When USE-321 lands, this line becomes: "Tags are words, not controls: no accent colour, no border, no hover or pressed state, not in the tab order, and nothing happens on a tap."
- Search announces each settled result once through a polite status region: the number of matches, "No matches", or the failure. It never announces while typing and never reads the query back.
- Content that is being replaced stays readable at full contrast until its replacement arrives; waiting is said in words ("Searching…"), not by dimming.
- A secret shown on screen, such as a capture token, is never placed in a live region or a description, so it is not read out unasked.
- A step that shows something once cannot be dismissed by a tap outside it or by Escape.
- A confirmation for something that cannot be undone says so, starts on the safe button, and cannot be closed while it works. A failure says the thing is still there.
- A control that ends sessions says when it takes effect and what it does not end (capture tokens). A failure says every device is still signed in, and a refusal never looks like success.
- A privacy control never shows a state the server does not hold, and a failed change says which way it still is.
- "Saved" is never shown or announced before the server has confirmed the save.
- Long-running progress is announced at a few milestones through one status region, never on every change. Progress bars that change often are decorative, and the same numbers are on screen as text.
- File names and other text from the device are untrusted like saved content: text nodes only, never in an attribute or an announcement.
- A pause nobody can act on is said once, in words, with when it ends. It is not a live region on home, and spinners stop while nothing is happening.
- A file that holds the owner's data unencrypted says so in plain words before it is made, while it is made, and after.
- The app never says a file was saved when it only handed it to the browser.
- A control that a setting pauses is replaced by a sentence that names the setting and links to it. It is never shown disabled, and the sentence never promises what changing the setting would do.
- A failure that another try can't fix is counted and explained apart from one that it can, and no try is offered for it.
- An item that is saved but couldn't be read looks saved: no `danger`, no error icon, words that say it is saved and why it wasn't read, and a try only when one could work (USE-207).
- When a finished step moves focus to its next action, past the lines that explain the step, its announcement carries what those lines count.
- A message that is not a verdict on what was typed, such as the sign-in service being busy, never marks the field as wrong. Focus goes to the control to press next.
- A wait longer than a few minutes is counted in minutes, not seconds.
- A screen that answers a request for a code says the same thing for every answer, and nothing on screen or in an email suggests that someone else asked.
- A setup key is shown once and is never announced, described or put in an attribute, except the one link that hands it to an authenticator app. A QR code is an image from a `blob:` address with fixed `alt` text, on a white plate in both themes.
- Switching to another app and back never loses what a screen showed or what was typed.
- A code that changes every 30 seconds is never asked for "again": after busy or a failed request, the words ask for the newest one.
- A time limit is said, in minutes, before the step it limits starts, and its end is said plainly with one way to start again. Nothing counts down.
- An estimate of how long something will take says "may" and "about" and counts whole days. It never names a date or a clock time for the end, and the number never falls on a different line from its unit.
- A pause that holds back one kind of work stops only that kind's spinner, and its notice shows only while that kind waits.
- A message about what was typed says exactly what is wrong, with the number of characters or the one character at fault. It never lists allowed characters or ranges, and never shows or reads out a hidden character.
- A control that removes one of several saved things, such as a tag, is named by its action and the thing, as text: "Remove baking". Never an `aria-label` holding saved text.
- A swipe only reveals a control; it never acts. The control it reveals is also reached by keyboard, screen reader and switch, right after the thing it acts on, and is named by its action and the thing, as text: "Delete Train times from the station board" (USE-214).
- Saved text is a form value only in a field the owner opened to edit it. Never a placeholder.
- In a form with more than one part, Enter in a field that is not the last moves to the next field; it never saves the form.
- Something the app found rather than the owner, such as the address a link led to, says when and how it was found and never claims to be checked. A button that leaves the app for it names the host it opens, in words on the button, whenever two such buttons share a page.
- A control that sends to an AI provider something the owner kept from it says so in words above it, before it is pressed. Every refusal starts "Not started.", so the owner knows nothing was sent.
- A third-party check that most people never see takes no space and says nothing until it is needed. When it shows, it sits just before the one button it gates, is named in our words ("Security check"), and never disables that button (USE-103).
- Look A's rules ([A7. Accessibility](#a7-accessibility)), each applying once its build issue is built:
  - A press shows in colour, at least 4.5 to 1 for the text on its fill in both themes. With reduced motion it is colour only: nothing shrinks (USE-309).
  - Pictures, site tiles and the switch keep their size in px at every text size (USE-323, USE-311). Everything with words grows.
  - Movement never moves focus or waits: every sheet's focus moves at the start of its opening and its closing, and the leaving sheet takes no taps and no focus. With "reduce motion" on, every sheet and its scrim fade over 100ms with no slide, and the switch changes at once (USE-311, USE-332).
  - The top bar's action moves to a line of its own, still on the right, when it doesn't fit beside the logo mark and the wordmark (USE-315), as it does beside the wordmark today.
  - Two buttons side by side stack, full width, when either one's widest label doesn't fit its half on one line (USE-321's "Open link" and "Copy link").
  - The logo mark and the gear are decoration: TalkBack skips them, the home link is read as "Tuckaway, home", and the button as "Settings" (USE-315). The share page's circle and check are decoration too, and "Saved." is announced as today (USE-325). A site tile is decoration too, and its letter is at least 4.5 to 1 (USE-323).
  - The item page's first frame (USE-313) is announced once, by its heading or by the tab's title (A5's "TalkBack and focus"); the title is outside the busy part, the title takes no focus, and when the server's answer changes the title's words, nothing is announced. TalkBack's cursor on that title is treated as on today's loading state.
- An invitation to do something outside the app says, before each of its links, what that step takes and who will see what (USE-174). Its steps come in order, each with its own link. Only the last step's link and "No thanks" end it, for good on every device, and after the last link every step stays on screen until home is next loaded.
- A busy sign-in service never looks like being signed out: no sign-in page, no "Sign in again", no padlock, no `danger`, and no request for a new code. Busy is said in words: by the busy page's heading, or by a line with the clock icon in the place where something didn't happen. What was on screen or typed stays, and "Sign out" still works (USE-162).

## Stitch drift

Differences between the renders and this specification. Build to the specification.

- The renders of USE-296's direction A, Quiet Paper, refined, have their own list under [A11. In Stitch](#a11-in-stitch).
- Background renders as `#FCF9F4`; it is `#FAF7F2`.
- Pending status text renders red-brown; it is `pending`.
- Error text renders a brighter red; it is `danger`.
- The email placeholder and the disabled "Send a new code" label render lighter than `muted`.
- The add sheet renders with empty space under the Save button; the sheet fits its content.
- The add sheet's dimmed background shows an invented list with thumbnails on the left. Ignore it.
- "Item - Link, failed" draws the status in a brighter red than `danger`, and its paragraph reads "The link and your note are saved."; the text is in the copy table. Since USE-207 the failed status is not red at all: `foreground`, with an info icon.
- "Item - Image, ready" shows the picture box wider than the picture with `sunken` at the sides; the box takes the picture's shape, so bands show only when the 70% height limit applies.
- On the item screens hairlines render grey-green; they are `border`.
- "Item - Link, failed" shows the "Try again" button, which belongs to the retry issue. In USE-21 the block ends after the paragraph.
- "Search - Results" labels the list "3 results"; the text is "3 matches".
- "Search - No matches" has an image icon and older wording in its second paragraph, and reads "does not correct typing mistakes". There is no icon, and the copy table under Search is the text.
- "Search - Best 50" draws metadata and the reason line lighter than `muted`.
- On the search screens hairlines render grey-green and run edge to edge under the section label, as on the settings screens. Both follow home.
- "Search - Results" shows the box focused with a typing cursor while a keyboard is absent; on a phone the keyboard would cover the lower half.
- On the settings screens, hairlines render grey-green, about `#C0C8C4`; they are `border`.
- On the settings screens, the hairline under a section label runs to the screen edges while row hairlines stop at the margins. Both follow home.
- "Settings - Tokens empty" reads "so you can turn one off"; the text is "so you can revoke one".
- The USE-48 renders were checked by eye. Behind each "Sign out everywhere" sheet the dimmed page is invented: a bookmark icon before the wordmark, a "Settings" heading, rows with hairlines, and "Sign out everywhere" in red text. The page is "Settings - Sign out everywhere, idle", where the button is outlined with an `accent` label and no red. The danger button renders a brighter red than `danger`. The renders say "recognise"; the text is "recognize". "Settings - Sign out everywhere failed" puts "See your capture tokens" at the end of the sentence; it is on a line of its own, as in the confirm render.
- "Settings - Sign out everywhere, working, dark" keeps the danger fill while "Signing out…" shows. The build uses the house busy style (disabled fill, muted label), as the revoke and delete sheets do.
- Behind each settings sheet the dimmed page is invented: a padlock in the top bar, serif token labels, chevrons, a red text "Revoke", the word "Active". Ignore it; the page is "Settings - Tokens list".
- The token in "Settings - Token reveal" is a made-up example.
- "Share - Saved, link" shows the page title on the row; a just-shared link is pending and its title is the address without `https://`, in `muted`. Its metadata line ends with " ·", which the item row never does, and "Reading this page…" renders red-brown; it is `pending`.
- The Share and "Settings - Privacy and install" renders were checked against this file by eye for layout only; the copy tables here are the text.
- "Import - Start" says "on this phone"; the text is "on this device".
- "Import - Running" draws "Cancel import" as a text button beside "Pause" and one list "Couldn't import · 12". On a phone both buttons are stacked and outlined, and failures are in two lists, "Couldn't upload" and "Can't be imported". Its reason line "Too large to import" is "Too large, or this device couldn't open it".
- "Import - Paused, connection lost" and "Import - Finished with failures" were checked by layout; the copy tables are the text.
- "Import - Finished with failures" has no Saved / Left / Couldn't import counts; Finished shows them above the Reading block (Page layout, Counts).
- "Import - Continue last import" shows Running's analyze note; the text is the interrupted one ("This import is analyzed: …").
- "Home - Importing, folded" shows a link saved "Just now" above the import row. The import row is always the first row.
- On the import and home renders, hairlines under section labels run to the screen edges and the status "Importing…" renders red-brown; both follow home and the `pending` token.
- "Home - Reading paused, daily limit" has an older line 2 ("You've used today's AI limit: …", four lines long). The copy table under [AI spending ceiling](#ai-spending-ceiling-use-38) is the text. The notice's line 1 renders red-brown; it is `pending`.
- "Import - Reading paused" draws a bookmark icon before the wordmark; there is none. Its notice renders red-brown; it is `pending`.
- "Home - Reading paused, daily limit", "Import - Reading paused", "Import - Reading paused for imports", "Home - Imports paused, other saves still read" and "Home - Imports paused, dark" show line 1 without "at the latest" and line 2 without "The pause can end sooner if this Tuckaway's limit is raised." The words are in the tables (USE-69).
- The USE-46 renders were checked by eye for "Export - Ready, 5 parts" and "Export - Part 2 of 5 ready to save" (the connector's `download_file` returns the picture); the others against Stitch's own description. Background renders `#FCF9F4` as everywhere. In "Part 2 of 5 ready to save" the file name under the button is centred; it is left aligned. Summary rows render taller than 48px; 14px padding is the spec. The page behind "Export - Leave confirm" is invented. The weekly-limit render shows "Export without images", which the owner decided on 6 December 2026 to offer.
- The USE-45 renders were generated from prompts that state the tokens and copy, and were checked against Stitch's own description of each, not yet by eye: the connector could not download their pictures. Check them in Stitch before building; where they differ, this file is the text and the measurements. The page behind each sheet is invented, as on the settings sheets. "Home - Row delete button" is a variant that is not taken; build nothing from it.

- "Import - Running, analysis stopped" (USE-54), checked by eye: it draws a bookmark icon before the wordmark and "Back" at the right of the top bar; neither is there. The line "Keep this screen open until it finishes." is invented; Running's own lines are the text. "Settings - New items, covers waiting items", checked by eye, matches apart from the usual `#FCF9F4` background. "Item - Image, not analyzed" was checked against Stitch's own description, not by eye.
- The USE-31 renders were checked by eye. The background renders `#FCF9F4` as everywhere. They draw the code with 0.08em letter spacing; it is 0.12em, the `code` style. "Sign in - Code, short wait (variant, not taken)" shows a typing cursor in the field; build nothing from it. They show 30 minutes and the paragraph's earlier last sentence; since the owner's decision 74 the wait and a code's life are 60 minutes, and the words in the USE-31 section are the text.

- The USE-58 renders, checked by eye. "Export - Part 2 of 5 ready, 3 couldn't download, 2 can't be exported" was made as a variant of "Export - Part 2 of 5 ready to save" and keeps that screen's drift: row labels lighter than `foreground`, the red brighter than `danger`, grey-green hairlines, the `#FCF9F4` background. Otherwise it matches. "Export - Finished, 5 images not included" matches apart from the same red, hairlines and background. The USE-46 render "Export - Finished, 4 images missing" shows the older row label and line; "Images not included" and the tables under USE-58 are the text.

- The USE-49 renders, all twelve checked by eye. The background renders `#FCF9F4`, as everywhere.
  - Behind each settings sheet the dimmed page is invented: a "SECURITY" section label, and a "<" before the wordmark. The page is "Settings - Sign-in, authenticator app off".
  - The setup key and the QR codes in the renders are made up; the QR codes hold nothing. In "Settings - Add to authenticator app, phone" and the QR-first variant, the four groups of each line are spread across the key box; they sit from the left with 12px gaps.
  - "Settings - Sign-in, authenticator app on, just turned on" draws a check circle before "On since 7 Dec 2026"; it is the padlock.
  - "Settings - Turn off authenticator app" draws the focused field with a blue ring; a focused field has the 2px `accent` border.
  - "Sign in - App code, service busy, dark" draws a dark line inside the focus ring of "Sign in"; the focus style is the 2px `accent` outline, 2px outside, alone.
  - "Sign in - App code, lost authenticator app open" shows the panel's words from before USE-221: two paragraphs that point to the README. The panel now has five paragraphs, and their text is under [5. A lost phone](#5-a-lost-phone). The layout is unchanged.
  - "Settings - Add to authenticator app, QR first (variant, not taken)": build nothing from it for phones.

- The USE-56 renders, all six checked by eye. Each was made as a variant of an existing screen, so the background renders `#FCF9F4` as everywhere.
  - "Import - Chosen, may take several days" keeps "on this phone" from "Import - Start"; the text is "on this device". Its note breaks between "about 2" and "days"; a no-break space keeps them together.
  - On the three home renders the hairlines under "Recent" and between rows run to the screen edges, as on every home render; they follow home.
  - "Home - Imports paused, estimate in line 2 (variant, not taken)" shows the split "about 2 / days to go" on purpose: it is the reason the variant was not taken. Build nothing from it.
  - "Home - Imports paused, dark" matches the dark tokens by eye; the dark theme still needs a look on a real screen.

- The USE-50 renders, all seven checked by eye. The background renders `#FCF9F4`, as everywhere.
  - "Item - Edit title and tags, more than 20 tags" was made as a variant of "Item - Edit title and tags, errors". It pins the sheet to the bottom and lets it run past the top of the screen, so its header row is out of view and no dimmed strip shows. A sheet taller than the screen less 24px leaves a 24px strip of the dimmed page above it and scrolls inside its frame, header row included (USE-50 section 8).
  - In that render and in "Item - Edit title and tags, errors", the tag list adds 8px between tags and 4px between lines. The space between tags is the crosses' own 44px squares (USE-50 section 10).
  - The same two renders' code names each cross and the add field with an `aria-label` ("Remove sourdough", "New tag"). The names are text inside each button and a visually hidden label, "Add a tag" (USE-50 section 2).
  - Behind the three sheet renders the dimmed page is invented: the title "How to keep a sourdough starter alive through winter", a "www.example.com" line, page text, and "Back" without its arrow. The page is "Item - Link, ready, edited".
  - In the sheet renders the gap between the "Tags" label and the first tag looks larger than 8px: that is the 44px height of the crosses' targets, which is right.
  - "Item - Link, ready, edited" and "Item - Link, not analyzed, your title and tags" draw no hairline between "Edit title and tags" and the link block, as the USE-21 renders draw none under the header. Blocks after the header are separated by hairlines (USE-21 Layout).
  - "Item - Edit at the end of the page (variant, not taken)": build nothing from it.
- "Sign in - Email, security check showing" (USE-103), checked by eye. It was made as a variant of "Sign in - Email" and keeps that render's older helper ("8-digit") and padlock line; the words in their sections are the text. The grey box stands in for Cloudflare's frame, which is Cloudflare's own look and size (65px tall, the column's width). The email field is drawn empty; in this state it holds the typed address.
- The USE-174 renders, all eleven checked by eye.
  - **Only "Home - Play test invitation, two links, after Become a tester" has the final words.** Its step 1 still has the wording from before USE-204. The built step 1 is the approved USE-204 text. The other two-step renders say "it needs testers who stay in the test for 14 days", "You need a Google account, and whoever runs this Tuckaway can see that account's name and email address" and "Then become a tester and install Tuckaway from Google Play.". The one-link renders' line 2 ends "You'll only be asked once.". The words table in [Play test invitation (USE-174)](#play-test-invitation-use-174) is the text.
  - "…, two links, after Become a tester" draws curly quotes around "Become a tester" in the hint. The table's straight ones are the text, as in the app's other copy.
  - The background renders `#FCF9F4`, and "Reading this page…" renders red-brown, as on every home render.
  - "Home - Play test invitation at the end of the list (variant, not taken)" shows the floating Save button over the invitation's words. That is one reason the variant was not taken. Build nothing from it.
- The USE-162 renders, all eight checked by eye. Most backgrounds render `#FCF9F4`, as everywhere; it is `background`.
  - "Home - Add sheet, Tuckaway is busy" keeps the dimmed page of "Home - Add sheet": an invented list, "Sign out" in the top bar and an older placeholder. Ignore it; only the sheet is the design.
  - "Share - Saving, Tuckaway is busy" draws the still clock in the status line, which is the reduced-motion form; with motion it is the spinner. Its top hairline renders grey-green; it is `border`.
  - The busy page renders ("Tuckaway is busy", its dark one, and "Share - Tuckaway is busy") use the app's fonts. The built page uses system fonts, Georgia and `system-ui`, as the offline page does, because the proxy draws it with no font file.
  - "You're still signed in" is variant B, which was not taken. Build nothing from it.

## Directions considered

Three looks were shown on the same home screen before Quiet Paper was taken.

| Direction | Idea | Type | Radius | Accent | Why not |
|---|---|---|---|---|---|
| Quiet Paper | A well-kept notebook: flat ruled rows, serif titles | Newsreader, Geist | 6px | `#2F5D50` | Chosen |
| Workbench | A precise index: dense rows, monospaced metadata | Geist, Geist Mono | 8px | `#2F4FD8` | Reads like a developer tool. About 30% less height per item, which can be borrowed later as a compact list |
| Soft Shelf | Rounded tiles on a tinted background | Geist | 16px | `#B4471F` | Lowest density, least contrast headroom, looks like many card-based apps |

In USE-296 (24 and 25 December 2026), three refinements were each drawn on nine screens, in light and dark. The owner chose A on 25 December 2026.

| Direction | Idea | What it changes | Why not |
|---|---|---|---|
| A. Quiet Paper, refined | Today's notebook, finished | Softer shapes, sentence-case labels, date groups, site tiles, tag chips, the logo in the top bar, and motion | Chosen. See [Quiet Paper, refined (USE-296)](#quiet-paper-refined-use-296) |
| B. Label shelf | Each item a paper slip on a shelf, with a small kind label | A warmer page with slips, a second clay colour, Literata for titles, 72px pictures, a 64px Save pill | The biggest change: a new font, a second colour, kind labels on every row, and a taller Save button that means measuring the keep-clear checks again. It takes 60% more height than A for the same items. Its rounded slips on a tinted page come close to Soft Shelf, set aside above |
| C. Ink index | An index printed in light ink, designed dark first | A cool near-black palette with a white light theme, Atkinson Hyperlegible Next for the app's words, 4px corners, pictures only for images | It replaces the warm palette the owner chose, adds a font, and links lose their pictures |
| Today's look, with only the motion changes | – | Motion only | It leaves the rough spots that the study's part 1 found: the plain look, 12px capitals, grey boxes, mixed shapes and no logo |

## Not designed yet

- Dragging a sheet to close it: the owner chose not now (USE-308, comment d255da5c; [A10. Open points](#a10-open-points), point 7).
- Kind labels on rows, a third font, a new palette and larger pictures: USE-296's B and C, not taken. Any of them can still be added to A as an issue of its own.
- Sign-up with Google, invite codes and a waiting list (out of scope in USE-106).
- An undo or grace period for a deleted account, and deleting accounts in bulk (out of scope in USE-105).
- Importing an export back in, scheduled exports, and an export of only some items (out of scope in USE-46).
- Showing on an item that its stored file couldn't be cleaned and still holds whatever details it had. Since USE-58 the owner learns of such files only in the export, as counts.
- The item page showing an image's small copy while the full picture loads (USE-115).
- Importing by drag and drop on desktop, and importing anything other than JPEG, PNG and WebP images.
- Passkeys, Google sign-in, text-message codes, and a "remember this device" choice for the authenticator app (out of scope in USE-49).
- Settings other than "Don't analyze new items", the install section, capture tokens, the authenticator app and sign out. The "delete what this token added" flow and removing a revoked token for good; only the place for the first is reserved.
- Analyzing a failed item marked "don't analyze". It has neither "Try again" nor "Analyze this" (USE-61).
- Analyzing many items at once.
- On an item: editing the note, summary, read text or link (the title and tags are designed in USE-50), a "use the original" for a corrected title or tags, marking an item "don't analyze" after saving, sharing, tags as filters, a list of tags, tagging many items at once, and the page updating by itself when an item becomes ready.
- Search filters, dates, history and suggestions.
- A way back to the Play test invitation once it's closed or followed, keeping it out of the Play app, and any invitation on iPhone (USE-174).
- The offline state. Search results, the item page and the import row updating by themselves (USE-172 has the first two).
- Desktop renders other than "Export - Ready, one part, desktop", and dark renders other than "Item - Delete confirm, pending, dark" and "Export - Building part 2 of 5, dark". Both are specified in words above. Home is built for both and has been looked at in a browser; neither has a Stitch render to compare with. Look A's boards (A11) draw most screens in dark too, and home and search on a computer.

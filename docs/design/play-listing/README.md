# Play Store listing (USE-215)

The texts and images for Tuckaway's main store listing in Google Play Console. The owner enters them by hand; nothing here ships with the app. `tests/play-listing.test.ts` checks that each file still has the length, size and format Play asks for, as the designer read Play's help pages on 21 December 2026 (USE-215, comment 37d25463).

| File | What it is | What Play asks for |
|---|---|---|
| `short-description.txt` | The short description, 71 characters | 80 characters |
| `full-description.txt` | The full description, 2,622 characters (2,655 counting two per line break) | 4,000 characters |
| `icon-512.png` | The app icon, 512 × 512, 32-bit PNG | 512 × 512, 32-bit PNG, up to 1 MB |
| `feature-graphic-1024x500.png` | The feature graphic, 1,024 × 500, 24-bit PNG with no alpha | 1,024 × 500, JPEG or 24-bit PNG |
| `screenshots/1-home.png` … `7-settings-account.png` | Seven phone screenshots, 1,080 × 1,920, 24-bit PNG with no alpha | JPEG or 24-bit PNG; up to 8, and at least 4 of 1,080 px or more for Play to recommend the app |

## The texts

The owner approved both texts word for word on 21 December 2026, at about 16:48 UTC ("S1 and F1–F23 yes", USE-215 comment 13930369):

- `short-description.txt` is S1, the version without "now".
- `full-description.txt` is F1–F23, exactly as in the designer's comment 37d25463.

Each file holds the approved text byte for byte, with no newline at the end. Change a word only with a new approval from the owner. Play counts each line break as one character; the test counts two, to be safe.

## The icon and the feature graphic

Both are rendered from the logo's SVG sources (`docs/design/logo/`) by headless Google Chrome, then written as the PNG type Play asks for by ImageMagick. The SVGs are plain paths with the wordmark outlined, so no font can be substituted. From the repository's root:

```sh
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
OUT=$(mktemp -d)
render() { # <svg> <width> <height> <png>
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --no-first-run --no-default-browser-check \
    --force-device-scale-factor=1 --default-background-color=00000000 --user-data-dir="$OUT/profile" \
    --window-size="$2,$3" --screenshot="$4" "file://$PWD/docs/design/logo/$1"
}
render icon-square.svg 512 512 "$OUT/icon.png"
render feature-graphic.svg 1024 500 "$OUT/feature.png"
magick "$OUT/icon.png" -define png:color-type=6 -define png:bit-depth=8 PNG32:docs/design/play-listing/icon-512.png
magick "$OUT/feature.png" -alpha off -define png:color-type=2 -define png:bit-depth=8 PNG24:docs/design/play-listing/feature-graphic-1024x500.png
rm -rf "$OUT"
```

`icon-square.svg` is used, not `public/icons/icon-512.png`: that one is the rounded tile with transparent corners, and Play rounds the icon itself. The feature graphic's background covers its whole canvas, so dropping the alpha channel loses nothing.

How the renders were checked against the SVGs:

- **Colours:** the icon holds only the SVG's two fills, `#2F5D50` and `#FAF7F2`, fully opaque, apart from anti-aliased edges. The feature graphic's background is `#FAF7F2`, and its text and mark are `#1F1B16`, `#2F5D50` and `#6B6257`, as in the SVG.
- **Shapes:** compared with a second render of each SVG by ImageMagick, the root-mean-square difference is 0.0375 for the icon and 0.0400 for the feature graphic. Only 0.22% of the feature graphic's pixels differ by more than 25%, all on anti-aliased edges.

## The screenshots

Each shows the app alone, as the installed Android app shows it on a phone's touch screen: light theme, no address bar, no status bar, and no captions or frames. They follow the designer's plan in comment 37d25463, with the differences listed below.

Screens 1 and 5 were made again on 28 December 2026, after home had changed. The other five are from 21 December 2026: the designer compared them with the app on 28 December and found them the same (USE-215, comment a1e11160).

| Screen | What it shows |
|---|---|
| 1, home | The search box and every kind of item, one still being read: D, G, A, F, B, E |
| 2, search | "seedlings", a word only in a picture's text, "Found in the text in the image": G |
| 3, link page | A's title, address, summary and tags |
| 4, picture page | G's picture and the text read from it |
| 5, Add sheet | C's address typed in, with the "Don't analyze" switch and its helper |
| 6, Settings | "Don't analyze new items", at the top of Settings |
| 7, Settings, the end | The authenticator app, "Signed in as reader@example.com" and "Delete account" |

### What they're made from

Everything in them is made up: the account `reader@example.com` and the items in `scripts/play-listing/items.mjs`, which are example.com links, two notes, and two pictures the script draws (a poster and a timetable). No one's real data is in them.

They're made on a local stack, never the hosted one, by `scripts/play-listing/make-screenshots.mjs`. It works only through the app, as a person would:

1. It draws the two pictures in Chrome.
2. It signs in on the sign-in page, with the code from the stack's mail catcher.
3. It saves the items through the app's own save endpoints, as the add box does, so the app seals them like any item. Each save starts a worker run, which fetches the links from example.com and asks for a description.
4. It opens the page of each picture once. There the app makes the small copy that the picture's row on home shows, which the add box would have sent with the save, and the script waits until the copy is stored.
5. It waits until every title shows, running the app's own worker route as the schedule would.
6. It saves D last, and photographs screens 1 and 5 first, while D is still being read.
7. It photographs the other screens. Every screen is a 360 × 640 window at 3 device pixels per pixel, with touch as its only pointer, and ImageMagick drops the alpha channel.

The script refuses an app or mail address that isn't http on 127.0.0.1 or localhost.

The descriptions don't come from an AI company. The app's describe setting points at `scripts/play-listing/describe-stand-in.mjs`, a stand-in server that the script starts on 127.0.0.1. It makes no outbound call. It answers each of the listing's items with the fixed title, summary, type, tags and picture text in `items.mjs`, and refuses anything else. It holds D's request open, so D shows "Reading this page…"; the worker gives up on it after a minute. Like the fetcher's fake web, it is something the app talks to, not code that calls a provider.

### Making them again

You need Docker, Google Chrome and ImageMagick. Use a private local stack: give it a project id and ports of its own in `supabase/config.toml` first, and put the file back afterwards. Every setting below is local and made up.

```sh
pnpm db:start
# .env.local: the stack's address and keys from `pnpm exec supabase status`, then the rest.
# 55690 is any free port; the script starts the stand-in there.
cat > .env.local <<EOF
NEXT_PUBLIC_SUPABASE_URL=<API_URL>
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<PUBLISHABLE_KEY>
SUPABASE_SECRET_KEY=<SECRET_KEY>
CRON_SECRET=$(openssl rand -hex 24)
AI_DESCRIBE_PROVIDER=openai-compatible
AI_DESCRIBE_MODEL=play-listing-stand-in
AI_DESCRIBE_BASE_URL=http://127.0.0.1:55690/v1
AI_EMBED_PROVIDER=fake
AI_DESCRIBE_INPUT_PRICE_PER_MTOK=0
AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK=0
AI_EMBED_PRICE_PER_MTOK=0
EOF
pnpm content-key:new --made-up --out .env.local
pnpm build
pnpm start -p 3215 -H 127.0.0.1   # in a second terminal, left running
pnpm owner:create reader@example.com
# Wait a minute after the stack starts: at first its sign-in service can send its own default email, which has no code.
PLAY_LISTING_APP_URL=http://127.0.0.1:3215 PLAY_LISTING_MAIL_URL=<MAILPIT_URL> \
  node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/play-listing/make-screenshots.mjs
```

From `.env.local` the script picks out only `CRON_SECRET` and `AI_DESCRIBE_BASE_URL`, and drops every other line before parsing. So the stack's keys never become values in its process, and it makes no call with them. It saves the items every time it runs, so run it once per fresh stack. To run it again, use `pnpm db:stop --no-backup`, `pnpm db:start` and `pnpm owner:create reader@example.com`. The stack sends an address at most one email a minute. The app's log warns that the stand-in's model doesn't take a response format; that is expected.

The script writes all seven files. Keep only the ones that had to change, and put the others back as they were (`git restore <file>`): the owner approves each picture before it goes into Play Console.

Afterwards, stop the app, run `pnpm db:stop --no-backup`, put `supabase/config.toml` back and delete `.env.local`.

### Differences from the designer's plan

- **Order.** F comes before B, and E is last, so that the Save button covers no title on screen 1.
- **Addresses.** A, B and D are `https://example.com/?recipe=lemon-garlic-spaghetti`, `https://example.com/?guide=repot-a-houseplant` and `https://example.com/?article=learning-to-draw`, not the plan's paths. A save starts reading at once, example.com answers 404 for any path but its first page, and a page that answers 404 shows "Page couldn't be read". D's address shows on screen 1. C is never saved, so it keeps the plan's address.
- **Summaries and types.** The plan gives titles and tags. The one-sentence summaries and the item types in `items.mjs` are made up for these screenshots. G's summary is the designer's wording from the screenshot review (comment 83635c7e). It leaves out "seedlings", so screen 2 finds G by its picture's text alone.
- **Screen 4.** The picture and the text read from it don't fit on one screen. It is scrolled to show the picture's lower part, the summary, the tags and the text in the image. The poster's details sit low, so they still show.
- **Screen 6.** The plan names "Don't analyze new items", Export, the authenticator app and Delete account. On a phone they span about 2,570 of the page's 2,743 CSS pixels, and a screen shows 640, so one screenshot can't show them all. Screen 6 shows the top of Settings, and screen 7, added at the designer's review, shows its end: the authenticator app, who is signed in, and Delete account. Export, in the middle, is in neither.
- **The plan's screens 7 and 8.** Not made. Its 7, an import in progress, was optional. Its 8 needs a real share on an Android phone.
- **Times.** The item pages show when an item was saved, in the time zone of the computer that made them.

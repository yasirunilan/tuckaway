# Tuckaway design

Status: 5 December 2026. The design system is set and the sign-in, home and search screens are designed. Built so far: the theme, the fonts, the sign-in screens and the top bar with "Sign out" (USE-12), home with its add control (USE-18), and search on home (USE-20). Where the built home differs from this file is listed under [Built in USE-18](#built-in-use-18).

**Chosen direction: Quiet Paper** (team default on the designer's recommendation; the owner may still change it).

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
| Design system asset | `assets/fbe5982c3dd2450caaac5a2e03c44165` (Quiet Paper) |

Screens, all at mobile width, light theme:

| Screen title in Stitch | Screen id | Issue |
|---|---|---|
| Sign in - Email | `9b1b38602bf24edd8e259de01d4dbb0c` | USE-12 |
| Sign in - Code | `d77bce3428b24068bfbe4b93bed3c46f` | USE-12 |
| Sign in - Code error | `3557b2e3dfbc46dca3fd668088e9edd5` | USE-12 |
| Home - Empty | `09de1437764c4553a75906ad69fa7dc8` | USE-18 |
| Home - Loaded | `96cfbcb58e72478e92ee498a0c3feb58` | USE-18 |
| Home - Add sheet | `13936089dbe54129b9fcb74bb37ef266` | USE-18 |
| Home - Add sheet, image chosen | `a731dcd735bb471b80e2e55ff422025c` | USE-18 |
| Search - Box empty | `39a5933ddec14954adf641c3a71db111` | USE-20 |
| Search - Results | `426c884cc5dc4f4c9aef0ecf64c2f497` | USE-20 |
| Search - Best 50 | `dbffe11cb4984596a83d353eb9e6bf84` | USE-20 |
| Search - No matches | `94fb184381e74cbebbae3dee130c3d58` | USE-20 |
| Search - Error | `2acf6d3083e64261ae15927ec0d5c72d` | USE-20 |
| Tuckaway Home (first Quiet Paper sample) | `670ded29c8694636885eba62bf606805` | superseded by Home - Loaded |

Housekeeping in the Stitch project, for whoever next opens it:

- `list_screens` lags by hours. A new screen can be fetched by id at once but is not listed until later.
- Screens that can be deleted: the Workbench samples `20306c51f3a14d888a72f645780cf04e` and `50c904885d154b1e98f227ece0d3adbd`, the Soft Shelf samples `53b77819502b4464bbcd8a766e938571` and `5c87a3d7b1d742289d750e8b03529df2`, and the stray photo `b9208aca5fc54fdd90f3b66f52fd9897`.
- One "Home - Empty" generation timed out before a retry succeeded. A second copy may appear in the project later.

## Design system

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
- **Motion:** the sheet slides up in 200ms; the pending spinner turns once a second. With "reduce motion" on, the sheet appears without sliding and the spinner is replaced by a still clock icon.
- **Icons:** outline style, 16px beside metadata and 20px in buttons and placeholders, drawn in the colour of the text beside them. Icons ship with the app; none are loaded from another site.

### Components

**Top bar.** 56px tall, 16px side padding, 1px `border` hairline below. Wordmark "Tuckaway" on the left. Actions on the right, each at least 44px tall.

**Button, primary.** At least 3.25rem tall, which is 52px at the default text size, `accent` fill, `on-accent` label in `body` weight 500, 6px radius. The height is set in rem so the button grows with the person's text size. Hover and pressed: `accent-hover`. Disabled: `disabled` fill, `muted` label. Busy: label changes to the "-ing" wording given per screen and the button is disabled.

**Button, outlined.** 48px tall, transparent, 1px `border-strong` border, `accent` label in `body-sm` weight 500. In a list row it is 44px tall with 16px side padding and a `label` size label. Disabled: `muted` label.

**Button, text.** No border or fill, `label` size, weight 500, at least 44px tall. Colour `accent`, or `muted` for low-priority actions such as "Sign out". A text button that sits in a line of text, such as "Change" beside the address, is underlined, so it does not rely on colour to be seen as a link. A text button that stands alone is not underlined.

**Save button.** The floating primary action on home. 56px tall, 20px side padding, plus icon and "Save", fixed 16px from the bottom and right edges, above the safe area.

**Text field.** Label above in `label`. Field at least 3.25rem tall, which is 52px at the default text size (a text area grows from 6rem, which is 96px), `surface` fill, 1px `border-strong` border, 16px side padding, `body` text. The height is set in rem so the field grows with the person's text size. Placeholder text in `muted`. Helper text 8px below in `meta`, colour `muted`. Error: 2px `danger` border and, 8px below, an error icon and message in `label` size, colour `danger`. The error replaces the helper text.

**Search box.** A text field with a 20px magnifier icon on the left and, once it holds text, a 44px clear button on the right. Placeholder "Search everything you've saved". Full spec under [Search](#search-use-20).

**Switch.** Track 52 by 32px, fully rounded. Off: `border-strong` track, white thumb on the left. On: `accent` track, thumb on the right with a check mark inside it. The whole row is the touch target and is at least 56px tall. Label in `body` weight 500, helper text below in `meta`. The track and thumb keep these sizes at every text size; only the label and helper text grow.

**Item row.** Flat row, 16px side padding, 14px top and bottom padding, at least 64px tall, 1px `border` hairline between rows. Title on the first line in `title`, at most two lines, then an ellipsis. Metadata line below in `meta`: kind icon, then text parts separated by " · ". When the metadata line wraps, no line starts or ends with the " · " separator. A 56px thumbnail with 6px radius sits on the right, 12px from the text, when the item has one or is waiting for one. In search results a row can carry one more line under the metadata, the reason it matched, in `meta` and `muted`. See [Search](#search-use-20).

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
| Failed | error icon, "Couldn't read this page", "Couldn't read this image" or "Couldn't read this note". An outlined "Try again" button replaces the thumbnail | `danger` |

A pending or failed item with no title shows its raw link or note as the title. A pending title is in `muted`; a failed one is in `foreground`.

**Thumbnail placeholder.** 56px square, 6px radius, `sunken` fill, the kind icon centred in `muted`. Shown while an image link is loading, when it fails to load, and when the item has no image.

**Empty state.** Left aligned, 24px side margins, about 120px below the top bar. Heading in `heading`, one paragraph in `body-sm` colour `muted`, then an optional quiet line with an icon in `meta`. No illustration.

**Sheet.** Slides up from the bottom over a `scrim`. `background` fill, 12px top radius, 1px `border` top line, 16px side padding, 20px top padding, bottom padding 16px plus the safe area. Height fits its content. Header row: heading on the left, a 44px close button on the right. Focus moves into the sheet when it opens and returns to the control that opened it. Escape, the close button and a tap on the scrim all close it.

**Skeleton row.** Same height as an item row. Two `sunken` bars (60% and 35% wide, 14px and 10px tall) and a `sunken` 56px square. No animation. On home's first load a skeleton block also stands in for the search box: 52px tall, full width, 6px radius, `sunken`.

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
| Helper | We'll email you an 8-digit code. There is no password. |
| Button | Send code |
| Button while sending | Sending… |
| Quiet line, padlock icon | Private by default. Only you can see what you save. |
| Error, address not valid | Enter a valid email address, like name@example.com. |
| Error, request could not be sent at all | Something went wrong. Check your connection and try again. |

### Step 2: code

Stitch: Sign in - Code, and Sign in - Code error.

| Element | Text |
|---|---|
| Heading | Check your email |
| Paragraph | If this address has an account, a code is on its way. Codes can be requested once a minute. |
| Address line | the address typed, in `muted`, then an underlined link: Change |
| Field label | 8-digit code |
| Button | Sign in |
| Button while checking | Signing in… |
| Second button, waiting | Send a new code in 0:42 |
| Second button, ready | Send a new code |
| Error, wrong or expired code | That code is wrong or has expired. |
| Error, not 8 digits | Enter the 8-digit code from the email. |

- The paragraph is the same whether or not the address has an account. Do not add wording that confirms an email was sent.
- The code is one field, not eight boxes, in the `code` style. Spaces typed or pasted are ignored.
- "Change" returns to step 1 with the address still filled in.
- The second button is disabled and counts down for 60 seconds after each request, then becomes "Send a new code". After it is used, the paragraph stays as it is and the countdown restarts.
- On an error the code stays in the field, the field takes focus, and the message is announced to screen readers.
- Whenever a new code is requested, by "Send a new code" or by "Change" followed by "Send code", the code field is emptied and any error under it is removed. An old code and its error never show beside a newly sent code.

### Sign-in email

| | |
|---|---|
| Subject | Your Tuckaway sign-in code |
| Body | Your Tuckaway sign-in code is {code}. It works once and expires in 10 minutes. If you didn't ask for it, you can ignore this email. |

Plain text, the code on its own line in a large size, no link and no image.

### Desktop

The same column, 400px wide, centred horizontally, starting 20% down the window. Nothing else changes.

### Do not approximate

- No password field, no "create account" link and no social sign-in button anywhere.
- The wording of the paragraph and of the two code errors, which come from the architect's plan.
- Field text at 16px or more.
- Error shown with icon, text and border together.

## Home (USE-18)

Layout, top to bottom: top bar; search box; section label "RECENT" in `caps`, colour `muted`, with a hairline below; the item rows; "Show more"; the Save button floating at the bottom right. The list has 96px of bottom padding so the Save button never covers the last row.

The search box sits 12px below the top bar and the section label 16px below the box. While the box holds a query the section label and rows show search results instead; see [Search](#search-use-20). In the empty state there is no search box.

The top bar's only action is a text button, "Sign out", in `muted`. It moves into settings when settings exist.

### States

| State | What shows |
|---|---|
| Loading, first visit | Top bar, a skeleton block in place of the search box, section label, six skeleton rows. The Save button works |
| Empty | Stitch: Home - Empty. No section label and no search box |
| Loaded | Stitch: Home - Loaded. Newest first |
| More to load | An outlined "Show more" button, full width, 16px below the last row |
| Loading more | The button reads "Loading…" and is disabled |
| No more | No button and no message |
| Could not load | In place of the list: heading "Couldn't load your items", paragraph "Check your connection and try again.", outlined button "Try again". If items were saved in this visit, they are listed first under the section label "Saved in this visit", and the error block follows 40px below the last row. The search box stays above all of it |
| Could not load more | Rows stay. Below them, error icon and "Couldn't load more." in `danger`, then the "Show more" button reading "Try again" |
| Signed out while loading more | Rows stay. Below them, error icon and "You've been signed out. Sign in again to see more." in `danger`, then a text button "Sign in again" in place of "Show more" |
| The tab is out of date | The browser has become signed in to another account in another tab, and this tab pressed "Show more" or saved. The notice replaces everything below the top bar (a search box, when there is one, goes too): heading "This tab is out of date", paragraph "You're signed in to a different account now. Reload to see that account's items.", outlined button "Reload". All item data held in the page is dropped and no rows of either account are shown. Copy reviewed by the designer |
| Offline | Not part of USE-18. A later issue adds a line under the top bar |

"Show more" is a button, not automatic loading on scroll, so the page never moves on its own and the end of the list can be reached.

### Copy

| Element | Text |
|---|---|
| Section label | Recent |
| Empty heading | Nothing saved yet |
| Empty paragraph | Tap Save to keep a link, a note or an image. It will be here when you need it. |
| Empty quiet line, padlock icon | Only you can see what you save. |
| Save button | Save |
| Top bar action | Sign out |
| Section label, items saved while the list could not load | Saved in this visit |
| Time | Just now, 5 minutes ago, 2 hours ago, Yesterday, 3 days ago, then a date such as 12 Nov, or 12 Nov 2025 for an earlier year |

On desktop the empty paragraph reads "Use Save to keep a link, a note or an image. It will be here when you need it."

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
| Error, could not save: refused for now, another try can work (409, 429) | Couldn't save. Try again. |
| Error, could not save: refused, and the same request would be refused again (400, 413 and other 4xx) | Couldn't save this. |
| Error, signed out | You've been signed out, so this wasn't saved. Signing in again clears this form, so copy your text first. |
| Error, signed out, action | Sign in again |
| Error, the tab is out of date (written by the team, awaiting the designer's review) | This tab is signed in to a different account now. Copy your text, then reload. |
| Error, the tab is out of date, action (written by the team, awaiting the designer's review) | Reload |
| Error, file is not a usable image | That file can't be saved as an image. Choose a different one. |

- **One field, no kind picker.** The app decides link or note from what was typed and says which in the helper text. The helper is empty while the field is empty.
- **Image.** "Choose an image" opens the system picker. Once chosen, the button is replaced by the image row with a 56px preview. One image per save.
- **Switch.** Off for every new draft. It is never carried from one save to the next.
- **Closing does not discard.** If the sheet is closed with text, an image or the switch on, that draft is kept in memory for the rest of the visit and the sheet opens with it next time, switch included. It is cleared when it is saved or when the person empties it. It is never written to storage, so a reload starts fresh.
- **Save** is disabled until the field has text or an image is chosen.
- While the button reads "Saving…", the field is read-only and the switch, the image button and "Remove" are disabled.
- **After Save** the sheet closes and the item is at the top of the list at once: a link or note as pending, an image as "Uploading…" then pending. With the switch on, the item shows as ready with "Not analyzed".
- **If saving fails** the sheet stays open with everything still filled in, and the error shows above the primary button with an error icon.
- **If the reply says the person is signed out,** the sheet stays open with everything in it and shows the signed-out message with a "Sign in again" text button below it. The draft is not carried through sign-in, and the message says so.
- **If the reply says the tab is out of date** (written by the team, awaiting the designer's review), nothing was saved. The sheet stays open with everything in it and shows the out-of-date message with a "Reload" text button directly below it, styled as "Sign in again" is. "Saved." is not shown or announced, and the list behind the sheet is replaced by the out-of-date notice.
- Pasting is the system's own paste. The app does not read the clipboard, so no permission prompt appears and nothing is saved before the person has had the chance to set the switch.

### Desktop

- From 768px wide, the list is a single column 640px wide, centred, with 24px side margins.
- The Save button moves into the top bar, to the left of "Sign out", 44px tall. The top bar's content lines up with the column.
- The add control is a dialog, 480px wide, centred, 12px radius on all corners, 24px padding, over the same scrim. Same contents and order.
- Rows gain a `sunken` background on hover once rows become links, in the item detail issue. In USE-18 rows are not interactive.

### Do not approximate

- Thumbnails on the right, so every title starts at the same left edge.
- Status as icon plus words, in the wording above.
- The switch label "Don't analyze" and its helper text, and the switch starting off.
- Saved text shown as plain text only, with long titles cut at two lines.
- No cards, no shadows, no tab bar.

### Open points for this issue

- **Ready has no badge.** The issue asks that each row shows whether it is pending, ready or failed. This design shows ready as the absence of a status line. The product owner should confirm that is acceptable. Built as designed: a ready row has no status line.
- **"Try again" on a failed row** needs a retry action. USE-18 has none, so a failed row shows its status without the button and keeps its thumbnail placeholder. The button is still to be built, together with a retry action.

### Built in USE-18

Home is built to this section. These are the places where the build differs from it or settles something it left open. Each needs the designer's review.

- **A failed row has no "Try again" button.** See the open point above.
- **Pending and failed rows also show the time**, after the status: "Reading this page… · Just now". The row of an image that is still uploading shows no time.
- **Rows are not links and nothing in a row can be clicked.** A saved link cannot be opened from home until the item detail screen exists.
- **Thumbnails.** An image row shows the saved image itself, scaled down by the browser, over the placeholder. A link row always shows the placeholder, because link thumbnails are not built. An image that fails to load leaves the placeholder showing.
- **What counts as a link.** The field holds a link when its text is one address that starts with `http://` or `https://` and nothing else. An address typed without that start, such as `example.com`, is saved as a note, and the helper text says so and how to make it a link. That helper shows only for text that looks like a host: no spaces, labels separated by dots, the last label two or more letters, then perhaps a port and a path. `hello.`, `e.g.`, `3.14` and `a.b` get the plain note helper.
- **Which error shows.** "Check your connection" shows only when no usable answer came back. A 5xx answer shows the "on our side" message. A 409 or 429 shows "Couldn't save. Try again.". Any other 4xx shows "Couldn't save this.", with no invitation to retry. A refused upload link (401 or 403 from storage) counts as "try again", since the next try gets a new link.
- **"Sign in again" and "Reload" under a message** are text buttons in `accent`, `label` size, weight 500, at least 44px tall, left aligned, not underlined, directly below the message. "Sign in again" is a link to `/sign-in` that loads it as a new page.
- **Kept draft.** Built as designed: closing by the scrim, Escape or the close button keeps a draft that has text, an image or the switch on, and Save opens with it. The fallback (a scrim tap that does nothing) was not needed. The draft is held with the rest of the page's per-account state, so it goes on sign-out, on a change of account and on reload.
- **Other tabs.** When the session changes in another tab (sign-out, or sign-in as someone else), a tab showing items checks with the server and, if it is no longer signed in as the account it was drawn for, loads itself again without being pressed: to the sign-in screen, or to the other account's home. An unsaved draft in that tab is lost. It checks again when the tab comes back to the front. The out-of-date notice above is what shows if a press gets there first.
- **Page not found** (written by the team, awaiting the designer's review). Inside the signed-in area, with the top bar: heading "Page not found", paragraph "There is nothing at this address.", text link "Go to your items". For an address outside both areas: the wordmark, the same heading and paragraph, and the text link "Go to Tuckaway".
- **A save while "Couldn't load your items" shows.** Built as designed: the saved rows come first under "Saved in this visit", and the error block follows 40px below the last row.
- **Text direction.** A title and a site name are each wrapped so that their own reading direction cannot change the order of the text around them. A title that holds direction-changing characters can still read in a different order within itself.
- **A failed image upload reopens the sheet.** The sheet closes when an image starts uploading, as designed, so a failure cannot be shown in an open sheet. The "Uploading…" row is removed and the sheet opens again with the image, the note, the switch and the error. If the person has meanwhile opened the sheet for something else, the failed one opens when that one closes.
- **Time steps.** Under a minute "Just now"; under an hour minutes; under a day hours; under two days "Yesterday"; under seven days "3 days ago"; then the date. The steps go by time passed, not by the calendar, so "Yesterday" means 24 to 48 hours ago.
- **Screen readers.** A row reads its kind before the title ("Link: …"). "Uploading…" and "Saved." are announced after a save. The helper text under the field is announced when it changes between link and note. Every save announces, also when two in a row say the same "Saved.": the second differs by a trailing no-break space, which is not shown or spoken. Checked in the page's markup only, not with a screen reader.
- **Sizes in rem.** The Save button is at least 3.5rem tall (56px) on a phone and at least 2.75rem (44px) in the desktop top bar, and the top bar is at least 3.5rem tall. They grow with the person's text size. Thumbnails, the skeleton square, the image preview and the switch do not: they are fixed in px.
- **Switch.** The check mark on the white thumb is `#1F1B16` in both themes, since the thumb does not change with the theme.
- **Desktop dialog.** It has a 1px `border` line on all sides. It does not slide; it appears at once.
- **Top bar on desktop.** The Save button sits 8px to the left of "Sign out".
- **The wordmark is a link to home** with the accessible name "Tuckaway, home", not underlined.
- **Image size.** A chosen image is redrawn so its longest side is at most 2000px and saved as WebP, or as JPEG where the browser cannot write WebP.

## Search (USE-20)

One search box at the top of home. While it holds a query, the results take the place of the "Recent" list on the same screen. There is no separate search page, no filters, no history and no suggestions.

### Decisions

- **Where the box lives.** On home, 12px below the top bar, inside the same 16px margins as the list, on phone and desktop alike. It is not in the top bar on desktop: the top bar already holds Save and "Settings", and a box that changes place between widths has to be found twice. It is not sticky; it scrolls away with the page.
- **Searching happens while typing.** A search starts 400 ms after the last keystroke once the box holds at least two characters, and the earlier request is cancelled. Enter, or the search key on a phone keyboard, searches at once with one character or more. A query equal to the one already answered is not sent again.
- **Results replace the list in place.** The section label and the rows change; nothing else on the screen moves. Clearing the box brings the "Recent" list back exactly as it was, with every page already loaded, without fetching it again.
- **Why a row matched is said in words, on its own quiet line, only when the row does not already show it.** No highlighted words, no excerpt, no icon, no colour.
- **The query is never stored and never in the address.** It lives in memory for the current stay on home. Reload, back, sign-out, an account change or leaving home drops it.

### Layout

Top to bottom on home, when the library has items: top bar; search box 12px below; section label 16px below the box; rows; then "Show more" (recent list) or the best-50 line (results); the Save button as on home.

Search adds nothing to the top bar and does not move the Save button. On a phone the Save button floats over results as it does over the list, and the same 96px bottom padding applies.

### Search box

Replaces the earlier **Search box** entry in Components.

| Part | Spec |
|---|---|
| Field | A text field: at least 3.25rem tall (52px), `surface` fill, 1px `border-strong` border, 6px radius, `body` text (16px), colour `foreground` |
| Magnifier | 20px icon, colour `muted`, 16px from the left edge, 12px before the text. Decorative, hidden from screen readers. It never changes into a spinner |
| Placeholder | "Search everything you've saved" in `muted` |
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

**Error.** Same position and type as no matches: heading; 12px below, a paragraph in `body-sm`, `muted`; 20px below, an outlined button "Try again", 44px tall, as wide as its label; 4px below, the text button "Clear search". The heading is `foreground`, not `danger`: the block replaces the content and is not a field error. Previous results are removed, because they do not answer what is in the box. "Try again" sends the same query; while it is in flight the button is disabled. Typing a different query also searches again. Every failure other than signed out shows this block, including no connection and a reply the app cannot read.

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
| text, on a link | the page text |
| text, on an image | the text in the image |
| text, on anything else | the saved text |
| link | the link |

Examples: "Found in your note", "Found in the page text", "Found in your note and the description", "Found in the text in the image and the link", "Similar in meaning".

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
- **The wordmark** on home, while a query is showing, does the same as "Clear search".
- **"Try again"** sends the same query and puts focus in the box, so focus is never left on a button that is about to go.
- **"/"** on desktop puts focus in the box when focus is not in a field and no dialog is open. It is not advertised on screen.
- Tab order: wordmark, Save (desktop), top bar action, search box, clear button, then the content below, then Save (phone). Rows are not focusable until they are links.
- Saving while a query is showing does not change the results and does not clear the box. The new item is at the top of "Recent" when the search is cleared.

### Screen readers

A visually hidden polite status region, separate from the visible label, is written to once each time a search settles. It never contains the query. Nothing is announced while typing or while a request is in flight.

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
- Nothing animates.

### Desktop

Not rendered. From 768px the box, label and rows sit in the same 640px centred column as home, the box at the column's full width. Save is in the top bar as on home. The only addition is the "/" key. The no-matches and error blocks stay left aligned in the column.

### When rows become links (USE-21)

- A result row opens its item like any home row. The reason line is inside the link, after the metadata.
- Leaving for an item and coming back must return to the same results at the same scroll position, so the query and its results are then kept in memory across that one step. Still never in the address and never in storage.
- Rows left on screen during "Searching…" stay usable; each is a real item.

### Do not approximate

- No highlighting, bold or excerpt of matched words, and no markup built from the query, a title, a note or an address. All of them are text nodes.
- The query never appears in the address, in storage, in a log, in an announcement or in a title. `autocomplete="off"` stays.
- No sign of how a result was found beyond the reason line, and no sign at all when meaning search is not running.
- No "Show more", paging or automatic loading in results.
- The 300 ms wait before "Searching…" shows, and the 400 ms pause before a search starts, are both kept.
- The content on screen is never dimmed or replaced by skeletons while searching.
- The reason line is words in `muted`; it is never a chip, a badge or an icon.

### Open points for this issue

- Whether searching while typing is acceptable to the owner when a model is set, since each pause sends the text typed so far to the embedding provider. Searching only on Enter is the alternative; the screen is otherwise the same.
- Whether "Similar in meaning" should be shown at all.
- Back does not return from results to the list, because the query is not in the address. A history step without the query could be added later.
- "The description" names something a person cannot open until item detail exists.

### Built in USE-20

Built as specified above. Notes from the build, for the designer's review:

- The add control now comes after the list in the document, so the phone Save button is last in the tab order, as the order above gives it. On desktop Save is in the top bar as before.
- With one character in the box and no Enter, the list stays as "Recent" and nothing is announced.
- The box's side padding and its focus-border pixel are counted in px, because the icons beside the text do not grow with text size. At 320px wide with 200% text about nine characters fit. Nothing scrolls sideways.
- Once "Searching…" is showing, it stays until a reply for the newest query settles (results, no matches or the error). It does not go back to the old count while typing goes on. Rows stay as they are and nothing extra is announced.
- That "Try again" puts focus in the box is tested on the function the button calls. The wiring of that function to the real button is checked by hand only; automated page tests are USE-35.
- With the fake embedding model, a word can come back as "Similar in meaning" for an unrelated item by chance. That is the stand-in model, not the screen.
- Looked at in Chrome against a production build, dark theme: box empty, results with each reason line, best 50, no matches, error and "Try again", clearing by the button, Escape, the wordmark and "/", desktop width, 390px and 320px wide in a frame, 200% text. Not seen in a browser, covered by render tests only: "Searching…", signed out, the out-of-date notice over a search, the light theme, a real phone keyboard, a screen reader.

## Accessibility checks

- Text contrast is at least 4.5 to 1 for every pair in the colour table, in both themes.
- Field and outlined button borders are at least 3 to 1 against the page.
- Every control is at least 44px tall and wide. The smallest are the 44px text buttons and the close button.
- At 200% text size: fields, buttons and rows grow taller and thumbnails keep their size. "Try again" drops below the text when the row is narrower than 320px. Buttons never clip their label, and a field never clips the height of its text.
- Screen readers: each row reads kind, title, status, then time. The countdown button announces only when it becomes available. Errors are announced when they appear.
- The disabled "Send a new code" label uses `muted`, not a lighter grey.
- A field in error still shows focus: the `danger` border stays and the `accent` outline is added.
- Search announces each settled result once through a polite status region: the number of matches, "No matches", or the failure. It never announces while typing and never reads the query back.
- Content that is being replaced stays readable at full contrast until its replacement arrives; waiting is said in words ("Searching…"), not by dimming.

## Stitch drift

Differences between the renders and this specification. Build to the specification.

- Background renders as `#FCF9F4`; it is `#FAF7F2`.
- Pending status text renders red-brown; it is `pending`.
- Error text renders a brighter red; it is `danger`.
- The email placeholder and the disabled "Send a new code" label render lighter than `muted`.
- The add sheet renders with empty space under the Save button; the sheet fits its content.
- The add sheet's dimmed background shows an invented list with thumbnails on the left. Ignore it.
- "Search - Results" labels the list "3 results"; the text is "3 matches".
- "Search - No matches" has an image icon and older wording in its second paragraph, and reads "does not correct typing mistakes". There is no icon, and the copy table under Search is the text.
- "Search - Best 50" draws metadata and the reason line lighter than `muted`.
- On the search screens hairlines render grey-green and run edge to edge under the section label, as on the settings screens. Both follow home.
- "Search - Results" shows the box focused with a typing cursor while a keyboard is absent; on a phone the keyboard would cover the lower half.

## Directions considered

Three looks were shown on the same home screen before Quiet Paper was taken.

| Direction | Idea | Type | Radius | Accent | Why not |
|---|---|---|---|---|---|
| Quiet Paper | A well-kept notebook: flat ruled rows, serif titles | Newsreader, Geist | 6px | `#2F5D50` | Chosen |
| Workbench | A precise index: dense rows, monospaced metadata | Geist, Geist Mono | 8px | `#2F4FD8` | Reads like a developer tool. About 30% less height per item, which can be borrowed later as a compact list |
| Soft Shelf | Rounded tiles on a tinted background | Geist | 16px | `#B4471F` | Lowest density, least contrast headroom, looks like many card-based apps |

## Not designed yet

- Item detail, settings, capture tokens, Android share and install, import.
- Search filters, dates, history and suggestions. Returning from results to the list with the back button.
- The offline state and live updates when an item becomes ready.
- Dark theme renders and desktop renders. Both are specified in words above. Home is built for both and has been looked at in a browser; neither has a Stitch render to compare with.

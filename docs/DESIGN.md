# Tuckaway design

Status: 5 December 2026. Three visual directions exist for the owner to choose from. No final design system exists yet.

**Chosen direction: pending owner decision.** The designer recommends Quiet Paper (see [Recommendation](#recommendation)).

## Stitch project

Designs are made in Google Stitch. Stitch output is a reference for layout and style. The app is built with the project's own components and Tailwind theme, using the tokens in this file.

| | |
|---|---|
| Project | Tuckaway |
| Project id | `8161054487235058509` |
| Open | https://stitch.withgoogle.com/projects/8161054487235058509 |

Each direction is shown on the same screen: the mobile home screen, with one search box and five recently saved items. The items are a link with a thumbnail, a screenshot, a plain note, a link still being processed, and a link with a long title and no thumbnail.

| Direction | Screen title in Stitch | Screen id | Design system asset |
|---|---|---|---|
| Quiet Paper | Tuckaway Home | `670ded29c8694636885eba62bf606805` | `assets/fbe5982c3dd2450caaac5a2e03c44165` |
| Workbench | Tuckaway Home (Workbench) | `20306c51f3a14d888a72f645780cf04e` | `assets/59383d57306c4a73b4570f995acf67a2` |
| Soft Shelf | Tuckaway — Soft Shelf | `53b77819502b4464bbcd8a766e938571` | `assets/edd22c08c23f423da0c38ce0c8e4d248` |

Notes on the Stitch project:

- The three design system assets were created by Stitch automatically, one per direction. None of them is the final design system.
- Two duplicate screens exist because of connector timeouts during generation: `50c904885d154b1e98f227ece0d3adbd` (Workbench) and `5c87a3d7b1d742289d750e8b03529df2` (Soft Shelf). They show the same designs and can be deleted in Stitch.
- The hex values in this file are the specification. Stitch drifted from them in places, listed under each direction.

## What every direction shares

These hold whichever look is chosen.

- **Layout:** one search field at the top, then the recent items, then one "Save" button at the bottom right within thumb reach. No tab bar, no feed features.
- **Fonts:** self-hosted through `next/font` at build time. Nothing is loaded from another site at run time.
- **Status:** always shown with words and an icon, never by colour alone.
- **Thumbnails:** every thumbnail has a placeholder, because images load through short-lived links.
- **Pending items:** appear at once with the raw link as the title, and fill in later.
- **Touch targets:** at least 44px.
- **Contrast:** every text pair listed below is at least 4.5 to 1. Ratios are computed from the specified hex values, not measured on the Stitch render.

Copy used on the screen:

| Place | Text |
|---|---|
| Search placeholder | Search everything you've saved |
| Section label | Recent (Soft Shelf: Recently saved) |
| Pending item status | Reading this page… |
| Save button | Save |
| Padlock button label | Privacy |

## Direction 1: Quiet Paper

A well-kept paper notebook: flat ruled rows, serif titles, warm paper colours.

| Token | Light | Dark (proposed, not rendered) |
|---|---|---|
| Background | `#FAF7F2` | `#1A1714` |
| Surface (search field) | `#FFFFFF` | `#24201C` |
| Thumbnail placeholder | `#F1ECE3` | `#24201C` |
| Text | `#1F1B16` (16.0) | `#EFE9E0` (14.8) |
| Secondary text | `#6B6257` (5.6) | `#A99F92` (6.9) |
| Divider | `#E4DDD1` | `#3A342D` |
| Input border | `#8C8275` | `#8C8275` |
| Accent | `#2F5D50`, white text on it (7.5) | `#8FC7B4`, `#12241E` text on it (8.5) |
| Pending status text | `#7A4F00` (6.7) | `#A99F92` |

Numbers in brackets are contrast ratios against the background.

- **Type:** Newsreader for item titles (17px, weight 500, line height 1.3) and the wordmark (18px). Geist for everything else: search 16px, metadata 13px, section label 12px uppercase with 0.06em letter spacing.
- **Shape:** 6px radius on the search field, thumbnails and buttons. No cards and no shadows.
- **List:** flat rows with a 1px divider, 16px side margins, 14px vertical padding, rows at least 64px tall. Thumbnail 56px on the right, so titles share one left edge. Long titles wrap to two lines, then truncate.
- **Cost:** one extra self-hosted font, Newsreader. A system serif stack is the fallback if the owner wants no new font.
- **Stitch drift:** the pending status text rendered as a dark red-brown, not `#7A4F00`. The background rendered as `#FCF9F4`.

## Direction 2: Workbench

A precise index: dense rows, monospaced metadata, no decoration.

| Token | Light | Dark (proposed, not rendered) |
|---|---|---|
| Background | `#FFFFFF` | `#0E1012` |
| Surface (search field, placeholders) | `#F4F5F7` | `#181B1F` |
| Text | `#14171A` (18.0) | `#E8EBEE` (15.9) |
| Secondary text | `#5C6570` (5.9) | `#9AA3AD` (7.5) |
| Divider | `#E1E4E8` | `#2A2F35` |
| Input border | `#7C8590` | `#7C8590` |
| Accent | `#2F4FD8`, white text on it (6.5) | `#8FA4FF`, `#0B1445` text on it (7.4) |

- **Type:** Geist for titles (15px, weight 600) and search (16px). Geist Mono for metadata (12px) and section labels (11px uppercase, 0.08em letter spacing). Both fonts are already in the app.
- **Shape:** 8px radius on the search field and buttons, 4px on thumbnails. No cards and no shadows.
- **List:** compact rows with a 1px divider, 16px side margins, 10px vertical padding, rows at least 56px tall. Thumbnail 40px on the left. Every row has a thumbnail slot; notes and items without an image show an icon in it. Metadata starts with a type label: LINK, SCREENSHOT or NOTE. Long titles truncate to one line.
- **No title bar:** the search field is the first thing on the screen, with the Privacy button beside it.
- **Cost:** none. Metadata at 12px is the smallest text of the three directions and needs care at larger text sizes.
- **Stitch drift:** none worth noting.

## Direction 3: Soft Shelf

Friendly rounded tiles resting on a tinted background.

| Token | Light | Dark (proposed, not rendered) |
|---|---|---|
| Background | `#EEF1EC` | `#141815` |
| Tile and search field surface | `#FFFFFF` | `#1F2521` |
| Thumbnail placeholder | `#E3E8E1` | `#141815` |
| Text | `#1B211D` (16.4 on a tile) | `#E9EEE9` (13.3) |
| Secondary text | `#5A655E` (6.1 on a tile, 5.3 on the background) | `#A3AEA6` (6.8) |
| Input border | `#7A857D` | `#7A857D` |
| Accent | `#B4471F`, white text on it (5.4) | `#F0A07E`, `#3A1505` text on it (7.8) |

- **Type:** Geist only. Titles 16px weight 600, search 16px, metadata 13px weight 500, section label 13px weight 600 in sentence case.
- **Shape:** the search field is a full pill. Each item is a white tile with 16px radius, 12px padding, an 8px gap and a very soft shadow. Thumbnails have 12px radius. The Save button is a pill.
- **List:** tiles at least 72px tall, thumbnail 64px on the left. Notes have no thumbnail and use the full tile width. Long titles wrap to two lines, then truncate.
- **Cost:** the lowest density of the three. The terracotta accent has the least contrast headroom (5.4 on white, 4.8 on the background).
- **Stitch drift:** the background rendered as a pale mint green, not the specified sage grey `#EEF1EC`, and secondary text rendered brown. The raw link on the pending item was cut to one line.

## Comparison

| | Quiet Paper | Workbench | Soft Shelf |
|---|---|---|---|
| Height of the five sample items | about 455px | about 325px | about 475px |
| Fonts to add | Newsreader | none | none |
| Feels like | a notebook | a tool | a consumer app |
| Dark theme difficulty | low | low | medium, tiles and shadow need rethinking |

## Recommendation

Quiet Paper.

- **It is the calmest of the three.** Flat rows and serif titles make saved items read as things you kept, not as posts or as records in a tool.
- **It is the most distinct.** Workbench looks like many developer tools, and Soft Shelf looks like many card-based consumer apps. Quiet Paper looks like Tuckaway.
- **It handles mixed items best.** With the thumbnail on the right, a note with no image and a link with one share the same left edge, so the list stays easy to scan.
- **Its accent has the most contrast headroom,** which leaves room for the dark theme and for larger text.

What it costs: one extra self-hosted font, and about 40% more height per item than Workbench. If the library gets large, Workbench's row density can be borrowed as a compact list option without changing the look.

Workbench is the better choice if the owner cares most about items per screen and adding no font.

## Not designed yet

- The final design system and component list. They follow the owner's choice.
- Dark theme renders. The dark values above are proposals with computed contrast.
- Every other screen and state: empty, loading, error, offline, failed with retry, search results, capture, item detail, settings.
- Desktop width.
- Focus styles and the reduced-motion version of the pending spinner.

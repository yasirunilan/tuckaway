# Logo sources (USE-73)

The SVG sources of Tuckaway's logo, **D1, Label holder**, chosen by the owner on 9 December 2026. How to use it, its clear space, sizes, colours and what not to do are in `docs/DESIGN.md`, "Logo (USE-73)".

Every file is plain paths on a 48-unit grid, with no fonts, scripts, styles or links: the wordmark is Newsreader Medium (SIL Open Font License) converted to outlines.

| File | What it is | Used for |
|---|---|---|
| `mark.svg`, `mark-dark.svg`, `mark-mono.svg` | The mark alone, cropped to its edges, in `#2F5D50`, `#8FC7B4` (dark backgrounds) and `#1F1B16` (one colour) | Documents and inline use |
| `icon.svg` | The rounded tile (radius 10.5 of 48) in `#2F5D50` with the mark in `#FAF7F2` | `public/icons/icon-192.png`, `icon-512.png` and `src/app/favicon.ico` (16, 32, 48) |
| `icon-mono.svg` | The tile in one colour, the mark cut out | One-colour uses of the icon |
| `icon-square.svg` | The same artwork, full bleed, no rounding | `src/app/apple-icon.png` (180); the Play Store icon and the 1024 px master |
| `icon-maskable.svg` | Full bleed, the mark at 90% about the centre, inside Android's 40% safe circle | `public/icons/icon-maskable-512.png` |
| `icon-monochrome.svg` | The mark alone at 90%, on transparent. Android reads only its alpha | `public/icons/icon-monochrome-512.png` |
| `lockup-light.svg`, `lockup-dark.svg`, `lockup-mono.svg` | The mark and "Tuckaway", ratio 5.60 : 1 | The landing site's header, documents |
| `feature-graphic.svg` | 1024 × 500, the lockup and "Save it now, find it later." on `#FAF7F2` | The Play Store feature graphic |
| `social-preview.svg` | 1200 × 630, the same composition | The landing site's Open Graph image |

The designer rendered the PNG and `.ico` exports from these files with librsvg. No script in this repository draws them, and none needs an image library. `src/app/icons.test.ts` checks each exported icon's name, pixel size and opacity. To change the logo, change the SVG here, render the exports again at the same names and sizes, and run that test.

The Play Store icon, the feature graphic, the 1024 px master and the social preview are not shipped with the app: they are uploaded in Play Console or used by the landing site.

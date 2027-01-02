# Font Viewer — board notes

## Purpose

Read-only, offline viewer for `.ttf`, `.otf`, `.woff` and `.woff2` files, a simple custom editor with no permissions at all.
It shows a text in the font, every glyph with its characters, how much of each Unicode block the font has, and its names.
Font collections (`.ttc`) aren't supported.

## Files

| File | Role |
|---|---|
| `index.html` / `style.css` | The page, and the look of preview, cells and names with their values. |
| `app.js` | Translates the page, then starts `src/viewer.js`. |
| `src/viewer.js` | Opens the file, switches between Preview and Glyphs, shows messages in place of both. |
| `src/font.js` | Reads the file: checks, WOFF2, names, characters of each glyph, Unicode blocks. |
| `src/preview.js` | Sample text, size, and the information about the font. |
| `src/glyphs.js` | The blocks, the grid of glyphs, search, and the details of the selected glyph. |
| `src/elements.js`, `src/i18n.js` | Rows with values and copy buttons; texts. Keys `kit.…` in `lang/` replace texts of the kit. |
| `lib/ui-kit/` | A copy of the kit's core and its render-grid. Never change a file in it; `VERSION.txt` has the address of its documentation. |
| `lib/opentype/` | opentype.js 2.0.0, MIT, unmodified: tables, names, outlines. |
| `lib/woff-lib/` | Decoder for WOFF2, unmodified; loaded only for such a file. wawoff2 doesn't run under the CSP of a board. |
| `lib/unicode/blocks.js` | The blocks of Unicode 17.0, sorted: `[first, last, name]`. |

## Why it is as it is

- **Two readers of one file.** The browser draws the preview (`FontFace` with the original bytes, also colours, ligatures, hinting),
  opentype.js gives the glyphs, also those that no character leads to. The family in CSS is a random name, because a font with the real name may be installed.
- **`COLR` and `CPAL` are hidden from opentype.js** (`withoutColours`): it reads the number of colours as a signed number and fails with
  "Invalid array length" on Segoe UI Emoji. The grid shows outlines only, so nothing is missed. Don't patch the library instead.
- **What the font doesn't have** is drawn by the browser in another font. It is paler in the preview and named above it: otherwise one judges the wrong font.
- **A font of symbols** has nothing of the usual sample text; then the first signs of its largest block are shown.
- **All glyphs are drawn in the same size on the same baseline**, so that they can be compared. Only one that is larger than a line gets smaller.
  They are SVG paths with `currentColor`, which follow a change of the theme by themselves.
- **"All glyphs" goes by glyph number, a block by code point.** A glyph with several characters is in a block once for each of them.
- **The grid** is the kit's `RenderGrid`: only the cells in view are in the page. Selection and keys are in `src/glyphs.js`. The part that scrolls
  has the focus, because a click gives it there. A width in percent has to come from a function.
- At first the first glyph with a character and an outline is selected; those before it are mostly empty.
- Names: the typographic family and style (`preferredFamily`) come first, since the older ones put the weight into the family. English if it is there.
- Sample text, size and the widths of the panels are in `persephone.storage` and so are the same in the next font. An empty sample means the standard text.
- At most 64 MiB, also unpacked. What comes from the file is only ever set as text.

## Check

Open a TTF, an OTF, a WOFF and a WOFF2, a font of symbols (Wingdings), one with colours (Segoe UI Emoji), a large one (SimSun-ExtB, 60,000 glyphs), and a
damaged file. Persephone's UI tests: `published-boards/file-inspectors/font-viewer`, with `KaTeX_Main-Regular.ttf`, which is also in `screenshot.png`
(1120×700, view Glyphs).

For the bridge, CSP and permissions see Persephone's `persephone://guides/boards`.

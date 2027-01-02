# BT-144: Font Viewer — rebuilt with persephone-ui-kit

**Board:** `font-viewer` 2.0.0

## Goal

The board gets the look and the components of persephone-ui-kit, as the eighth of the boards that move one after the other.

## What changes

- New page: `index.html`, `app.js`, `style.css` and the modules in `src/`; `lib/ui-kit/` (kit commit ff21944, core) replaces `board-base.css`.
- Two views, Preview and Glyphs, instead of one long page. All glyphs in one grid that draws only what is in view, by Unicode block, with search and details.
- Repaired: fonts with more than 32,767 colours (Segoe UI Emoji) didn't open.
- `"ownPanels": true`, version 2.0.0. `minAppVersion` and `minBridgeVersion` stay. The three libraries are unchanged.

What the user gets: `WHATS-NEW.md` of the board. Why the page is as it is: its `CLAUDE.md`.

## Checked

In a separate Persephone profile: TTF, WOFF, WOFF2, and an OTF made for the test; fonts of Windows with up to 64,883 glyphs (open in about 0.3 to 0.7 s), symbols, emoji, a variable font; names that are missing or
very long, with HTML in them; a cut, an empty and two other files; search, keys, copying (with a stand-in, also failing); resizing; dark and light, 440 px, Ukrainian.
opentype.js reads all 325 `.ttf` files of this Windows, with Segoe UI Emoji only after the repair.

## Open

- [x] UI tests of the board in Persephone: 3 passed, 0 skipped (one of them rewritten)
- [x] Review by the user
- [ ] Not tried: VS Code

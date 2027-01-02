# BT-143: DrawIO Viewer — rebuilt with persephone-ui-kit

**Board:** `drawio-viewer` 2.0.0

## Goal

The board gets the look and the components of persephone-ui-kit, as the seventh of the boards that move one after the other.

## What changes

- New page: `index.html`, `app.js`, `style.css` and the modules in `src/`; `lib/ui-kit/` (kit commit ff21944, core and advanced) replaces `board-base.css`.
- A page is drawn with draw.io's own export (`Graph.getSvg`) instead of its live viewer, and shown in the kit's image viewport. Tabs are below the diagram.
- `lib/dompurify` is gone: draw.io cleans every label itself, and its library has replaced this copy on the page already.
- Repaired: shapes with properties (`<object>`) were missing in files that aren't compressed, and with them the arrows to them.
- The page of the file stays when the user comes back from the text editor; zoom and place stay when the content changes.
- The agent model keeps its members. `getView()` has `isFitted` instead of `fitZoom`; labels that lie on an arrow are a part of it.
- `"ownPanels": true`, version 2.0.0. `minAppVersion` and `minBridgeVersion` stay.

What the user gets: `WHATS-NEW.md` of the board. Why the page is as it is: its `CLAUDE.md`.

## Checked

In a separate Persephone profile, with invented diagrams: compressed and plain pages, 14 pages, 2,000 shapes, 8,700 px wide, hidden layer, collapsed and nested containers, a turned
shape, placeholders, an animated arrow, a background, a page with a formula; an empty file, an empty page, a damaged page, broken XML, another file, only an `<mxGraphModel>`, no file;
labels with scripts in nine places; tabs, keys, wheel, dragging, copying, saving as SVG and PNG, a failed and a cancelled save (clipboard and dialog with stand-ins), the Drawing editor; the way to the
text editor and back with changed, broken and repaired XML; all members of the model; dark and light, 440 px, Ukrainian.

## Open

- [x] UI tests of the board in Persephone: 4 passed, 0 skipped (one of them new)
- [x] Review by the user
- [ ] Not tried: VS Code, the real save dialog

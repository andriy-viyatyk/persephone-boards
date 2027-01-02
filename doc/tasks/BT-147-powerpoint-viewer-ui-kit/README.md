# BT-147: PowerPoint Viewer — rebuilt with persephone-ui-kit

**Board:** `powerpoint-viewer` 2.0.0

## Goal

The board gets the look and the components of persephone-ui-kit, as the thirteenth of the boards that move one after the other.

## What changes

- New page: `index.html`, `app.js`, `style.css` and the modules in `src/`; `lib/ui-kit/` (kit commit ff21944, core and advanced) replaces `board-base.css`. DOMPurify and the second JSZip are gone.
- A list with pictures of the slides, speaker notes below the slide, find, zoom.
- `scripts/pptx-preview.mjs` makes the changed library from the file of npm, so the changes can be read and repeated. They repair order of slides, fonts, sizes, bullets, placeholders,
  turned pictures and texts, and call `src/hooks.js` where more is needed. Charts get their options from `src/chart.js`.
- The clean-up of finished slides is gone. It removed the attributes of all drawings, and with them every shape. The library sets texts as texts now.
- `"ownPanels": true`, version 2.0.0. `minAppVersion` and `minBridgeVersion` stay.

What the user gets: `WHATS-NEW.md` of the board. Why things are as they are: its `CLAUDE.md`.

## Checked

In a separate Persephone profile, without errors in the console:

- Invented decks: 16:9, 4:3 and upright, slides in another order than their files, a hidden slide, numbered lists, two contents, groups, turned texts and pictures, joined cells, ten kinds of
  charts, 300 slides, a picture that is none, a damaged slide, damaged, cut and empty files, a deck in a `.zip`.
- The six decks that Microsoft ships with Office as templates.
- Keys, list, scrolling, zoom, find, notes, reload, sizes remembered, the slide after a restart of the page; dark and light, 404 and 700 px, Ukrainian; all methods of the agent's model.

## Open

- [x] UI tests of the board in Persephone: 5 passed, 0 skipped (one of them new, one changed for the new page)
- [x] Review by the user
- [ ] Not tried: VS Code; a comparison with the picture that PowerPoint itself draws

# BT-139: Audio Player — rebuilt with persephone-ui-kit

**Board:** `audio-player` 2.0.0

## Goal

The board gets the look and the components of persephone-ui-kit, as the third of the boards that move one after the other. The user wants
three things to stay as they are: the control panel at the bottom, the buttons that change the animation, and the see-through list of
tracks over it.

## What changes

- New page: `index.html`, `app.js`, `style.css` and the modules in `src/`; `lib/ui-kit/` (kit commit ff21944, core and advanced) replaces
  `board-base.css`. The player itself isn't changed: decks, the other effects, equalizer, catalog store, metadata, queue, AiVision model.
- The panel at the left is one tree instead of an accordion. The dialogs, the popover with the audio effects, the menu of a track and the
  progress of an import are those of the kit.
- The rows of the track list are drawn by the kit's list, in the look that they had. Dragging a track to the tree is the kit's too.
- `"ownPanels": true`, version 2.0.0. `minAppVersion` and `minBridgeVersion` stay.
- Removed at the wish of the user: the effect Instruments, a 3D ocean in WebGL (`effects/instruments.js`, `effects/ocean-gl.js`, `hpss.js`, its button
  and its text in `lang/`). `visualizer.js` shows Bars when the saved effect doesn't exist.
- Repaired on the way: the length of a track after a change without a gap, the playing list after a reload, Play in a list without a start.

What the user gets: `WHATS-NEW.md` of the board. Why the page is as it is: its `CLAUDE.md`.

## Checked

In a separate Persephone profile, with invented tracks: tree, its search and keys, playing, gapless change, edit, rating, tags, menu, remove,
delete, drop on tag, category and folder (also the playing track, and a name that is taken), toolbar search, catalog dialog, import from a folder,
playlist, empty catalog, 5,000 tracks, a page for one file and its Next, model of the agent, reload, dark and light, 560 px, Ukrainian.

## Open

- [x] UI tests of the board in Persephone: 5 passed, 0 skipped (one of them new)
- [x] Review by the user
- [ ] Not tried: dragging with a real mouse (only with made events), VS Code

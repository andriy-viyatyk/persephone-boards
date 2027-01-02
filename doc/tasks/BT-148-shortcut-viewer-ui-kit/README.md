# BT-148: Shortcut Viewer — rebuilt with persephone-ui-kit

**Board:** `shortcut-viewer` 2.0.0

## Goal

The board gets the look and the components of persephone-ui-kit, as the fourteenth of the boards that move one after the other.

## What changes

- New page: `index.html`, `app.js`, `style.css` and the modules in `src/`; `lib/ui-kit/` (kit commit ff21944, core) replaces `board-base.css`.
- A warning for arguments that Windows doesn't show completely, signs for characters that nobody sees, colours of a console window, data after the end.
- `lnk-parser.js`: long names of older Windows versions, code pages, network items, items of the Control Panel, of apps and of the user's folder, names of properties,
  network providers and folders, damaged item lists.
- `"ownPanels": true`, version 2.0.0. `minAppVersion` and `minBridgeVersion` stay.

What the user gets: `WHATS-NEW.md` of the board. Why things are as they are: its `CLAUDE.md`.

## Checked

- 483 shortcuts of a computer against Windows itself (`IShellLinkW`): target, arguments, folder, key, window and item path are the same; only comments that Windows reads from a resource differ.
  All of them go through the page's code without an error.
- In a separate Persephone profile, without errors in the console: 20 invented shortcuts (three old versions, Cyrillic code page, network, console, Control Panel, installer, web, hidden command,
  40 folders with 30,000 characters of arguments, damaged, cut and empty files); copy, reload, dark and light, 404 and 700 px, Ukrainian.

## Open

- [x] UI tests of the board in Persephone: 4 new ones, 4 passed, 0 skipped
- [x] Review by the user
- [ ] Not tried: VS Code; a real shortcut with console data

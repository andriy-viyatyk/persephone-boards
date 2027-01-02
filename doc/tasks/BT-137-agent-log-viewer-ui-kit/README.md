# BT-137: Agent Log Viewer — rebuilt with persephone-ui-kit

**Board:** `agent-log-viewer` 2.0.0

## Goal

The board gets the look and the components of persephone-ui-kit, as Agent Chat (BT-133) and Excel Viewer (BT-134) before. It is the first
of the other boards, which move one after the other.

## What changes

- `index.html`, `app.js`, `style.css` and the new modules in `src/` replace the old page; `lib/ui-kit/` (kit commit ff21944) replaces
  `board-base.css`, marked and DOMPurify.
- The log reader, `scripts/`, stays as it is, with its cache and its recent sources.
- `"ownPanels": true`, version 2.0.0. `minAppVersion` and `minBridgeVersion` stay.
- All texts are in `lang/`, also those that were only English in the code.
- Persephone's UI test of the board has the new selectors.

What the user gets: `WHATS-NEW.md` of the board. Why the page is as it is: its `CLAUDE.md`.

## Checked

Invented logs in a separate Persephone profile: a folder with 300 sessions, a session with 400 turns, one turn with 1,600 parts (0.7 s), a log
that is no log, a subagent and the way back, a log that grows, filters, groups, both searches, find, errors only, keys, scrolling
upwards, prices, dark and light, 470 px, Ukrainian.

## Open

- [x] UI test of the board in Persephone
- [x] Review by the user
- [ ] Not tried: the dialogs for files and folders, VS Code

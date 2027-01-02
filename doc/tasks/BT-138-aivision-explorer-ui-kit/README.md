# BT-138: AiVision Explorer — rebuilt with persephone-ui-kit

**Board:** `aivision-explorer` 2.0.0

## Goal

The board gets the look and the components of persephone-ui-kit. It is the second of the boards that move one after the other, after
`agent-log-viewer` (BT-137).

## What changes

- New page: `index.html`, `app.js`, `style.css` and the modules in `src/`; `lib/ui-kit/` (kit commit ff21944, only its core) replaces `board-base.css`.
- Search and events stand beside the tree instead of in tabs that two nodes of the tree open. A member is opened from the list of members
  instead of having its controls and a dialog with the result there.
- The hint follows today's `buildHint` of ai-vision, which the old page didn't any more.
- `"ownPanels": true`, version 2.0.0. `minAppVersion` and `minBridgeVersion` stay.
- All texts are in `lang/`, also those that were only English in the code.
- Persephone's UI test of the board is rewritten for the new page.

What the user gets: `WHATS-NEW.md` of the board. Why the page is as it is: its `CLAUDE.md`.

## Checked

In a separate Persephone profile: tree, `$help`, values, members and their search, back and forward, help search, events, invoke, wrong JSON,
assign, a caution that is cancelled, a child without descriptor, refresh, an answer that comes late, a large value, keys, dark and light, 470 px,
Ukrainian. The hints of 17 nodes were compared with those of an agent: 15 are the same, the other two differ as `CLAUDE.md` says.

## Open

- [x] UI tests of the board in Persephone: 7 passed, 0 skipped
- [x] Review by the user
- [ ] Not tried: VS Code

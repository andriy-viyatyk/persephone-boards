# BT-142: Agent Chess — rebuilt with persephone-ui-kit

**Board:** `chess` 2.0.0

## Goal

The board gets the look and the components of persephone-ui-kit, as the sixth of the boards that move one after the other.

## What changes

- New page: `index.html`, `app.js`, `style.css` and the modules in `src/`; `lib/ui-kit/` (kit commit ff21944, core) replaces `board-base.css`.
- `app.js` is split: the game, its storage, the chessboard, the side panels and the agent's model. chess.js and the pieces stay.
- The members of the agent's model stay. Two things differ: `waitForTurn()` also returns what was written while nobody waited, and of the named
  elements `new-white` and `new-black` are now `new-game`; `copy-pgn` and `flip` are new.
- "New game" is a menu with the two colours. Until an agent has come, the page says so and shows a message to copy.
- `"ownPanels": true`, version 2.0.0. `minAppVersion` and `minBridgeVersion` stay. Kept games of 1.x open.

What the user gets: `WHATS-NEW.md` of the board. Why the page is as it is: its `CLAUDE.md`.

## Checked

In a separate Persephone profile: moves by click and by drag, a drop on a wrong square, promotion with Escape and with a knight, check, checkmate,
repetition, resignation of both sides, take back of all of them, arrows, flip, chat, `waitForTurn()` with a move, a message and a timeout, the user side, illegal moves,
a game kept over Reload, sizes of the panels, copying with a stand-in clipboard; dark and light, 1120, 760, 560 and 430 px, also low, Ukrainian and German.
Without a page: 60 random games with take backs, kept games, damaged ones, and the storage for VS Code.

## Open

- [x] UI tests of the board in Persephone: 6 passed, 0 skipped (two of them new)
- [x] Review by the user
- [ ] Not tried: VS Code, dragging the gaps between panels with a real mouse

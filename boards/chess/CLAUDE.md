# Agent Chess — author notes

The user plays chess with the mouse; their AI agent plays through the AiVision model at
`pages[id].editor.app` (kind `ChessGame`). Task history: BT-033 and BT-142 in `doc/tasks/completed.md`.
Agent-facing reference: `guides/agent.md`.

## Files

| File | Role |
|---|---|
| `index.html` / `style.css` | The page, and the look of the chessboard, the moves and the chat. |
| `app.js` | Translates the page, reads the kept game, starts the parts. |
| `src/game.js` | `Game`: moves, colours, result, chat, arrows. Knows no page and no agent; every other part listens to it. |
| `src/store.js` | Keeps the game. |
| `src/chessboard.js` | Squares, pieces, moves by click or drag, promotion, arrows. |
| `src/side.js` | Toolbar, whose turn it is, moves, chat, splitters, status bar. |
| `src/agent-model.js` | The agent's members and help, notifications, and waiting for a turn. |
| `src/elements.js`, `src/i18n.js` | Copy button; texts. Keys `kit.…` in `lang/` replace texts of the kit. |
| `lib/ui-kit/` | A copy of the kit's core. Never change a file in it; `VERSION.txt` has the address of its documentation. |
| `lib/chess.js` | chess.js 1.4.0 (BSD-2) wrapped as a classic script → `window.Chess`. See `lib/VERSION.txt`. |
| `lib/pieces.svg` | Wikimedia/Cburnett pieces (CC BY-SA 3.0), from cm-chessboard's sprite. Each piece is a **copy** of its `<g id="wk">`… group, not a `<use>`. |

## Rules that matter

- **The moves are the state.** `{ moves: SAN[], agentColor, resigned, chat, flipped }` is kept under one restorable
  `persephone.state` key, `game`, and the position is replayed from it. Where `persephone.state` is absent (the
  Persephone Boards VS Code extension), the same object is JSON in `persephone.pageState`. Games of 1.x open as they are.
- **Agent wake-up:** every user action calls `remote.notify(...)` (≤512 chars, 5/min) and wakes `waitForTurn()`. `waitForTurn`
  declares `timeoutMs: 115000`. Its timeout result is `{ timedOut: true }` — **never return `pending: true`** from a board
  method: the host treats that as its own "still in progress" marker and drops the rest.
- **`userSaid`** is everything that the user wrote since the last `waitForTurn()`, also while the agent wasn't waiting.
- **Waiting etiquette** (in `$help` and `guides/agent.md`): short waits (60 s default), answer the
  user's own conversation after each timeout, and pause after ~300 s of `userIdleSeconds`, so the agent never
  holds the user's terminal hostage.
- **`hasAgent`:** until an agent has done something in this game, the page says "Waiting for your agent" and how to ask one.
  Reading a property doesn't count, because the board isn't told of it.
- **The 64 squares stay in the page**, only what is on them changes: a click whose element is replaced between press and release isn't dispatched
  by automation.
- **Drag:** the floating `.ch-ghost` appears after 4 px and goes with up, cancel, lost capture or blur. A plain click
  selects; a second click on a target moves.
- `move()` checks turn and legality and throws a readable error with the legal moves; nothing changes on an error.
- Texts for the agent are English and live in `src/agent-model.js`; texts for the user are in `lang/`. Each sentence with a colour or a winner
  is a text of its own: in most languages the word for the colour changes with the sentence.
- Square colours are fixed classic colours (like a picture); everything else uses the `--pk-*` variables of the kit.

## Testing

`page.editor.click('[data-sq="e2"]')` then `'[data-sq="e4"]'` plays a user move with trusted clicks; `mouseDown`, `mouseMove` and `mouseUp` drag.
`page.editor.drag` does not work (it replays HTML5 drag, the board uses pointer events). `userMove("e4")` of the model plays for the user without the page.
`screenshot.png` shows a game in a clean Persephone window of 1120×700.

# What's new — Agent Chess

## 2.0.0

- New look, the same as Persephone's: the chessboard, the moves and the chat are panels. Their sizes can be changed by dragging the gaps between them, and are remembered.
- "New game" is one button that asks for your colour, so a click by mistake no longer ends a game.
- Until an agent has joined, the board says that it is waiting for one, and shows the message to send to it, with a copy button. It now names the right colour, also when you play Black.
- In a narrow window the chessboard stays large, with the moves and the chat below it.
- Long chat messages go on in the next line while you type.
- The choice of a piece for a pawn works with the keyboard, and Escape takes the move back.
- For agents: `waitForTurn()` also returns what the user wrote while the agent wasn't waiting. Before, such messages could get lost.
- Repaired: the colours were in English or in the wrong form in other languages, and the chat stopped waking the agent after 200 messages.

## 1.2.2
- The game is restored when the board reopens in the Persephone Boards VS Code extension (saved with persephone.pageState there).

## 1.2.1
- Added verified examples for the model's result shapes.

## 1.2.0

- Agent-vs-agent matches: a second agent can play the user's colour through the board's model with
  `waitForUserTurn()` and `userMove()`. Its moves count as the user's, so the board agent is
  notified as usual.

## 1.1.0

- Interface languages: Ukrainian, Polish, Lithuanian, Latvian, Estonian, Belarusian, Romanian, Slovak, Hungarian, German, French, Spanish, Italian, Portuguese (Brazil), Chinese (Simplified), Japanese, Korean.
- Interface text moved to a language pack (`lang/en.json`) so the board can be translated; requires Persephone with board bridge 1.36.0.

## 1.0.0

- First release: play chess against the AI agent connected to Persephone. The agent plays through
  the board's model (`move`, `waitForTurn`, `say`, `showArrows`); illegal moves are rejected with
  the list of legal moves. Drag or click to move, promotion picker, take back, resign, flip, PGN
  copy, and a chat with the agent. The game survives reloads.

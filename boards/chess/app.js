// Agent Chess: the user plays with the mouse, and their agent through pages[id].editor.app.
//
//   src/game.js         the game: moves, result, chat. Everything else listens to it
//   src/store.js        keeps the game over a restart
//   src/chessboard.js   squares and pieces, moving with the mouse, arrows, promotion
//   src/side.js         toolbar, whose turn it is, the moves, the chat
//   src/agent-model.js  what the agent sees and calls, and what it is told
//   src/elements.js, src/i18n.js
// lib/chess.js knows the rules. index.html loads it before this file.
//
// CLAUDE.md says why things are as they are.

import { translatePage } from "./src/i18n.js";

translatePage();

// After that, because it makes components of the kit, which take their texts at once.
const [{ Game }, { keepGame, readGame }, { startChessboard }, { startSide }, { exposeToAgent }] = await Promise.all([
    import("./src/game.js"), import("./src/store.js"), import("./src/chessboard.js"), import("./src/side.js"), import("./src/agent-model.js"),
]);

const game = new Game(await readGame());
keepGame(game);
await startChessboard(game);
startSide(game);
exposeToAgent(game);

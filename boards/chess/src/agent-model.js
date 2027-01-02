// The agent's side: what it reads and calls at pages[id].editor.app, and what it is told about the user. All of it is in English, like the guide.

const { Chess } = window;
const NAMES = { w: "white", b: "black" };
const DEFAULT_WAIT = 60; // seconds
const LONGEST_WAIT = 105; // the members declare 115 for the call
const IDLE = 300; // seconds without the user, after which an agent should stop waiting
const LONGEST_NOTICE = 500; // the host takes 512 characters
const LONGEST_MESSAGE = 1200;

let game;
let remote;
let lastUserAction = Date.now();
let unread = []; // what the user has written since the agent waited the last time
const waiting = new Set();

export function exposeToAgent(theGame) {
    game = theGame;
    const { aiVision } = window.persephone;
    if (!aiVision) return;
    game.listen(onChange);
    remote = aiVision.expose(modelOf(aiVision));
}

function onChange(event) {
    if (event.type === "new") unread = [];
    if (event.by === "user") {
        lastUserAction = Date.now();
        if (event.type === "message") unread.push(event.text);
        tell(noticeOf(event));
    }
    for (const check of [...waiting]) check();
}

/** Wakes an agent that isn't waiting. */
function tell(text) {
    const line = text.replace(/\s+/g, " ").trim();
    try {
        remote?.notify?.(line.length > LONGEST_NOTICE ? line.slice(0, LONGEST_NOTICE - 1) + "…" : line);
    } catch {
        // Too many in a minute, or the board isn't trusted. An agent that waits hears of it all the same.
    }
}

function noticeOf({ type, move, text }) {
    const fen = game.position.fen();
    switch (type) {
        case "move": {
            if (game.isOver) return `Chess: the user (${NAMES[move.color]}) played ${move.san}. Game over: ${endText()}. Result ${game.result}.`;
            const number = Math.ceil(game.moves.length / 2) + (move.color === "b" ? "..." : ".");
            return `Chess: the user (${NAMES[move.color]}) played ${number} ${move.san}. Your move as ${NAMES[game.agentColor]}: call move("<SAN>") on this board's .app. FEN ${fen}`;
        }
        case "new":
            return game.agentColor === "w"
                ? 'Chess: the user started a new game. You play white — make the first move with move("<SAN>") on this board\'s .app.'
                : "Chess: the user started a new game and plays white. You play black; wait for the user's first move (waitForTurn()).";
        case "takeback":
            return `Chess: the user took back a move. It is now ${game.isAgentTurn ? "your" : "the user's"} turn. FEN ${fen}`;
        case "resign":
            return `Chess: the user resigned. You won (${game.result}).`;
        case "message":
            return `Chess chat — the user says: "${text}". Reply with say("…") on this board's .app.`;
    }
}

function endText() {
    const { status, winner } = game;
    if (!winner) return `Draw (${status})`;
    const won = winner === "agent" ? "you won" : "the user won";
    return status === "checkmate" ? `Checkmate — ${won}` : `${winner === "agent" ? "The user" : "You"} resigned — ${won}`;
}

// ---- What the members return ----

function snapshot() {
    const { position, lastMove } = game;
    return {
        kind: "ChessGame",
        status: game.status,
        result: game.result,
        turn: NAMES[game.turn],
        agentColor: NAMES[game.agentColor],
        isAgentTurn: game.isAgentTurn,
        inCheck: position.inCheck(),
        moveNumber: Math.floor(game.moves.length / 2) + 1,
        lastMove: lastMove && describe(lastMove),
        fen: position.fen(),
        legalMoves: legalMoves(),
    };
}

const userSnapshot = () => ({ ...snapshot(), isUserTurn: game.isUserTurn, userColor: NAMES[game.userColor] });

const describe = ({ from, to, san, color }) => ({ from, to, san, color: NAMES[color], by: color === game.agentColor ? "agent" : "user" });

const legalMoves = () => (game.isOver ? [] : game.position.moves());

const idleSeconds = () => Math.round((Date.now() - lastUserAction) / 1000);

// ---- Moves ----

/** SAN stays a text; "g8f6", "g8-f6" and "e7e8=q" become squares. */
function readMove(input, member) {
    const text = String(input ?? "").trim();
    if (!text) throw new Error(`${member} needs a move in SAN ("Nf6", "exd5", "O-O", "e8=Q") or from-to form ("g8f6").`);
    const squares = /^([a-h][1-8])\s*[-x]?\s*([a-h][1-8])\s*=?\s*([qrbnQRBN])?$/.exec(text); // not "B1c3", which is SAN
    return squares ? { from: squares[1], to: squares[2], promotion: squares[3]?.toLowerCase() } : text.replace(/[!?]+$/, "");
}

function play(input, member, by) {
    const move = readMove(input, member);
    const color = game.turn;
    try {
        return game.play(move, by, { slides: true }).san;
    } catch {
        throw new Error(`Illegal move "${input}" for ${NAMES[color]} in this position. Nothing changed. Legal moves: ${legalMoves().join(", ")}. FEN ${game.position.fen()}`);
    }
}

function agentMove(input) {
    game.agentHasCome();
    if (game.isOver) throw new Error(`The game is over (${endText()}, ${game.result}). Start another with newGame("black") or newGame("white").`);
    if (!game.isAgentTurn) {
        throw new Error(`It is not your turn: the user (${NAMES[game.userColor]}) is to move. Call waitForTurn() and move when it returns isAgentTurn: true.`);
    }
    const played = play(input, "move", "agent");
    return { ...snapshot(), played, ...(game.isOver && { gameOver: endText() }) };
}

/** A second agent plays for the user: everything happens as if the user had moved. */
function userMove(input) {
    if (game.isOver) throw new Error(`The game is over (${game.result}, ${game.status}).`);
    if (!game.isUserTurn) {
        throw new Error(`It is not the user side's turn: ${NAMES[game.agentColor]} (the agent) is to move. Call waitForUserTurn() and move when it returns isUserTurn: true.`);
    }
    const played = play(input, "userMove", "user");
    return { ...userSnapshot(), played, ...(game.isOver && { gameOver: `${game.status} ${game.result}` }) };
}

// ---- Waiting ----

/** Resolves with what `take` returns as soon as `isReady`, or with what `giveUp` returns. */
function wait(seconds, isReady, take, giveUp) {
    if (isReady()) return Promise.resolve({ ...take(), waited: false });
    return new Promise((resolve) => {
        const finish = (result) => {
            waiting.delete(check);
            clearTimeout(timer);
            resolve(result);
        };
        const check = () => isReady() && finish({ ...take(), waited: true });
        const timer = setTimeout(() => finish(giveUp()), Math.min(Math.max(Number(seconds) || DEFAULT_WAIT, 1), LONGEST_WAIT) * 1000);
        waiting.add(check);
    });
}

function waitForTurn(seconds) {
    game.agentHasCome();
    return wait(
        seconds,
        () => game.isAgentTurn || game.isOver || unread.length > 0,
        () => {
            const userSaid = unread;
            unread = [];
            return { ...snapshot(), ...(userSaid.length && { userSaid }) };
        },
        () => ({
            timedOut: true, isAgentTurn: false, userIdleSeconds: idleSeconds(),
            hint: idleSeconds() >= IDLE
                ? "The user has been idle for 5+ minutes. Stop waiting: say() that you have paused, end your turn, and tell the user to ask you to continue when they are back."
                : "The user has not moved yet. Answer anything the user wrote to you in your own conversation, then call waitForTurn() again.",
        }),
    );
}

const waitForUserTurn = (seconds) => wait(
    seconds,
    () => game.isUserTurn || game.isOver,
    userSnapshot,
    () => ({ timedOut: true, isUserTurn: false, hint: "The agent has not moved yet. Call waitForUserTurn() again." }),
);

// ---- The other members ----

function say(input) {
    const text = String(input ?? "").trim();
    if (!text) throw new Error('say needs some text, for example say("Nice move!").');
    game.agentHasCome();
    game.say("agent", text.length > LONGEST_MESSAGE ? text.slice(0, LONGEST_MESSAGE - 1) + "…" : text);
    return true;
}

function readColor(input) {
    const color = String(input ?? "black").toLowerCase();
    if (color === "random") return Math.random() < 0.5 ? "w" : "b";
    if (["white", "w", "black", "b"].includes(color)) return color[0];
    throw new Error(`Unknown colour "${input}". Use "white", "black" or "random" (the colour YOU, the agent, play).`);
}

function readArrow(input) {
    const text = String(input ?? "").trim();
    const [, from, to] = /^([a-h][1-8])\s*[-x]?\s*([a-h][1-8])/.exec(text) ?? [];
    if (from && from !== to) return { from, to };
    try {
        const move = new Chess(game.position.fen()).move(text);
        return { from: move.from, to: move.to };
    } catch {
        throw new Error(`Cannot draw "${text}": give squares like "e2e4", or a SAN move that is legal for the side to move.`);
    }
}

// ---- The model ----

const ELEMENTS = [
    { name: "board", view: "main", purpose: "The chessboard. The user moves by dragging or clicking pieces.", where: "Left side of the board page, or above the rest in a narrow one." },
    { name: "status", view: "main", purpose: "Whose turn it is, check, and the result when the game ends.", where: "Top of the right-hand side." },
    { name: "moves", view: "main", purpose: "The move list in SAN: White in the first column, Black in the second.", where: "Right-hand side, under the status." },
    { name: "copy-pgn", view: "main", purpose: "Copy the game as PGN.", where: "Right-hand side, beside the status." },
    { name: "chat", view: "main", purpose: "Chat between the user and the agent; say() posts here.", where: "Right-hand side, under the move list." },
    { name: "chat-input", view: "main", purpose: "Where the user types a message to the agent.", where: "Bottom of the right-hand side." },
    { name: "new-game", view: "main", purpose: "Start a new game: a menu asks the user which colour to play.", where: "Toolbar, first button." },
    { name: "takeback", view: "main", purpose: "Take back the user's last move and the agent's reply.", where: "Toolbar." },
    { name: "resign", view: "main", purpose: "The user resigns.", where: "Toolbar." },
    { name: "flip", view: "main", purpose: "Turn the board around.", where: "Toolbar, at its right end." },
];

const HELP = `You are playing chess against the user on the Agent Chess board. agentColor is your colour; the user plays the other one with the mouse.
PLAYING WITH THE USER — the waiting loop:
1. Call waitForTurn() (default 60 s). It returns at once when it is your turn (isAgentTurn: true) or the game is over, returns early with userSaid when the user wrote in the board chat, and otherwise returns {timedOut: true, userIdleSeconds} after the wait. userSaid holds everything written since your last wait; skip what you have answered already.
2. On timedOut, first answer anything the user wrote to you in your own conversation (terminal or chat window) — the user may talk to you there instead of on the board — then call waitForTurn() again.
3. Do not wait forever. When userIdleSeconds reaches about 300 (5 minutes with no move or message), stop: say() that you have paused, end your turn, and tell the user to ask you to continue when they are back. Then resume with waitForTurn().
4. Keep each wait short (the default 60 s); a long wait delays the user's own messages to you.

Then read ascii (the board, White at the bottom) and legalMoves, choose a move and call move("<SAN>") — e.g. "e5", "Nf6", "exd5", "O-O", "e8=Q"; from-to like "g8f6" also works.
An illegal or out-of-turn move throws an error that lists the legal moves; nothing changes, so just try again.
Talk to the user with say("…") — a short comment on the position or your plan is welcome. showArrows(["e2e4"]) draws arrows to explain an idea; they clear on the next move.
The board also sends you a notification when the user moves, writes in the chat, takes back a move or starts a new game.
newGame("black"|"white"|"random") restarts with YOU playing that colour; only do it when the user asks.

USER SIDE (agent-vs-agent matches only): if you were told to play the USER's colour against another agent, do not use move(), waitForTurn() or say(). Loop instead: waitForUserTurn() until isUserTurn is true (or the game ends), read ascii and legalMoves, then userMove("<SAN>"). Your opponent agent sees your moves as the user's.`;

const property = (name, summary) => ({ name, kind: "property", summary });
const method = (name, signature, summary, more) => ({ name, kind: "method", signature: name + signature, summary, ...more });
const LONG_CALL = { timeoutMs: 115000 };

const MEMBERS = [
    property("status", '"playing", "checkmate", "stalemate", "resigned", or a draw reason ("threefold-repetition", "insufficient-material", "fifty-move-rule", "draw").'),
    property("result", 'PGN result: "*" while playing, else "1-0", "0-1" or "1/2-1/2".'),
    property("turn", 'The side to move: "white" or "black".'),
    property("agentColor", 'The colour you (the agent) play: "white" or "black".'),
    property("userColor", "The colour the user plays."),
    property("isAgentTurn", "True when the game is on and it is your move."),
    property("inCheck", "True when the side to move is in check."),
    property("fen", "The position in FEN."),
    property("ascii", "The board as text, White at the bottom: uppercase = White, lowercase = Black, . = empty."),
    property("legalMoves", "Every legal move for the side to move, in SAN."),
    property("history", "All moves so far in SAN, from move 1."),
    property("lastMove", 'The last move: {from, to, san, color, by: "user"|"agent"}, or null.'),
    property("pgn", "The game as PGN."),
    property("chat", 'The last 20 chat messages: {who: "user"|"agent"|"system", text}.'),
    method("move", "(move: string)", 'Play your move — SAN ("Nf6", "O-O", "e8=Q") or from-to ("g8f6", "e7e8q"). Returns the new position summary. Throws, changing nothing, when the move is illegal or it is not your turn; the error lists the legal moves.'),
    method("say", "(text: string)", "Post a chat message to the user (shown in the side panel as the agent's)."),
    method("waitForTurn", "(seconds?: number)", "Wait (60 s by default, 105 max) until it is your turn, the game ends, or the user writes in the board chat. Returns the position summary (with userSaid when the user wrote since your last wait), or {timedOut: true, userIdleSeconds} — then answer the user's own messages and wait again; pause after about 5 idle minutes (see $help).", LONG_CALL),
    method("showArrows", "(moves: string | string[])", 'Draw arrows on the board to show an idea: squares "e2e4" or legal SAN moves. Replaces earlier arrows; cleared on the next move.'),
    method("clearArrows", "()", "Remove your arrows."),
    method("newGame", '(agentColor: "white" | "black" | "random")', "Start a new game where YOU play agentColor. White moves first.", { caution: "Abandons the current game. Only do this when the user asks." }),
    method("resign", "()", "Resign the current game.", { caution: "Ends the game immediately; the user wins." }),
    property("isUserTurn", "USER SIDE: true when the game is on and the user's colour is to move."),
    method("userMove", "(move: string)", "USER SIDE — only when you were asked to play the user's colour (an agent-vs-agent match): play the user's move in SAN or from-to, exactly as if the user moved with the mouse. Throws, changing nothing, when illegal or not the user's turn."),
    method("waitForUserTurn", "(seconds?: number)", "USER SIDE: wait (60 s by default, 105 max) until the user's colour is to move or the game ends. Returns the position summary with isUserTurn, or {timedOut: true} — then call it again.", LONG_CALL),
];

function modelOf(aiVision) {
    const elements = aiVision.createElements(ELEMENTS);
    return {
        aiVision: {
            kind: "ChessGame",
            summary: "A chess game between the user (mouse) and you, the agent. You read the position here and play with move().",
            overview: "Read $help first: it explains how to wait for the user without blocking them.\nRead isAgentTurn, ascii and legalMoves; play with move(\"Nf6\"); comment with say(\"…\").\nWait for the user's move with short waitForTurn() calls; pause after about 5 idle minutes.",
            help: HELP,
            members: [...MEMBERS, ...elements.members],
            elements: ELEMENTS,
            provide: elements.provide,
            summarize: () => ({
                ...snapshot(),
                ascii: game.position.ascii(),
                userColor: NAMES[game.userColor],
                moves: game.moves.length,
                userIdleSeconds: idleSeconds(),
            }),
        },
        get status() { return game.status; },
        get result() { return game.result; },
        get turn() { return NAMES[game.turn]; },
        get agentColor() { return NAMES[game.agentColor]; },
        get userColor() { return NAMES[game.userColor]; },
        get isAgentTurn() { return game.isAgentTurn; },
        get isUserTurn() { return game.isUserTurn; },
        get inCheck() { return game.position.inCheck(); },
        get fen() { return game.position.fen(); },
        get ascii() { return game.position.ascii(); },
        get legalMoves() { return legalMoves(); },
        get history() { return [...game.moves]; },
        get lastMove() { return game.lastMove && describe(game.lastMove); },
        get pgn() { return game.pgn; },
        get chat() { return game.chat.slice(-20).map(({ who, text }) => ({ who, text })); },
        move: agentMove,
        say,
        waitForTurn,
        userMove,
        waitForUserTurn,
        showArrows: (moves) => {
            game.agentHasCome();
            game.showArrows([moves].flat().map(readArrow));
            return game.arrows.length;
        },
        clearArrows: () => {
            game.showArrows([]);
            return true;
        },
        newGame: (color) => {
            game.start(readColor(color), "agent");
            return snapshot();
        },
        resign: () => {
            if (game.isOver) throw new Error("The game is already over.");
            game.agentHasCome();
            game.resign("agent");
            return snapshot();
        },
    };
}

// The game: moves, who plays which colour, the result and the chat. It knows nothing of the page and of agents, which listen to it.

import { t } from "./i18n.js";

const { Chess } = window;
const MAX_CHAT = 200;
const other = (color) => (color === "w" ? "b" : "w");

/** Colours are "w" and "b", as in chess.js. `by` is always "user" or "agent". */
export class Game {
    #listeners = new Set();

    /** In SAN. Everything else about the position follows from them. */
    moves = [];
    agentColor = "b";
    /** The colour that has resigned. */
    resigned = null;
    /** { who: "user" | "agent" | "system", text } */
    chat = [];
    isFlipped = false;
    /** { from, to }, drawn by the agent until the next move. */
    arrows = [];
    /** Whether an agent has done anything in this game. Before that the page says how to ask one. */
    hasAgent = false;
    position = new Chess();
    lastMove = null;

    constructor(kept) {
        if (!Array.isArray(kept?.moves)) return;
        this.moves = kept.moves;
        this.agentColor = kept.agentColor === "w" ? "w" : "b";
        this.resigned = kept.resigned ?? null;
        this.chat = Array.isArray(kept.chat) ? kept.chat : [];
        this.isFlipped = Boolean(kept.flipped);
        this.#replay();
        this.hasAgent = this.moves.length > (this.agentColor === "w" ? 0 : 1) || this.chat.some(({ who }) => who === "agent");
    }

    toKeep() {
        return { moves: this.moves, agentColor: this.agentColor, resigned: this.resigned, chat: this.chat, flipped: this.isFlipped };
    }

    /**
     * `listener` gets { type }, after it has happened: "move" with by, move and slides; "new", "resign" and "message" with by;
     * "takeback", "flip", "arrows"; "agent" when one has come.
     */
    listen(listener) {
        this.#listeners.add(listener);
    }

    get turn() { return this.position.turn(); }
    get userColor() { return other(this.agentColor); }
    get isOver() { return Boolean(this.resigned) || this.position.isGameOver(); }
    get isAgentTurn() { return !this.isOver && this.turn === this.agentColor; }
    get isUserTurn() { return !this.isOver && this.turn === this.userColor; }
    get canTakeBack() { return Boolean(this.resigned) || this.moves.length > (this.agentColor === "w" ? 1 : 0); }

    get status() {
        const { position } = this;
        if (this.resigned) return "resigned";
        if (position.isCheckmate()) return "checkmate";
        if (position.isStalemate()) return "stalemate";
        if (position.isThreefoldRepetition()) return "threefold-repetition";
        if (position.isInsufficientMaterial()) return "insufficient-material";
        if (position.isDrawByFiftyMoves()) return "fifty-move-rule";
        return position.isDraw() ? "draw" : "playing";
    }

    /** "user", "agent", or undefined for a draw and while the game goes on. */
    get winner() {
        const loser = this.resigned ?? (this.position.isCheckmate() ? this.turn : undefined);
        return loser && (loser === this.agentColor ? "user" : "agent");
    }

    get result() {
        if (!this.isOver) return "*";
        if (!this.winner) return "1/2-1/2";
        return (this.winner === "agent" ? this.agentColor : this.userColor) === "w" ? "1-0" : "0-1";
    }

    get pgn() {
        const copy = new Chess();
        const player = (color) => (color === this.agentColor ? "Agent" : "User");
        copy.setHeader("Event", "Agent Chess");
        copy.setHeader("White", player("w"));
        copy.setHeader("Black", player("b"));
        for (const san of this.moves) copy.move(san);
        copy.setHeader("Result", this.result);
        return copy.pgn();
    }

    /** `move` is SAN or { from, to, promotion }. Throws when it isn't legal. `slides`: the piece is seen moving, because the user hasn't moved it. */
    play(move, by, { slides = false } = {}) {
        const played = this.position.move(move);
        this.moves.push(played.san);
        this.lastMove = played;
        this.arrows = [];
        this.#tell({ type: "move", by, move: played, slides });
        return played;
    }

    start(agentColor, by) {
        Object.assign(this, { moves: [], agentColor, resigned: null, chat: [], isFlipped: agentColor === "w", arrows: [], hasAgent: by === "agent" });
        this.#replay();
        this.#addLine(`${t("chess.game.new")} · ${t(agentColor === "w" ? "chess.side.userBlack" : "chess.side.userWhite")}`);
        this.#tell({ type: "new", by });
    }

    /** Back to the user's turn before: their last move, and the answer to it. Or only the resignation. */
    takeBack() {
        if (!this.canTakeBack) return;
        if (this.resigned) {
            this.resigned = null;
            this.#addLine(t("chess.chat.resignationTakenBack"));
        } else {
            const isUserTurnAfter = (count) => (count % 2 === 0 ? "w" : "b") === this.userColor;
            let count = this.moves.length - 1;
            while (!isUserTurnAfter(count)) count--;
            this.#addLine(t(this.moves.length - count === 1 ? "chess.chat.takeback.one" : "chess.chat.takeback.multiple"));
            this.moves = this.moves.slice(0, count);
            this.#replay();
        }
        this.arrows = [];
        this.#tell({ type: "takeback", by: "user" });
    }

    resign(by) {
        if (this.isOver) return;
        this.resigned = by === "agent" ? this.agentColor : this.userColor;
        this.#addLine(t(by === "agent" ? "chess.chat.resigned.agent" : "chess.chat.resigned.user"));
        this.#tell({ type: "resign", by });
    }

    say(by, text) {
        this.#addLine(text, by);
        this.#tell({ type: "message", by, text });
    }

    flip() {
        this.isFlipped = !this.isFlipped;
        this.#tell({ type: "flip" });
    }

    showArrows(arrows) {
        this.arrows = arrows;
        this.#tell({ type: "arrows" });
    }

    agentHasCome() {
        if (this.hasAgent) return;
        this.hasAgent = true;
        this.#tell({ type: "agent" });
    }

    #addLine(text, who = "system") {
        this.chat = [...this.chat, { who, text }].slice(-MAX_CHAT);
    }

    #replay() {
        this.position = new Chess();
        this.lastMove = null;
        const played = [];
        for (const san of this.moves) {
            try {
                this.lastMove = this.position.move(san);
            } catch {
                break; // what was kept is damaged from here on
            }
            played.push(san);
        }
        this.moves = played;
    }

    #tell(event) {
        for (const listener of this.#listeners) listener(event);
    }
}

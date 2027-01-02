// What is beside the chessboard, and the toolbar above it.

import { fillIcons, Menu, Splitter, startTooltips, Textarea } from "../lib/ui-kit/core.js";
import { byId, copyButton, element } from "./elements.js";
import { locale, t } from "./i18n.js";

const P = window.persephone;
const SIDE_WIDTH = 320;
const MOVES_HEIGHT = "42%";

let game;
let copyPgn;

export function startSide(theGame) {
    game = theGame;
    fillIcons(document.body);
    startTooltips();

    new Menu({
        button: byId("new-game"),
        items: [
            { label: t("chess.game.playWhite"), name: "new-white", onClick: () => game.start("b", "user") },
            { label: t("chess.game.playBlack"), name: "new-black", onClick: () => game.start("w", "user") },
        ],
    });
    byId("takeback").addEventListener("click", () => game.takeBack());
    byId("resign").addEventListener("click", () => game.resign("user"));
    byId("flip").addEventListener("click", () => game.flip());
    copyPgn = copyButton(() => game.pgn, t("chess.pgn.copy.title"), "copy-pgn");
    byId("thinking").after(copyPgn);

    startComposer();
    void startSplitters();

    game.listen(({ type }) => {
        if (type === "flip" || type === "arrows") return;
        if (type !== "message") showProgress();
        showChat();
    });
    showProgress();
    showChat();
    const showEnds = new ResizeObserver((entries) => entries.forEach(({ target }) => toEnd(target)));
    showEnds.observe(byId("moves"));
    showEnds.observe(byId("chat"));
}

/** The latest is at the bottom. */
const toEnd = (list) => (list.scrollTop = list.scrollHeight);

function startComposer() {
    const input = new Textarea({ label: t("chess.chat.placeholder"), placeholder: t("chess.chat.placeholder"), singleLine: true, maxRows: 6 });
    byId("composer").append(input.mount());
    input.root.dataset.name = "chat-input";
    input.root.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        input.update({ value: "" });
        game.say("user", text);
    });
}

async function startSplitters() {
    const sizeOf = (key) => P.storage.get(key).catch(() => undefined);
    const keep = (key) => (size) => P.storage.set(key, size).catch(() => {}); // then it has the usual size the next time
    const [width, height] = await Promise.all([sizeOf("side-width"), sizeOf("moves-height")]);
    const label = t("kit.resize");
    byId("side").before(new Splitter({ label, resizes: "after", size: width || SIDE_WIDTH, defaultSize: SIDE_WIDTH, min: 220, minOther: 280, onChange: keep("side-width") }).mount());
    byId("progress").after(new Splitter({ label, size: height || MOVES_HEIGHT, defaultSize: MOVES_HEIGHT, min: 64, minOther: 110, onChange: keep("moves-height") }).mount());
}

function resultText() {
    const { status, winner } = game;
    if (winner) return t(`chess.result.${status}.${winner === "agent" ? "agentWon" : "userWon"}`);
    return t("chess.result.draw", { reason: t(`chess.result.reason.${status}`) });
}

function showProgress() {
    const { isOver, isUserTurn, hasAgent, moves } = game;
    const inCheck = game.position.inCheck();
    const isWhite = (color) => (color === "w" ? "White" : "Black");
    byId("thinking").hidden = !game.isAgentTurn || !hasAgent;
    if (isOver) {
        byId("turn").textContent = resultText();
        byId("turn-note").textContent = t("chess.result.prompt", { result: game.result });
    } else if (isUserTurn) {
        byId("turn").textContent = t(inCheck ? "chess.turn.checkUser" : "chess.turn.user");
        byId("turn-note").textContent = t(`chess.side.user${isWhite(game.userColor)}`);
    } else {
        byId("turn").textContent = t(!hasAgent ? "chess.turn.noAgent" : inCheck ? "chess.turn.checkAgent" : "chess.turn.agent");
        byId("turn-note").textContent = t(`chess.side.agent${isWhite(game.agentColor)}`);
    }

    byId("takeback").disabled = !game.canTakeBack;
    byId("resign").disabled = isOver;
    copyPgn.disabled = !moves.length;
    if (isOver) byId("new-game").dataset.variant = "primary";
    else delete byId("new-game").dataset.variant;

    const number = new Intl.NumberFormat(locale).format(Math.floor(moves.length / 2) + 1);
    P.setStatusText(t(game.turn === "w" ? "chess.status.white" : "chess.status.black", { number }));
    showMoves();
}

function showMoves() {
    const list = byId("moves");
    const { moves } = game;
    if (!moves.length) {
        list.replaceChildren(element("p", "ch-none", t("chess.moves.empty")));
        return;
    }
    list.replaceChildren(...moves.flatMap((san, index) => {
        const move = element("span", "ch-move", san);
        move.toggleAttribute("data-last", index === moves.length - 1);
        return index % 2 === 0 ? [element("span", "ch-number", `${index / 2 + 1}.`), move] : [move];
    }));
    toEnd(list);
}

function showChat() {
    const chat = byId("chat");
    chat.replaceChildren(...game.chat.map(({ who, text }) => {
        const message = element("div", `ch-message ch-${who}`, text);
        if (who !== "system") {
            message.setAttribute("role", "group");
            message.setAttribute("aria-label", t(`chess.chat.speaker.${who}`));
        }
        return message;
    }));
    if (!game.hasAgent && !game.isOver) chat.append(howToAsk());
    toEnd(chat);
}

/** Until an agent has come. */
function howToAsk() {
    const hint = element("div", "ch-hint");
    const example = t(game.agentColor === "w" ? "chess.hint.example.white" : "chess.hint.example.black");
    const quote = element("div", "ch-example");
    quote.append(element("span", "", example), copyButton(() => example, t("chess.hint.copy"), "copy-example"));
    hint.append(element("p", "", t("chess.hint.ask")), quote, element("p", "", t("chess.hint.move")));
    return hint;
}

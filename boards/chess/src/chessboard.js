// The chessboard: squares and pieces, a move with two clicks or by dragging, the choice of a piece for a pawn, and the agent's arrows.

import { Popover } from "../lib/ui-kit/core.js";
import { byId, element } from "./elements.js";
import { t } from "./i18n.js";

const SVG = "http://www.w3.org/2000/svg";
const DRAG_FROM = 4; // pixels, so that a click isn't a drag
const ARROW_END = 0.42; // of a square: so far before the middle the line ends, and its head begins
const PROMOTIONS = { q: "queen", r: "rook", b: "bishop", n: "knight" };

const board = byId("board");
const cells = Array.from({ length: 64 }, () => element("div", "ch-square")); // from the top left. They stay, so that a click begins and ends on the same one
let game;
let sprite;
let selected = null; // the square whose piece the user has picked up
let promotion = null; // { from, to } while the user chooses what the pawn becomes
let choice; // the popover for it
let drag = null; // { from, piece, x, y, wasSelected, ghost }

export async function startChessboard(theGame) {
    game = theGame;
    sprite = new DOMParser().parseFromString(await (await fetch("./lib/pieces.svg")).text(), "image/svg+xml");
    cells.forEach((cell, index) => cell.classList.add((index + (index >> 3)) % 2 === 0 ? "ch-light" : "ch-dark"));
    byId("squares").append(...cells);
    choice = new Popover({ content: showChoices, label: t("chess.promotion.title"), placement: "bottom", onClose: (reason) => reason === "user" && select(null) });
    board.addEventListener("pointerdown", pickUp);
    board.addEventListener("mousedown", (event) => choice.isOpen && event.preventDefault()); // or the press that has opened it takes the focus away again
    board.addEventListener("pointermove", move);
    board.addEventListener("pointerup", (event) => drop(event));
    board.addEventListener("pointercancel", () => drop());
    board.addEventListener("lostpointercapture", () => drag?.ghost && drop());
    window.addEventListener("blur", () => drop());
    game.listen((event) => {
        if (event.type === "arrows") drawArrows();
        if (!["move", "new", "takeback", "resign", "flip"].includes(event.type)) return;
        selected = null;
        choice.close();
        draw();
        if (event.slides) slide(event.move);
    });
    draw();
}

// ---- Drawing ----

const fileOf = (square) => square.charCodeAt(0) - 97;
const rankOf = (square) => Number(square[1]) - 1;

/** Column and row from the top left, as the board is turned now. */
const placeOf = (square) => (game.isFlipped ? { x: 7 - fileOf(square), y: rankOf(square) } : { x: fileOf(square), y: 7 - rankOf(square) });
const cellOf = (square) => cells[placeOf(square).y * 8 + placeOf(square).x];
const squareAt = (x, y) => (game.isFlipped ? "hgfedcba"[x] + (y + 1) : "abcdefgh"[x] + (8 - y));

function draw() {
    const { position, lastMove } = game;
    const targets = new Map(selected ? movesFrom(selected).map((move) => [move.to, move]) : []);
    const inCheck = position.inCheck() ? position.findPiece({ type: "k", color: position.turn() })[0] : null;
    cells.forEach((cell, index) => {
        const x = index % 8;
        const y = index >> 3;
        const name = squareAt(x, y);
        const target = targets.get(name);
        const piece = position.get(name);
        cell.dataset.sq = name;
        cell.toggleAttribute("data-last", name === lastMove?.from || name === lastMove?.to);
        cell.toggleAttribute("data-selected", name === selected);
        cell.toggleAttribute("data-check", name === inCheck);
        cell.toggleAttribute("data-capture", Boolean(target?.captured));
        cell.toggleAttribute("data-target", Boolean(target));
        cell.toggleAttribute("data-movable", game.isUserTurn && piece?.color === game.userColor);
        cell.removeAttribute("data-dragged");
        cell.replaceChildren(
            ...(x === 0 ? [element("span", "ch-rank", name[1])] : []),
            ...(y === 7 ? [element("span", "ch-file", name[0])] : []),
            ...(piece ? [pictureOf(piece)] : []),
        );
    });
    drawArrows();
}

/** A copy of its group in the sprite. With <use> some black pieces had white bodies in screenshots. */
function pictureOf({ color, type }) {
    const picture = document.createElementNS(SVG, "svg");
    picture.setAttribute("viewBox", "0 0 40 40");
    picture.classList.add("ch-piece");
    const group = document.importNode(sprite.getElementById(color + type), true);
    for (const node of [group, ...group.querySelectorAll("[id]")]) node.removeAttribute("id");
    picture.append(group);
    return picture;
}

function drawArrows() {
    byId("arrowLayer").replaceChildren(...game.arrows.map(({ from, to }) => {
        const start = placeOf(from);
        const end = placeOf(to);
        const part = 1 - ARROW_END / Math.hypot(end.x - start.x, end.y - start.y);
        const line = document.createElementNS(SVG, "line");
        line.setAttribute("x1", start.x + 0.5);
        line.setAttribute("y1", start.y + 0.5);
        line.setAttribute("x2", start.x + 0.5 + (end.x - start.x) * part);
        line.setAttribute("y2", start.y + 0.5 + (end.y - start.y) * part);
        line.setAttribute("marker-end", "url(#arrow-head)");
        return line;
    }));
}

function slide({ from, to }) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const start = placeOf(from);
    const end = placeOf(to);
    const picture = cellOf(to).querySelector(".ch-piece");
    picture.style.zIndex = "3"; // above the pieces that it jumps over
    const slideTo = picture.animate({ transform: [`translate(${(start.x - end.x) * 100}%, ${(start.y - end.y) * 100}%)`, "none"] }, { duration: 220, easing: "ease-out" });
    slideTo.onfinish = () => picture.style.removeProperty("z-index");
}

// ---- Moving ----

const movesFrom = (square) => game.position.moves({ square, verbose: true });

function select(square) {
    selected = square;
    draw();
}

/** Returns false when no move goes there. */
function tryMove(from, to) {
    const moves = movesFrom(from).filter((move) => move.to === to);
    if (!moves.length) return false;
    if (moves[0].promotion) choosePiece(from, to);
    else game.play({ from, to }, "user");
    return true;
}

function choosePiece(from, to) {
    promotion = { from, to };
    draw(); // a piece that was dragged is back at its place while the user chooses
    choice.open(cellOf(to));
}

function showChoices() {
    const choices = element("div", "pk-panel-body ch-choices");
    for (const [type, name] of Object.entries(PROMOTIONS)) {
        const button = element("button", "ch-choice");
        button.type = "button";
        button.title = t(`chess.promotion.${name}`);
        button.setAttribute("aria-label", button.title);
        button.dataset.name = `promote-${name}`;
        button.append(pictureOf({ color: game.userColor, type }));
        button.addEventListener("click", () => game.play({ ...promotion, promotion: type }, "user"));
        choices.append(button);
    }
    return choices;
}

function squareUnder({ clientX, clientY }) {
    const { left, top, width } = board.getBoundingClientRect();
    const x = Math.floor(((clientX - left) / width) * 8);
    const y = Math.floor(((clientY - top) / width) * 8);
    return x >= 0 && x < 8 && y >= 0 && y < 8 ? squareAt(x, y) : undefined;
}

function pickUp(event) {
    if (event.button !== 0 || !game.isUserTurn) return;
    drop();
    const square = squareUnder(event);
    if (!square) return;
    if (selected && selected !== square && tryMove(selected, square)) return;
    const piece = game.position.get(square);
    if (piece?.color !== game.userColor) {
        if (selected) select(null);
        return;
    }
    drag = { from: square, piece, x: event.clientX, y: event.clientY, wasSelected: selected === square };
    board.setPointerCapture(event.pointerId);
    select(square);
}

function move(event) {
    if (!drag) return;
    if (!drag.ghost) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_FROM) return;
        drag.ghost = pictureOf(drag.piece);
        drag.ghost.classList.add("ch-ghost");
        drag.ghost.style.width = `${board.clientWidth / 8}px`;
        document.body.append(drag.ghost);
        cellOf(drag.from).toggleAttribute("data-dragged", true);
    }
    drag.ghost.style.left = `${event.clientX}px`;
    drag.ghost.style.top = `${event.clientY}px`;
}

/** Without an event the piece goes back to where it was. */
function drop(event) {
    if (!drag) return;
    const { from, ghost, wasSelected } = drag;
    drag = null;
    ghost?.remove();
    const to = event && squareUnder(event);
    if (to && to !== from && tryMove(from, to)) return;
    // A second click on the same piece lets go of it.
    if (to === from && wasSelected && !ghost) select(null);
    else if (ghost) draw();
}

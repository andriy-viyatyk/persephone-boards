// All glyphs, those of one block of Unicode, or those that were searched; and the details of the selected one.

import { List, texts } from "../lib/ui-kit/core.js";
import { applyCellStyle, RenderGrid } from "../lib/ui-kit/render-grid.js";
import { byId, element, properties, showNumber } from "./elements.js";
import { blockOf } from "./font.js";
import { t } from "./i18n.js";

const CELL_WIDTH = 84; // at least
const CELL_HEIGHT = 92;
const ALL = "all";
const WITHOUT_CODE = "without-code";
const SVG = "http://www.w3.org/2000/svg";

/** Returns `start`, which the page calls when the glyphs are seen for the first time, and `title`, the name of the selected glyph. */
export function createGlyphs(font, onSelect) {
    const host = byId("glyphs");
    const empty = element("p", "fv-nothing", texts.nothingFound);
    let shown = []; // { number, code }; without `code` it stands for the glyph with all its characters
    let selected = 0;
    let columns = 1;
    let grid;
    let box;

    const groups = groupsOf(font);
    const list = new List({
        label: byId("blocks-title"),
        value: ALL,
        items: groups.map(({ value, label, count }) => ({ value, label, trailing: count })),
        onChange: () => showGroup(),
    });

    function showGroup() {
        const query = byId("search").value.trim();
        const last = shown[selected];
        const { entries } = groups.find(({ value }) => value === list.value);
        shown = query ? entries.filter(matcherOf(font, query)) : entries;
        empty.hidden = shown.length > 0;
        selected = Math.max(0, last ? shown.findIndex(({ number }) => number === last.number) : 0);
        grid.model.update({ all: true });
        grid.model.scrollToRowAfterPaint(Math.floor(selected / columns), selected ? "nearest" : "top");
        showSelected();
    }

    function renderCell({ row, col, style, previous, recycle }) {
        const index = row * columns + col;
        const entry = shown[index];
        if (!entry) return;
        const cell = previous ?? recycle?.() ?? element("div", "fv-cell");
        applyCellStyle(cell, style);
        cell.id = `glyph-${index}`;
        cell.setAttribute("role", "option");
        cell.setAttribute("aria-selected", String(index === selected));
        cell.dataset.index = index;
        // The same glyph as before: only its place or its selection is another.
        if (cell.dataset.glyph !== `${entry.number} ${entry.code}`) {
            cell.dataset.glyph = `${entry.number} ${entry.code}`;
            const label = cellText(font, entry);
            cell.title = nameOf(font, entry.number);
            cell.setAttribute("aria-label", `${label} ${cell.title}`);
            cell.replaceChildren(drawGlyph(font, entry), element("span", "", label));
        }
        return cell;
    }

    function select(index) {
        if (!shown.length) return;
        const before = selected;
        selected = Math.min(shown.length - 1, Math.max(0, index));
        grid.model.update({ cells: [before, selected].map((each) => ({ row: Math.floor(each / columns), col: each % columns })) });
        void grid.model.scrollToRow(Math.floor(selected / columns));
        showSelected();
    }

    function showSelected() {
        const entry = shown[selected];
        if (entry) box.setAttribute("aria-activedescendant", `glyph-${selected}`);
        else box.removeAttribute("aria-activedescendant");
        byId("glyph").replaceChildren(...(entry ? detailsOf(font, entry) : []));
        byId("glyph").scrollTop = 0;
        onSelect(entry ? font.glyph(entry.number).name || cellText(font, entry) : "");
    }

    // As many columns as fit. In percent, because the engine knows how much room its scrollbar leaves.
    function layOut({ width }) {
        columns = Math.max(1, Math.floor((width - 16) / CELL_WIDTH));
        grid.update({ columnWidth: () => `${100 / columns}%` });
        grid.model.update({ all: true });
        grid.model.scrollToRowAfterPaint(Math.floor(selected / columns));
    }

    function start() {
        byId("coverage").append(list.mount());
        grid = new RenderGrid(host, {
            rowCount: () => Math.ceil(shown.length / columns),
            columnCount: () => columns,
            columnWidth: CELL_WIDTH,
            rowHeight: CELL_HEIGHT,
            height: "100%",
            fitToWidth: true,
            whiteSpaceY: 0,
            overscanRow: 3,
            className: "fv-grid",
            renderCell,
            onResize: layOut,
        });
        host.append(empty);
        // The part that scrolls gets the keyboard, because a click gives it the focus.
        box = grid.container;
        box.tabIndex = 0;
        box.setAttribute("role", "listbox");
        box.setAttribute("aria-label", t("glyphs"));
        box.addEventListener("click", (event) => {
            const cell = event.target.closest(".fv-cell");
            if (cell) select(Number(cell.dataset.index));
        });
        box.addEventListener("keydown", (event) => {
            if (event.ctrlKey || event.altKey || event.metaKey) return;
            const page = columns * Math.max(1, Math.floor(box.clientHeight / CELL_HEIGHT));
            const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns, PageUp: -page, PageDown: page, Home: -Infinity, End: Infinity };
            if (!(event.key in steps)) return;
            event.preventDefault();
            select(selected + steps[event.key]);
        });
        byId("search").addEventListener("input", showGroup);
        layOut({ width: host.clientWidth });
        showGroup();
        // The first ones are mostly empty: no picture for “not there”, control characters, a space.
        select(shown.findIndex((entry) => codesOf(font, entry).length && font.glyph(entry.number).path.commands.length));
    }

    return { start };
}

/** What the list at the left has: everything, each block, and what no character leads to. */
function groupsOf(font) {
    const numbers = Array.from({ length: font.glyphCount }, (_, number) => ({ number }));
    const withoutCode = numbers.filter(({ number }) => !font.codesOf.has(number));
    return [
        { value: ALL, label: t("allGlyphs"), count: showNumber(numbers.length), entries: numbers },
        ...font.blocks.map(({ name, codes, total }) => ({ value: `block ${name}`, label: name, count: total ? `${showNumber(codes.length)} / ${showNumber(total)}` : showNumber(codes.length), entries: codes })),
        ...(withoutCode.length ? [{ value: WITHOUT_CODE, label: t("unencoded"), count: showNumber(withoutCode.length), entries: withoutCode }] : []),
    ];
}

/** A character, “U+41” with more digits to come, “#36”, or a part of the name. */
function matcherOf(font, query) {
    if ([...query].length === 1) {
        const code = query.codePointAt(0);
        return (entry) => codesOf(font, entry).includes(code);
    }
    const [, digits] = /^(?:u\+|0x|\\u)([0-9a-f]+)$/i.exec(query) ?? [];
    if (digits) return (entry) => codesOf(font, entry).some((code) => codeText(code).slice(2).startsWith(digits.toUpperCase()) || code === parseInt(digits, 16));
    if (/^#\d+$/.test(query)) return ({ number }) => number === Number(query.slice(1));
    const text = query.toLowerCase();
    return ({ number }) => nameOf(font, number).toLowerCase().includes(text);
}

const codesOf = (font, { number, code }) => (code === undefined ? font.codesOf.get(number) ?? [] : [code]);
const codeText = (code) => `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
const cellText = (font, entry) => {
    const [code] = codesOf(font, entry);
    return code === undefined ? `#${entry.number}` : codeText(code);
};
const nameOf = (font, number) => font.glyph(number).name || `#${number}`;

function detailsOf(font, entry) {
    const codes = font.codesOf.get(entry.number) ?? [];
    const blocks = new Set(codes.map((code) => blockOf(code)?.[2] ?? t("unassigned")));
    return [
        drawGlyph(font, entry, true),
        properties([
            [t("character"), codes.map((code) => String.fromCodePoint(code)).filter((text) => /[^\s\p{C}]/u.test(text))],
            ["Unicode", codes.length ? codes.map(codeText) : t("unencoded")],
            [t("block"), [...blocks]],
            [t("name"), font.glyph(entry.number).name],
            [t("glyphNumber"), String(entry.number)],
            [t("advanceWidth"), showNumber(font.glyph(entry.number).advanceWidth ?? 0)],
        ]),
    ];
}

/** All glyphs in the same size and on the same line, so that they can be compared; only one that is larger than a line gets smaller. */
function drawGlyph(font, { number, code }, hasGuides = false) {
    const glyph = font.glyph(number);
    const { commands } = glyph.path;
    const width = glyph.advanceWidth || 0;
    const box = glyph.getBoundingBox();
    const left = Math.min(0, box.x1);
    const right = Math.max(width, box.x2, left + 1);
    const top = Math.max(font.top, box.y2);
    const bottom = Math.min(font.bottom, box.y1);
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", `${left} ${-top} ${right - left} ${top - bottom}`);
    svg.setAttribute("aria-hidden", "true");
    if (hasGuides) {
        svg.setAttribute("class", "fv-large-glyph");
        const far = (top - bottom) * 10; // they go through the whole picture, which is wider than the glyph
        svg.append(path(`M${-far} 0H${far}M0 ${-far}V${far}M${width} ${-far}V${far}`, "fv-guides"));
    }
    if (commands.length) {
        svg.append(path(commands.map(pathPart).join("")));
    } else if (code ?? font.codesOf.has(number)) {
        // A glyph that is a picture, as in some fonts with colours: the browser can draw it.
        const text = document.createElementNS(SVG, "text");
        text.textContent = String.fromCodePoint(code ?? font.codesOf.get(number)[0]);
        text.style.font = `${font.unitsPerEm}px "${font.cssFamily}"`;
        svg.append(text);
    }
    return svg;
}

function path(data, className = "") {
    const node = document.createElementNS(SVG, "path");
    node.setAttribute("d", data);
    if (className) node.setAttribute("class", className);
    return node;
}

// In a font y goes up, in a picture down.
function pathPart({ type, x, y, x1, y1, x2, y2 }) {
    if (type === "M" || type === "L") return `${type}${x} ${-y}`;
    if (type === "Q") return `Q${x1} ${-y1} ${x} ${-y}`;
    if (type === "C") return `C${x1} ${-y1} ${x2} ${-y2} ${x} ${-y}`;
    return "Z";
}

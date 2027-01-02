// One session: its turns at the left, and the conversation, of which only a window of turns is loaded and drawn.

import { List, Menu, notify, showProgress, Splitter } from "../lib/ui-kit/core.js";
import { agentElement, baseName, byId, costOf, element, formatBytes, formatCost, formatDate, formatDuration, formatNumber, formatTokens, tokenParts, tokenTotal } from "./format.js";
import { t } from "./i18n.js";
import { isInFold, openFold, TurnRenderer } from "./items.js";
import { onServerEvent, request } from "./server.js";

const WINDOW = 8; // turns in one request
const NEAR_END = 600; // pixels below the view that are kept filled

const view = byId("sessionView");
const meta = byId("sessMeta");
const transcript = byId("transcript");
const find = byId("find");
const findInfo = byId("findInfo");
const findButtons = [byId("findPrev"), byId("findNext")];
const errorsOnly = byId("errorsOnly");
const showOutline = byId("showOutline");

/**
 * The open session: { file, header, turns, first, end, hits, hit, query, renderer, isLive }. The turns from `first` up to `end` are drawn.
 * After waiting compare with it: the user may have opened another one.
 */
let session = null;
/** Another number whenever the drawn turns are thrown away, and the request that is on its way for them. */
let drawing = 0;
let loading = null;
let showsCost = false;
let openLog = () => {};

// ---- the turns at the left ----

const outline = new List({
    label: byId("outlineTitle"),
    compact: true,
    onChange: (i) => {
        view.dataset.narrow = "";
        showOutline.setAttribute("aria-pressed", "false");
        goTo(i);
    },
});
outline.root.dataset.name = "turns";
byId("outlineList").append(outline.mount());
byId("outline").after(new Splitter({ label: t("logs.column.turns"), size: 280, min: 160, minOther: 320 }).mount());

function showTurns() {
    let number = 0;
    for (const turn of session.turns) turn.no = turn.prompt ? ++number : 0;
    byId("turnCount").textContent = formatNumber(number);
    const hits = new Set(session.hits);
    outline.update({
        items: session.turns.map((turn) => ({
            value: turn.i,
            label: turn.prompt || t("logs.turn.sessionStart"),
            name: `turn-${turn.i}`,
            icon: turnNumber(turn, hits.has(turn.i)),
            trailing: turnSigns(turn),
            tooltip: () =>
                [turn.prompt, `${formatDate(turn.ts)}, ${t("logs.count.toolCalls", { count: turn.tools })}, ${formatTokens(tokenTotal(turn.tokens))} ${t("logs.tokens")}`]
                    .filter(Boolean)
                    .join("\n"),
        })),
    });
}

function turnNumber(turn, isHit) {
    const number = element("span", "outline-number", turn.no || "");
    if (isHit) number.dataset.hit = "";
    return number;
}

/** At the right end: a dot for errors, and a word where the context was compacted. */
function turnSigns(turn) {
    if (!turn.errors && !turn.compacted) return undefined;
    const signs = element("span", "outline-signs");
    if (turn.compacted) signs.append(element("span", "", "⇣"));
    if (turn.errors) {
        const dot = element("span", "pk-dot");
        dot.dataset.tone = "danger";
        signs.append(dot, formatNumber(turn.errors));
    }
    signs.title = [turn.compacted && t("logs.content.compacted"), turn.errors && t("logs.count.errors", { count: turn.errors })].filter(Boolean).join("\n");
    return signs;
}

// ---- open and close ----

/**
 * Opens a log and shows it from its turn `at`. Resolves with its header, or null when another one was opened meanwhile.
 * Throws what the server says when the log can't be read.
 */
export async function showSession(file, { at = 0 } = {}) {
    closeSession();
    const mine = drawing;
    const open = (progress) => request("open", { file }, ({ done, total }) => (progress.value = total ? done / total : undefined));
    const { header, turns } = await showProgress(open, { text: t("logs.progress.opening", { file: baseName(file) }), over: view });
    if (mine !== drawing) return null;

    const renderer = new TurnRenderer({
        folder: header.cwd,
        readRaw: async (refs) => (await request("raw", { file, refs })).raw,
        openLog: (path) => openLog(path),
    });
    session = { file, header, turns, first: 0, end: 0, hits: [], hit: -1, query: "", renderer, isLive: false };
    showMeta();
    showTurns();
    await drawFrom(Math.min(at, turns.length - 1));
    request("watch", { file }).catch(() => {}); // without it the session just doesn't grow
    return header;
}

export function closeSession() {
    clearTurns();
    find.value = findInfo.textContent = "";
    for (const button of findButtons) button.disabled = true;
    meta.replaceChildren();
    outline.update({ items: [], value: null });
    byId("turnCount").textContent = "";
    if (!session) return;
    request("close", { file: session.file }).catch(() => {});
    session = null;
}

function showMeta() {
    const { header, file, isLive } = session;
    const agent = agentElement(header);
    if (header.version) agent.title = `${t("logs.meta.version")} ${header.version}`;
    const parts = [agent];
    // Details aren't shown in a narrow window.
    const add = (label, value, { tooltip, isDetail = true } = {}) => {
        if (!value) return;
        const part = element("span");
        if (isDetail) part.dataset.detail = "";
        if (label) part.append(element("span", "log-muted", label), " ");
        part.append(String(value));
        if (tooltip) part.title = tooltip;
        parts.push(part);
    };
    add(t("logs.column.project"), baseName(header.cwd), { tooltip: header.cwd, isDetail: false });
    add(t("logs.meta.branch"), header.gitBranch);
    add(t("logs.meta.model"), header.models.join(", "));
    add(t("logs.column.started"), formatDate(header.start), { isDetail: false });
    add(t("logs.column.duration"), formatDuration(header.durationMs));
    add(t("logs.column.turns"), formatNumber(header.turns));
    add(t("logs.column.tools"), formatNumber(header.toolCalls));
    if (header.errors) add(t("logs.column.errors"), formatNumber(header.errors));
    add(t("logs.meta.compactions"), header.compactions);
    add(t("logs.subagents"), header.subagents);
    add(t("logs.column.tokens"), formatTokens(tokenTotal(header.tokens)), { tooltip: tokenParts(header.tokens), isDetail: false });
    add(t("logs.column.output"), formatTokens(header.tokens.output));
    if (showsCost) add(t("logs.column.cost"), formatCost(costOf(header.tokensByModel)), { tooltip: t("logs.cost.estimated") });
    add(t("logs.column.size"), formatBytes(header.size || 0), { tooltip: file });
    if (isLive) {
        const live = element("span");
        const dot = element("span", "pk-dot");
        dot.dataset.tone = "success";
        live.append(dot, ` ${t("logs.meta.live")}`);
        parts.splice(1, 0, live);
    }
    meta.replaceChildren(...parts);
}

// ---- the window of turns ----

const isShown = (button) => button.getAttribute("aria-pressed") === "true";
const turnElement = (i) => transcript.querySelector(`.turn[data-i="${i}"]`);

function clearTurns() {
    drawing++;
    loading = null;
    session?.renderer.dispose();
    transcript.replaceChildren();
    unmark();
}

async function drawFrom(i) {
    clearTurns();
    session.first = session.end = Math.max(0, i);
    await load("down");
    transcript.scrollTop = 0;
    outline.update({ value: currentTurn() });
}

/** Draws the next turns below, or those above, and goes on until the view is filled. One request at a time. */
function load(direction) {
    loading ??= loadMore(direction, drawing).finally(() => (loading = null));
    return loading;
}

async function loadMore(direction, mine) {
    const opened = session;
    try {
        while (mine === drawing && hasMore(direction) && needsMore(direction)) {
            const from = direction === "down" ? opened.end : Math.max(0, opened.first - WINDOW);
            const to = direction === "down" ? Math.min(opened.turns.length, opened.end + WINDOW) : opened.first;
            // Of turns without an error nothing would be seen, so in "Errors only" they aren't even read.
            const wanted = opened.turns.slice(from, to).filter((turn) => !isShown(errorsOnly) || turn.errors);
            const turns = wanted.length ? (await request("turns", { file: opened.file, from: wanted[0].i, to: wanted.at(-1).i + 1 })).turns : [];
            if (mine !== drawing) return;
            const elements = turns.filter((turn) => wanted.some(({ i }) => i === turn.i)).map((turn) => opened.renderer.turn(turn, opened.turns[turn.i]));
            if (direction === "down") {
                transcript.append(...elements);
                opened.end = to;
            } else {
                const below = transcript.scrollHeight - transcript.scrollTop;
                transcript.prepend(...elements);
                opened.first = from;
                transcript.scrollTop = transcript.scrollHeight - below; // what the user reads stays where it is
            }
            if (transcript.childElementCount === 0 && !hasMore("down") && !hasMore("up")) {
                transcript.append(element("div", "log-nothing", t("logs.filter.nothing")));
            }
            mark();
        }
    } catch (error) {
        if (mine === drawing) notify(error.message, { tone: "danger" });
    }
}

const hasMore = (direction) => session && (direction === "down" ? session.end < session.turns.length : session.first > 0);
const needsMore = (direction) =>
    direction === "down" ? transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < NEAR_END : transcript.scrollTop < NEAR_END / 3;

/** Brings a turn to the top. In "Errors only" it may not be there; then the next one that is. */
async function goTo(i) {
    if (!session) return;
    if (i < session.first || i >= session.end) await drawFrom(i);
    const target = turnElement(i) ?? [...transcript.querySelectorAll(".turn")].find((turn) => Number(turn.dataset.i) > i);
    target?.scrollIntoView({ block: "start" });
}

/** The turn at the top of the view. */
export function currentTurn() {
    if (!session) return 0;
    const top = transcript.getBoundingClientRect().top;
    let current = session.first;
    for (const turn of transcript.querySelectorAll(".turn")) {
        if (turn.getBoundingClientRect().top - top > 40) break;
        current = Number(turn.dataset.i);
    }
    return current;
}

transcript.addEventListener("scroll", () => {
    if (!session) return;
    if (needsMore("down")) load("down");
    if (session.first > 0 && needsMore("up")) load("up");
    const current = currentTurn();
    if (outline.value !== current) outline.update({ value: current });
});

// ---- which parts are shown ----

for (const button of view.querySelectorAll("[data-filter]")) {
    button.addEventListener("click", () => {
        button.setAttribute("aria-pressed", String(!isShown(button)));
        transcript.classList.toggle(`hide-${button.dataset.filter}`, !isShown(button));
        load("down"); // less is shown, so there may be room for more
        mark();
    });
}
errorsOnly.addEventListener("click", async () => {
    const at = currentTurn();
    errorsOnly.setAttribute("aria-pressed", String(!isShown(errorsOnly)));
    transcript.classList.toggle("errors-only", isShown(errorsOnly));
    if (!session) return;
    await drawFrom(isShown(errorsOnly) ? 0 : at);
});

const setFolds = (isOpen) => {
    for (const details of transcript.querySelectorAll("details.fold")) {
        if (isOpen) openFold(details);
        else details.open = false;
    }
    mark();
};
byId("more").title = t("kit.more");
byId("more").setAttribute("aria-label", t("kit.more"));
new Menu({
    button: byId("more"),
    placement: "bottom-end",
    items: [
        { label: t("logs.expandAll.title"), name: "expand-all", onClick: () => setFolds(true) },
        { label: t("logs.collapseAll.title"), name: "collapse-all", onClick: () => setFolds(false) },
    ],
});
transcript.addEventListener("toggle", () => mark(), true); // what has opened may hold the searched text

// In a narrow window either the turns or the conversation are seen.
showOutline.addEventListener("click", () => {
    const isOpen = view.dataset.narrow !== "outline";
    view.dataset.narrow = isOpen ? "outline" : "";
    showOutline.setAttribute("aria-pressed", String(isOpen));
});

// ---- find ----

// The server finds the turns, in the whole log; the page marks the text in those that are drawn. The marks are
// highlights of the browser and change nothing in the page: see ::highlight in style.css.

const ranges = (query, root = transcript) => {
    const found = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
        const text = walker.currentNode.nodeValue.toLowerCase();
        for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + query.length)) {
            if (at + query.length > walker.currentNode.length) break; // a letter that is longer as a small one
            const range = new Range();
            range.setStart(walker.currentNode, at);
            range.setEnd(walker.currentNode, at + query.length);
            found.push(range);
        }
    }
    return found;
};

function mark() {
    if (session?.query) CSS.highlights.set("log-find", new Highlight(...ranges(session.query)));
    else CSS.highlights.delete("log-find");
}

function unmark() {
    CSS.highlights.delete("log-find");
    CSS.highlights.delete("log-find-current");
}

async function startFind() {
    const opened = session;
    if (!opened) return;
    const query = find.value.trim().toLowerCase();
    opened.query = query;
    opened.hits = [];
    opened.hit = -1;
    unmark();
    findInfo.textContent = query ? t("logs.find.progress") : "";
    if (query) {
        try {
            const { hits } = await request("find", { file: opened.file, query });
            if (session !== opened || opened.query !== query) return;
            opened.hits = hits;
            findInfo.textContent = hits.length ? "" : t("logs.find.none");
        } catch (error) {
            findInfo.textContent = "";
            notify(error.message, { tone: "danger" });
        }
    }
    for (const button of findButtons) button.disabled = opened.hits.length === 0;
    showTurns();
    mark();
    await stepFind(1);
}

/** To the next turn with the text, or the one before; after the last comes the first. */
async function stepFind(step) {
    const opened = session;
    if (!opened?.hits.length) return;
    opened.hit = opened.hit < 0 ? 0 : (opened.hit + step + opened.hits.length) % opened.hits.length;
    const i = opened.hits[opened.hit];
    findInfo.textContent = t("logs.find.position", { current: formatNumber(opened.hit + 1), total: formatNumber(opened.hits.length) });
    await goTo(i);
    const turn = turnElement(i);
    if (session !== opened || !turn) return;
    for (const details of turn.querySelectorAll("details.fold")) if (!details.open && isInFold(details, opened.query)) openFold(details);
    mark();
    const range = ranges(opened.query, turn).find((place) => place.startContainer.parentElement.checkVisibility());
    CSS.highlights.delete("log-find-current");
    if (!range) return; // in a part that isn't shown, such as the name of a folder in the record
    CSS.highlights.set("log-find-current", new Highlight(range));
    range.startContainer.parentElement.scrollIntoView({ block: "center" });
}

find.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    if (session?.query && session.query === find.value.trim().toLowerCase() && session.hits.length) stepFind(event.shiftKey ? -1 : 1);
    else startFind();
});
find.addEventListener("input", () => !find.value && startFind());
find.title = t("logs.find.title");
byId("findPrev").addEventListener("click", () => stepFind(-1));
byId("findNext").addEventListener("click", () => stepFind(1));

// ---- a session that is still written ----

const slashes = (path) => path.replace(/\\/g, "/"); // the server writes them as the system does

onServerEvent(async (event) => {
    if (event.ev !== "append" || !session || slashes(event.file) !== slashes(session.file)) return;
    const opened = session;
    opened.header = event.header;
    opened.isLive = true;
    const wasAtEnd = opened.end >= opened.turns.length;
    opened.turns = [...opened.turns.slice(0, event.from), ...event.turns];
    showMeta();
    showTurns();
    if (!wasAtEnd) return;
    // The last turn may have grown: it is drawn again, and the new ones after it. Those that are on their way come first.
    await loading;
    if (session !== opened) return;
    const isAtBottom = transcript.scrollTop + transcript.clientHeight >= transcript.scrollHeight - 40;
    const place = transcript.scrollTop;
    for (const turn of transcript.querySelectorAll(".turn")) if (Number(turn.dataset.i) >= event.from) turn.remove();
    opened.end = Math.min(opened.end, event.from);
    await load("down");
    transcript.scrollTop = isAtBottom ? transcript.scrollHeight : place;
});

// ---- keys ----

/** j and k: next and previous turn; n and p: next and previous match; e and E: next and previous error. True when it was one of them. */
export function handleKey(key) {
    if (!session) return false;
    const current = currentTurn();
    if (key === "j") goTo(Math.min(session.turns.length - 1, current + 1));
    else if (key === "k") goTo(Math.max(0, current - 1));
    else if (key === "n") stepFind(1);
    else if (key === "p") stepFind(-1);
    else if (key === "e" || key === "E") {
        const next = key === "e" ? session.turns.find((turn) => turn.i > current && turn.errors) : session.turns.findLast((turn) => turn.i < current && turn.errors);
        if (next) goTo(next.i);
    } else return false;
    return true;
}

// ---- for app.js ----

export const onOpenLog = (callback) => (openLog = callback);
export const focusFind = () => find.select();
export function setShowsCost(value) {
    showsCost = value;
    if (session) showMeta();
}

// The parts of a turn as elements: prompts, answers, thinking, tool calls with their results, and what the system adds.
// What a part has folded away is made when it is opened for the first time.

import { icon, notify } from "../lib/ui-kit/core.js";
import { element, formatBytes, formatDate, formatDuration, formatNumber, formatTokens, tokenParts, tokenTotal } from "./format.js";
import { t } from "./i18n.js";
import { createViewer } from "./markdown.js";

const MAX_INPUT = 20000; // letters of the input of a tool
const MAX_DIFF_LINES = 3000;

/** The text of a folded part, by its <details>: what a search looks through to know which parts to open. */
const foldedTexts = new WeakMap();

export class TurnRenderer {
    /** `readRaw(refs)` brings the records of the log that an item was made from, `openLog(file)` opens the log of a subagent. */
    constructor({ folder, readRaw, openLog }) {
        this.folder = folder;
        this.readRaw = readRaw;
        this.openLog = openLog;
        this.viewers = [];
    }

    dispose() {
        for (const viewer of this.viewers.splice(0)) viewer.dispose();
    }

    /** `info` is the turn in the index of the session: its number, time and counts. */
    turn({ i, items }, info = {}) {
        const root = element("article", "turn");
        root.dataset.i = i;
        root.append(this.head(i, info));
        for (const item of items) root.append(this.item(item));
        return root;
    }

    head(i, info) {
        const head = element("header", "turn-head");
        const add = (text, tooltip, className) => {
            const part = element("span", className, text);
            if (tooltip) part.title = tooltip;
            head.append(part);
        };
        add(info.no ? t("logs.turn.number", { number: formatNumber(info.no) }) : t(i === 0 ? "logs.turn.sessionStart" : "logs.turn.continued"), "", "turn-number");
        if (info.ts) add(formatDate(info.ts));
        const duration = formatDuration(Date.parse(info.endTs) - Date.parse(info.ts));
        if (duration) add(duration);
        if (info.tools) add(t("logs.count.toolCalls", { count: info.tools }));
        if (tokenTotal(info.tokens)) add(`${formatTokens(tokenTotal(info.tokens))} ${t("logs.tokens")}`, tokenParts(info.tokens));
        if (info.errors) add(t("logs.count.errors", { count: info.errors }), "", "log-danger");
        return head;
    }

    item(item) {
        const root = element("div", `item k-${item.k}`);
        if (item.error || item.result?.error) root.classList.add("has-error");
        const build = { user: this.prompt, assistant: this.answer, thinking: this.thinking, tool: this.tool, toolResult: this.looseResult, divider: this.divider }[item.k] ?? this.meta;
        root.append(...build.call(this, item));
        if (item.refs?.length) root.append(this.rawButton(root, item));
        return root;
    }

    prompt(item) {
        const bubble = element("div", "bubble");
        if (item.label) bubble.append(element("div", "log-muted", item.label));
        bubble.append(this.markdown(item.text), ...cutNote(item));
        return [bubble];
    }

    answer(item) {
        return [this.markdown(item.text), ...cutNote(item)];
    }

    thinking(item) {
        const preview = item.text.replace(/[*`#_]+/g, "").replace(/\s+/g, " ").slice(0, 200);
        return [fold("thinking", { label: t("logs.filter.thinking"), detail: preview, text: item.text, body: () => [this.markdown(item.text), ...cutNote(item)] })];
    }

    tool(item) {
        const { result } = item;
        const input = typeof item.input === "string" ? item.input : (JSON.stringify(item.input, null, 2) ?? "");
        const took = result?.ts && item.ts ? Date.parse(result.ts) - Date.parse(item.ts) : 0;
        const logFile = result?.agentFile || item.agentFile;
        return [
            fold("tool", {
                tone: !result ? "" : result.error ? "danger" : "success",
                state: !result ? t("logs.content.noResult") : t(result.error ? "logs.content.resultError" : "logs.content.result"),
                label: item.name || t("logs.content.tool"),
                detail: item.summary,
                end: took >= 1000 ? formatDuration(took) : "",
                text: [input, result?.text, item.diff?.lines.map((line) => line.s).join("\n")].join("\n"),
                body: () => [
                    ...(item.diff ? [diff(item.diff)] : []),
                    // A patch that came as a plain text is the diff above.
                    ...(item.diff && typeof item.input === "string"
                        ? []
                        : [element("div", "part-label", t("logs.content.input")), code(input.length > MAX_INPUT ? input.slice(0, MAX_INPUT) + "\n…" : input)]),
                    element("div", "part-label", t(!result ? "logs.content.noResult" : result.error ? "logs.content.resultError" : "logs.content.result")),
                    ...(result ? [code(result.text || t("logs.content.empty"), result.error), ...cutNote(result)] : []),
                    ...(logFile ? [this.subagentButton(logFile)] : []),
                ],
            }),
        ];
    }

    /** The result of a tool that was called in another window of turns. */
    looseResult(item) {
        const preview = (item.text || "").replace(/\s+/g, " ").slice(0, 200);
        return [
            fold("tool", {
                tone: item.error ? "danger" : "success", state: t(item.error ? "logs.content.resultError" : "logs.content.result"),
                label: t("logs.content.toolResult"), detail: preview, text: item.text, body: () => [code(item.text, item.error), ...cutNote(item)],
            }),
        ];
    }

    divider(item) {
        const line = element("div", "log-divider");
        const isSummary = item.kind === "compact" && item.text?.length > 20;
        if (!isSummary) {
            line.append(element("span", "", item.kind === "model" ? t("logs.content.model", { model: item.text }) : item.kind === "compact" ? t("logs.content.compacted") : item.text));
            return [line];
        }
        return [line, fold("", { label: t("logs.content.compactedSummary"), text: item.text, body: () => [this.markdown(item.text), ...cutNote(item)] })];
    }

    meta(item) {
        const label = item.label || t("logs.content.meta");
        if (!item.text) return [element("div", "log-muted", label)];
        return [fold("", { label, detail: item.text.replace(/\s+/g, " ").slice(0, 200), text: item.text, body: () => [code(item.text), ...cutNote(item)] })];
    }

    markdown(text) {
        const viewer = createViewer(text || "", () => this.folder);
        this.viewers.push(viewer);
        return viewer.mount();
    }

    subagentButton(file) {
        const button = element("button", "pk-button subagent", t("logs.content.openSubagent"));
        button.title = file;
        button.prepend(icon("open-link"));
        button.addEventListener("click", () => this.openLog(file));
        return button;
    }

    rawButton(root, item) {
        const button = element("button", "pk-icon-button raw-button");
        button.type = "button";
        button.dataset.size = "small";
        button.title = t("logs.raw.title");
        button.setAttribute("aria-label", button.title);
        button.setAttribute("aria-pressed", "false");
        button.append("{ }"); // as the note about a text that was cut calls it
        let shown = null;
        button.addEventListener("click", async () => {
            if (shown) {
                shown.remove();
                shown = null;
            } else {
                shown = code("…");
                shown.classList.add("raw");
                root.append(shown);
                const mine = shown;
                try {
                    const records = await this.readRaw(item.refs);
                    mine.textContent = records
                        .map(({ text, truncated }) => text + (truncated ? "\n" + t("logs.content.rawTruncated", { size: formatBytes(truncated) }) : ""))
                        .join("\n\n");
                } catch (error) {
                    notify(error.message, { tone: "danger" });
                    mine.remove();
                    if (shown === mine) shown = null;
                }
            }
            button.setAttribute("aria-pressed", String(shown !== null));
        });
        return button;
    }
}

/** A line that opens what is below it. `tone` and `state` are for the dot before it, `text` is what a search finds in it. */
function fold(className, { tone, state, label, detail, end, text, body }) {
    const root = element("details", `fold ${className}`.trim());
    const line = element("summary");
    line.append(icon("chevron-right"));
    if (state) {
        const dot = element("span", "pk-dot");
        if (tone) dot.dataset.tone = tone;
        dot.title = state;
        dot.setAttribute("role", "img");
        dot.setAttribute("aria-label", state);
        line.append(dot);
    }
    line.append(element("span", "fold-label", label));
    if (detail) line.append(element("span", "fold-detail", detail));
    if (end) line.append(element("span", "fold-end", end));
    const content = element("div", "fold-body");
    root.append(line, content);
    root.addEventListener("toggle", () => root.open && fillFold(root));
    foldedTexts.set(root, { text: (text || "").toLowerCase(), fill: () => content.append(...body()) });
    return root;
}

function fillFold(details) {
    const folded = foldedTexts.get(details);
    folded?.fill?.();
    if (folded) folded.fill = undefined;
}

/** Opens a part, with its content there at once; the event "toggle" comes later. */
export function openFold(details) {
    fillFold(details);
    details.open = true;
}

export const isInFold = (details, query) => foldedTexts.get(details)?.text.includes(query) ?? false;

function code(text, isError) {
    return element("pre", isError ? "code log-danger" : "code", text);
}

const cutNote = (item) =>
    item.truncated ? [element("div", "cut-note", t("logs.content.truncated", { shown: formatNumber(item.text.length), total: formatNumber(item.truncated) }))] : [];

const DIFF_CLASS = { "+": "add", "-": "del", h: "hunk" };

function diff({ file, lines }) {
    const root = element("div", "diff");
    if (file) root.append(element("div", "diff-file", file));
    for (const line of lines.slice(0, MAX_DIFF_LINES)) root.append(element("div", DIFF_CLASS[line.t] ?? "", line.s));
    if (lines.length > MAX_DIFF_LINES) root.append(element("div", "diff-file", t("logs.content.moreLines", { count: formatNumber(lines.length - MAX_DIFF_LINES) })));
    return root;
}

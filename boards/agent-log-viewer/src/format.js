// Numbers, dates, names and prices as texts, and small elements made of them.

import { locale, t } from "./i18n.js";

export const byId = (id) => document.getElementById(id);

export function element(tag, className = "", text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

// ---- numbers and dates ----

const numbers = new Intl.NumberFormat(locale);
export const formatNumber = (value) => numbers.format(value);

export function formatTokens(value) {
    if (!value) return "0";
    if (value >= 1e9) return (value / 1e9).toFixed(2) + "B";
    if (value >= 1e6) return (value / 1e6).toFixed(1) + "M";
    if (value >= 1e3) return (value / 1e3).toFixed(1) + "k";
    return String(value);
}

export function formatBytes(value) {
    if (value >= 1 << 30) return (value / (1 << 30)).toFixed(1) + " GB";
    if (value >= 1 << 20) return (value / (1 << 20)).toFixed(1) + " MB";
    if (value >= 1 << 10) return Math.round(value / (1 << 10)) + " KB";
    return value + " B";
}

export function formatDuration(ms) {
    if (!ms || ms < 0) return "";
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return seconds + "s";
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return minutes + "m";
    const hours = Math.floor(minutes / 60);
    return hours < 48 ? hours + "h " + (minutes % 60) + "m" : Math.round(hours / 24) + "d";
}

const dateFormat = new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" });
const weekdayFormat = new Intl.DateTimeFormat(locale, { weekday: "short", year: "numeric", month: "short", day: "numeric" });
const timeFormat = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });

export const formatDate = (iso) => (iso ? `${dateFormat.format(new Date(iso))} ${timeFormat.format(new Date(iso))}` : "");
export const formatDay = (iso) => (iso ? weekdayFormat.format(new Date(iso)) : "");

/** The day as YYYY-MM-DD in the time zone of the user, by which groups and the chart go. */
export function localDay(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

// ---- names ----

export const baseName = (path) => String(path || "").split(/[\\/]/).filter(Boolean).pop() || "";
export const agentLabel = (format) => (format === "claude" ? t("logs.agent.claude") : format === "codex" ? t("logs.agent.codex") : "?");

/** A dot in the colour of the agent and its name: "Claude Code", or "Claude Code, subagent". */
export function agentElement({ format, isSubagent }, className = "") {
    const dot = element("span", "pk-dot");
    dot.dataset.agent = format;
    const root = element("span", className);
    root.append(dot, ` ${agentText({ format, isSubagent })}`);
    return root;
}
export const agentText = ({ format, isSubagent }) => agentLabel(format) + (isSubagent ? `, ${t("logs.subagent")}` : "");

// ---- tokens and prices ----

export const tokenTotal = (tokens) => (tokens ? tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite : 0);

/** The parts of a number of tokens, one in a line, for a tooltip. */
export const tokenParts = (tokens) =>
    tokens
        ? [["input", "logs.tokens.input"], ["output", "logs.column.output"], ["cacheRead", "logs.tokens.cacheRead"], ["cacheWrite", "logs.tokens.cacheWrite"]]
              .map(([part, key]) => `${t(key)} ${formatNumber(tokens[part])}`)
              .join("\n")
        : "";

// US dollars for a million tokens: input, output, cache read, cache write. By the beginning of the name of the model.
// An estimate: subscriptions aren't billed per token, so a price is only shown when the setting "showCost" is on.
const PRICES = [
    ["claude-opus", [5, 25, 0.5, 6.25]],
    ["claude-fable", [5, 25, 0.5, 6.25]],
    ["claude-sonnet", [3, 15, 0.3, 3.75]],
    ["claude-haiku", [1, 5, 0.1, 1.25]],
    ["gpt-5", [1.25, 10, 0.125, 0]],
];

/** The price in dollars, or null when no model is known. */
export function costOf(tokensByModel) {
    let dollars = null;
    for (const [model, tokens] of Object.entries(tokensByModel || {})) {
        const price = PRICES.find(([prefix]) => model.startsWith(prefix))?.[1];
        if (!price) continue;
        dollars ??= 0;
        dollars += (tokens.input * price[0] + tokens.output * price[1] + tokens.cacheRead * price[2] + tokens.cacheWrite * price[3]) / 1e6;
    }
    return dollars;
}
export const formatCost = (dollars) => (dollars === null ? "" : "$" + dollars.toFixed(2));

// Small elements that several parts of the page have.

import { icon, notify } from "../lib/ui-kit/core.js";
import { t } from "./i18n.js";

export const byId = (id) => document.getElementById(id);

export function element(tag, className = "", text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export function tag(text, tone) {
    const node = element("span", "pk-tag", text);
    if (tone) node.dataset.tone = tone;
    return node;
}

/** The sign of a kind: a full diamond has something in it, an empty one is a value, and ƒ is a method. */
export function signOf(kind) {
    if (kind === "help") return icon("question");
    const sign = element("span", "av-sign", { node: "◆", method: "ƒ" }[kind] ?? "◇");
    sign.dataset.kind = kind;
    sign.setAttribute("aria-hidden", "true");
    return sign;
}

/** A button that copies what `text()` returns, and shows for a moment that it has. */
export function startCopyButton(button, text) {
    button.addEventListener("click", async () => {
        try {
            await navigator.clipboard.writeText(text());
        } catch (error) {
            notify(t("copy.failed"), { tone: "danger" });
            return;
        }
        button.replaceChildren(icon("check"));
        setTimeout(() => button.replaceChildren(icon("copy")), 1400);
    });
}

// ---- values ----

// Keys, texts, words and numbers of a JSON text, as JSON.stringify writes it.
const JSON_PARTS = /("(?:\\.|[^"\\])*")(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
/** A longer text has no colours: each is an element, and the browser would be busy with them for seconds. */
const MAX_COLOURED = 200_000;

export const valueText = (value) => (typeof value === "string" ? value : value === undefined ? "undefined" : JSON.stringify(value, null, 2));

/** A text as it is, because it is no JSON for an agent either; anything else as JSON with colours. */
export function showValue(target, value) {
    const text = valueText(value);
    if (typeof value === "string" || text.length > MAX_COLOURED) {
        target.textContent = text;
        return;
    }
    const parts = [];
    let end = 0;
    for (const match of text.matchAll(JSON_PARTS)) {
        const [whole, quoted, colon = ""] = match;
        const word = quoted ?? whole;
        const kind = quoted ? (colon ? "key" : "text") : /^[tfn]/.test(word) ? "word" : "number";
        parts.push(text.slice(end, match.index), element("span", `av-json-${kind}`, word), colon);
        end = match.index + whole.length;
    }
    target.replaceChildren(...parts, text.slice(end));
}

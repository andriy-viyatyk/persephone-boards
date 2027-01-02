// Small elements that several parts of the page have. What comes from a file is only ever set as text.

import { icon, notify } from "../lib/ui-kit/core.js";
import { t } from "./i18n.js";

export const byId = (id) => document.getElementById(id);

export const errorText = (error) => error?.message || String(error);

export function element(tag, className = "", text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/** The sign of a state. The word that says the same has to stand beside it. */
export function dot(tone) {
    const node = element("span", "pk-dot");
    node.dataset.tone = tone;
    return node;
}

/** Copies `text`, and shows for a moment that it has. With a `label` it is a normal button. */
export function copyButton(text, label) {
    const button = element("button", label ? "pk-button" : "pk-icon-button cv-copy");
    const content = (name) => button.replaceChildren(icon(name), ...(label ? [label] : []));
    button.type = "button";
    button.dataset.name = "copy";
    if (!label) {
        button.title = t("action.copy");
        button.setAttribute("aria-label", button.title);
    }
    content("copy");
    button.addEventListener("click", async () => {
        try {
            await window.persephone.clipboard.writeText(text);
        } catch (error) {
            notify(t("toast.copy.error", { error: errorText(error) }), { tone: "danger" });
            return;
        }
        content("check");
        setTimeout(() => content("copy"), 1400);
    });
    return button;
}

/** A value of one or more lines, with its copy button. */
export function value(text, className = "") {
    const node = element("div", `cv-value ${className}`);
    const shown = element("span");
    // A fingerprint may go on in the next line between two bytes, but not within one.
    for (const part of text.split(/(?<=\b[0-9A-F]{2}:)/)) shown.append(part, element("wbr"));
    node.append(shown, copyButton(text));
    return node;
}

/** Names with their values below a title. A value is a text or an element; a row without one isn't shown. */
export function section(title, rows) {
    const list = element("dl", "cv-rows");
    for (const [name, content] of rows) {
        if (!content) continue;
        const row = element("div", "cv-row");
        const term = element("dt");
        const description = element("dd");
        term.append(...[name].flat());
        description.append(...[typeof content === "string" ? value(content) : content].flat());
        row.append(term, description);
        list.append(row);
    }
    if (!list.firstChild) return [];
    const node = element("section", "cv-section");
    if (title) node.append(element("h2", "", title));
    node.append(list);
    return [node];
}

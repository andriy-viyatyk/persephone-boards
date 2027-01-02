// Small elements that several parts of the page have. What comes from a file is only ever set as text.

import { icon, notify } from "../lib/ui-kit/core.js";
import { formatEntropy } from "./format.js";
import { t } from "./i18n.js";

export const byId = (id) => document.getElementById(id);

export const errorText = (error) => error?.message || String(error);

export function element(tag, className = "", ...content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...content);
    return node;
}

export async function copyText(text) {
    try {
        await window.persephone.clipboard.writeText(text);
        return true;
    } catch (error) {
        notify(t("toast.copy.error", { error: errorText(error) }), { tone: "danger" });
        return false;
    }
}

/** Copies `text`, and shows for a moment that it has. */
export function copyButton(text, className = "") {
    const button = element("button", `pk-icon-button ${className}`, icon("copy"));
    button.type = "button";
    button.dataset.name = "copy";
    button.title = t("action.copy");
    button.setAttribute("aria-label", button.title);
    button.addEventListener("click", async () => {
        if (!(await copyText(text))) return;
        button.replaceChildren(icon("check"));
        setTimeout(() => button.replaceChildren(icon("copy")), 1400);
    });
    return button;
}

/** A value with its copy button, which lies over the end of the text. */
export const value = (text, className = "") => element("div", `pe-value ${className}`, element("span", "", text), copyButton(text, "pe-copy"));

/**
 * Names with their values below a title. A value is a text, a number or an element; a row without one isn't shown, and a title without rows neither.
 * A value without a name has the whole width.
 */
export function section(title, rows) {
    const shown = rows.filter(([, content]) => content !== undefined && content !== null && content !== "");
    if (!shown.length) return [];
    const list = element("dl", "pe-rows");
    for (const [name, content] of shown) {
        const description = element("dd", "", content instanceof Element ? content : value(String(content)));
        list.append(element("div", "pe-row", ...(name ? [element("dt", "", name)] : []), description));
    }
    return [element("section", "pe-section", ...(title ? [element("h3", "", title)] : []), list)];
}

/** A sentence about what is beside it. With `isWarning` it has a sign, and is meant to be seen first. */
export function note(text, isWarning = false) {
    const node = element("p", "pe-note", ...(isWarning ? [icon("warning")] : []), element("span", "", text));
    node.toggleAttribute("data-warning", isWarning);
    return node;
}

/** The sections of a part, in one column or in two, depending on the room. */
export function sheet(...sections) {
    const node = element("div", "pe-sheet", element("div", "pe-flow", ...sections));
    node.tabIndex = 0; // to scroll with the keyboard
    return node;
}

/** How random the bytes are, 0 to 8, as a number and a bar. */
export function entropyMeter(entropy) {
    const bar = element("progress", "pk-progress");
    bar.max = 8;
    bar.value = entropy;
    const node = element("span", "pe-entropy", element("span", "", formatEntropy(entropy)), bar);
    if (entropy > window.PEParser.HIGH_ENTROPY) {
        node.dataset.high = "";
        bar.dataset.tone = "warning";
        node.title = t("note.entropy");
    }
    return node;
}

/** The field for a search in a part. */
export function searchField() {
    const input = element("input");
    input.type = "search";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = t("kit.search");
    input.setAttribute("aria-label", input.placeholder);
    input.dataset.name = "search";
    return { input, field: element("label", "pk-input pe-search", icon("search"), input) };
}

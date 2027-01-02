// Small elements that several parts of the page have. What comes from a file is only ever set as text.

import { icon, notify } from "../lib/ui-kit/core.js";
import { formatNumber } from "./format.js";
import { t } from "./i18n.js";

// Characters that nobody sees, or that turn the text around, and long gaps. Equal ones in a row are one match.
const UNSEEN = /([\x00-\x1f\x7f-\x9f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff])\1*| {10,}/g;

export const byId = (id) => document.getElementById(id);

export const errorText = (error) => error?.message || String(error);

export function element(tag, className = "", ...content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...content);
    return node;
}

export function tag(text, tone = "") {
    const node = element("span", "pk-tag", text);
    if (tone) node.dataset.tone = tone;
    return node;
}

/** The text in parts, with a sign for what is otherwise not seen: a shortcut can hide a command, or the end of a name, with it. */
export function visible(text) {
    const parts = [];
    let end = 0;
    for (const match of text.matchAll(UNSEEN)) {
        const code = "U+" + match[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, "0");
        parts.push(text.slice(end, match.index), element("span", "sv-unseen", match[0].length > 1 ? `${code} × ${formatNumber(match[0].length)}` : code));
        end = match.index + match[0].length;
    }
    return [...parts, text.slice(end)].filter(Boolean);
}

/** Copies `text`, and shows for a moment that it has. */
function copyButton(text) {
    const button = element("button", "pk-icon-button sv-copy", icon("copy"));
    button.type = "button";
    button.dataset.name = "copy";
    button.title = t("copy.title");
    button.setAttribute("aria-label", button.title);
    button.addEventListener("click", async () => {
        try {
            await window.persephone.clipboard.writeText(text);
        } catch (error) {
            notify(t("toast.copy.error", { error: errorText(error) }), { tone: "danger" });
            return;
        }
        button.replaceChildren(icon("check"));
        setTimeout(() => button.replaceChildren(icon("copy")), 1400);
    });
    return button;
}

/** A text with its copy button, which lies over the end of it. `more` is a second, lighter line, and not copied. */
export function value(text, { isCode = false, more = "" } = {}) {
    return element("div", "sv-value", element("span", isCode ? "sv-code" : "", ...visible(text)), ...(more ? [element("span", "sv-muted", more)] : []), copyButton(text));
}

/** A path or an id. Nothing, when there is none. */
export const code = (text, more) => (text ? value(text, { isCode: true, more }) : undefined);

/** Yes, no, and other words of the board itself, which nobody copies. */
export const word = (text) => element("span", "", text);

export const tags = (names) => (names.length ? element("div", "sv-tags", ...names.map((name) => tag(name))) : undefined);

/** Names of properties are long, and have no spaces: a line may end before a capital letter. */
const breakable = (name) => name.split(/(?<=[a-z.])(?=[A-Z])/).flatMap((part, index) => (index ? [element("wbr"), part] : [part]));

/**
 * Names with their values below a title. A value is a text or an element; a row without one isn't shown, and a title without rows neither.
 * A value without a name has the whole width.
 */
export function section(title, rows, { note: text = "" } = {}) {
    const shown = rows.filter(([, content]) => content !== undefined && content !== null && content !== "");
    if (!shown.length) return [];
    const list = element("dl", "sv-rows");
    for (const [name, content] of shown) {
        list.append(element("div", "sv-row", ...(name ? [element("dt", "", ...breakable(name))] : []), element("dd", "", content instanceof Element ? content : value(content))));
    }
    const node = element("section", "sv-section", element("h2", "", title), ...(text ? [note(text)] : []), list);
    node.toggleAttribute("data-long", shown.length > 12); // may go on in the next column
    return [node];
}

/** A sentence about what is beside it. With `isWarning` it has a sign, and is meant to be seen first. */
export function note(text, isWarning = false) {
    const node = element("p", "sv-note", ...(isWarning ? [icon("warning")] : []), element("span", "", text));
    node.toggleAttribute("data-warning", isWarning);
    return node;
}

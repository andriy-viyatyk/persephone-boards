// Small elements that several parts of the page have. What comes from a file is only ever set as text.

import { icon, notify } from "../lib/ui-kit/core.js";
import { locale, t } from "./i18n.js";

const LONG = 50;

export const byId = (id) => document.getElementById(id);

export const errorText = (error) => error?.message || String(error);

const numbers = new Intl.NumberFormat(locale);
export const showNumber = (number) => numbers.format(number);

export function element(tag, className = "", text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/** Copies `text`, and shows for a moment that it has. */
function copyButton(text) {
    const button = element("button", "pk-icon-button fv-copy");
    button.type = "button";
    button.dataset.name = "copy";
    button.title = t("copy");
    button.setAttribute("aria-label", button.title);
    button.append(icon("copy"));
    button.addEventListener("click", async () => {
        try {
            await window.persephone.clipboard.writeText(text);
        } catch (error) {
            notify(t("copyFailed", { error: errorText(error) }), { tone: "danger" });
            return;
        }
        button.replaceChildren(icon("check"));
        setTimeout(() => button.replaceChildren(icon("copy")), 1400);
    });
    return button;
}

/** Names with their values, each with a copy button. A value is a text or several; a row without one isn't shown. */
export function properties(rows) {
    const list = element("dl", "fv-rows");
    for (const [name, content] of rows) {
        const values = [content].flat().filter(Boolean);
        if (!values.length) continue;
        const row = element("div", "fv-row");
        row.toggleAttribute("data-long", values.some((text) => text.length > LONG || /\S{23}/.test(text))); // below its name then, over the whole width
        const description = element("dd");
        for (const text of values) {
            const value = element("div", "fv-value");
            value.append(element("span", "", text), copyButton(text));
            description.append(value);
        }
        row.append(element("dt", "", name), description);
        list.append(row);
    }
    return list;
}

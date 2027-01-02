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

/** Copies what `getText` returns, and shows for a moment that it has. */
export function copyButton(getText, title, name) {
    const button = element("button", "pk-icon-button");
    button.type = "button";
    button.dataset.name = name;
    button.title = title;
    button.setAttribute("aria-label", title);
    button.append(icon("copy"));
    button.addEventListener("click", async () => {
        try {
            await window.persephone.clipboard.writeText(getText());
        } catch (error) {
            notify(t("chess.error.copy", { error: error?.message || String(error) }), { tone: "danger" });
            return;
        }
        button.replaceChildren(icon("check"));
        setTimeout(() => button.replaceChildren(icon("copy")), 1400);
    });
    return button;
}

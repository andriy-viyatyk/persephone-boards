// Texts of the board in the language of the user, and those that the kit brings itself.

import { texts } from "../lib/ui-kit/core.js";

const { i18n } = window.persephone;

export const locale = window.persephone.locale.code;
export const t = (key, params) => i18n.t("aiExplorer." + key, params);

/** Call it once, before the first component of the kit is made. */
export function translatePage() {
    const text = (key) => i18n.t(key);
    document.documentElement.lang = locale;
    for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = text(element.dataset.i18n);
    for (const element of document.querySelectorAll("[data-i18n-title]")) {
        element.title = text(element.dataset.i18nTitle);
        element.setAttribute("aria-label", element.title);
    }
    for (const element of document.querySelectorAll("[data-i18n-label]")) {
        element.placeholder = text(element.dataset.i18nLabel);
        element.setAttribute("aria-label", element.placeholder);
    }
    // Those of the kit have the same names in lang/, with “kit.” before them. Only what this board can show is there.
    for (const name of Object.keys(texts)) {
        const key = "kit." + name;
        if (i18n.has(key)) texts[name] = i18n.t(key, { count: "{count}", all: "{all}" }); // the kit fills these in itself
    }
}

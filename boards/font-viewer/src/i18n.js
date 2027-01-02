// Texts of the board in the language of the user, and those that the kit brings itself.

import { texts } from "../lib/ui-kit/core.js";

const { i18n } = window.persephone;

export const locale = window.persephone.locale?.code || "en";
export const t = (key, params) => i18n.t(key, params);

const TARGETS = {
    i18n: (element, text) => (element.textContent = text),
    i18nAria: (element, text) => element.setAttribute("aria-label", text),
    i18nTitle: (element, text) => {
        element.title = text;
        element.setAttribute("aria-label", text);
    },
    i18nLabel: (element, text) => {
        element.placeholder = text;
        element.setAttribute("aria-label", text);
    },
};

/** Call it once, before the first component of the kit is made. */
export function translatePage() {
    document.documentElement.lang = locale;
    for (const element of document.querySelectorAll("[data-i18n], [data-i18n-aria], [data-i18n-title], [data-i18n-label]")) {
        for (const [name, write] of Object.entries(TARGETS)) if (element.dataset[name]) write(element, t(element.dataset[name]));
    }
    // Those of the kit have the same names in lang/, with “kit.” before them. Only what this board can show is there.
    for (const name of Object.keys(texts)) if (i18n.has("kit." + name)) texts[name] = i18n.t("kit." + name, { count: "{count}" }); // the kit fills it in itself
}

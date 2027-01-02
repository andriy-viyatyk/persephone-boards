// Texts of the board in the language of the user, and those that the kit brings itself.

import { advancedTexts } from "../lib/ui-kit/advanced.js";
import { texts } from "../lib/ui-kit/core.js";

const { i18n, locale } = window.persephone;

export const t = (key, params) => i18n.t(key, params);
window.audioPlayerT = t; // for the scripts that aren't modules

/** Call it once, before the first component of the kit is made. */
export function translatePage() {
    document.documentElement.lang = locale?.code || "en";
    for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = t(element.dataset.i18n);
    for (const element of document.querySelectorAll("[data-i18n-title]")) {
        element.title = t(element.dataset.i18nTitle);
        element.setAttribute("aria-label", element.title);
    }
    for (const element of document.querySelectorAll("[data-i18n-label]")) {
        element.placeholder = t(element.dataset.i18nLabel);
        element.setAttribute("aria-label", element.placeholder);
    }
    for (const element of document.querySelectorAll("[data-i18n-aria-label]")) element.setAttribute("aria-label", t(element.dataset.i18nAriaLabel));
    // Those of the kit have the same names in lang/, with “kit.” before them. Only what this board can show is there.
    for (const all of [texts, advancedTexts]) {
        for (const name of Object.keys(all)) if (i18n.has("kit." + name)) all[name] = i18n.t("kit." + name, { count: "{count}", all: "{all}" }); // the kit fills these in itself
    }
}

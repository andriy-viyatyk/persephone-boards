// Texts of the board in the language of the user, and those that the kit brings itself.

import { advancedTexts } from "../lib/ui-kit/advanced.js";
import { texts } from "../lib/ui-kit/core.js";

const { i18n, locale } = window.persephone;
const language = locale?.code || "en";

export const t = (key, params) => i18n.t(key, params);
export const formatNumber = (number, options) => new Intl.NumberFormat(language, options).format(number);

/** Call it once, before the first component of the kit is made. */
export function translatePage() {
    document.documentElement.lang = language;
    for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = t(element.dataset.i18n);
    for (const element of document.querySelectorAll("[data-i18n-title]")) {
        element.title = t(element.dataset.i18nTitle);
        element.setAttribute("aria-label", element.title);
    }
    // Those of the kit have the same names in lang/, with “kit.” before them. Only what this board can show is there.
    for (const all of [texts, advancedTexts]) {
        for (const name of Object.keys(all)) if (i18n.has("kit." + name)) all[name] = i18n.t("kit." + name, { count: "{count}", number: "{number}", all: "{all}" }); // the kit fills them in itself
    }
}

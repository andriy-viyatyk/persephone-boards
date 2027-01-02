// Texts of the board in the language of the user, and those that the kit brings itself.

import { texts } from "../lib/ui-kit/core.js";

const { i18n } = window.persephone;

export const locale = window.persephone.locale?.code || "en";
export const t = (key, params) => i18n.t(key, params);

/** Call it once, before the first component of the kit is made. */
export function translatePage() {
    document.documentElement.lang = locale;
    for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = t(element.dataset.i18n);
    for (const element of document.querySelectorAll("[data-i18n-title]")) element.title = t(element.dataset.i18nTitle);
    for (const element of document.querySelectorAll("[data-i18n-label]")) element.setAttribute("aria-label", t(element.dataset.i18nLabel));
    // An icon button says it twice: to the mouse and to a screen reader.
    for (const element of document.querySelectorAll("[data-i18n-tip]")) {
        element.title = t(element.dataset.i18nTip);
        element.setAttribute("aria-label", element.title);
    }
    // Those of the kit have the same names in lang/, with “kit.” before them. Only what this board can show is there.
    for (const name of Object.keys(texts)) if (i18n.has("kit." + name)) texts[name] = i18n.t("kit." + name, { count: "{count}" }); // the kit fills it in itself
}

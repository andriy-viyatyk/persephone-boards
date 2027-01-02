// Texts of the board in the language of the user, and those that the kit brings itself.

import { advancedTexts } from "../lib/ui-kit/advanced.js";
import { gridTexts } from "../lib/ui-kit/av-grid.js";
import { texts } from "../lib/ui-kit/core.js";
import { dateDefaults, dateTexts } from "../lib/ui-kit/dates.js";
import { markdownTexts } from "../lib/ui-kit/markdown-viewer.js";

const { i18n } = window.persephone;

export const locale = window.persephone.locale.code;
export const t = (key, params) => i18n.t(key, params);

/** Call it once, before the first component of the kit is made. */
export function translatePage() {
    document.documentElement.lang = locale;
    for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = t(element.dataset.i18n);
    for (const element of document.querySelectorAll("[data-i18n-title]")) {
        element.title = t(element.dataset.i18nTitle);
        if (!element.dataset.i18n) element.setAttribute("aria-label", element.title);
    }
    for (const element of document.querySelectorAll("[data-i18n-label]")) {
        element.placeholder = t(element.dataset.i18nLabel);
        element.setAttribute("aria-label", element.placeholder);
    }

    dateDefaults.locale = locale;
    translateKit(texts, "kit.");
    translateKit(dateTexts, "kit.date.");
    translateKit(advancedTexts, "kit.advanced.");
    translateKit(gridTexts, "kit.grid.");
    translateKit(markdownTexts, "kit.markdown.");
}

/**
 * Replaces the texts of a package of the kit by those in lang/, which have the same names. Only those are there that this board can show:
 * nothing about editing, for example. What the kit makes with a function has one placeholder in lang/, {value}.
 */
function translateKit(kitTexts, prefix) {
    for (const [name, text] of Object.entries(kitTexts)) {
        const key = prefix + name;
        if (typeof text === "object") translateKit(text, key + ".");
        else if (!i18n.has(key)) continue;
        else if (typeof text === "function") kitTexts[name] = (value) => t(key, { value });
        else kitTexts[name] = t(key, PLACEHOLDERS);
    }
}

// The kit fills these in itself, so they stay as they are.
const PLACEHOLDERS = Object.fromEntries(["count", "all", "from", "to", "date"].map((name) => [name, `{${name}}`]));

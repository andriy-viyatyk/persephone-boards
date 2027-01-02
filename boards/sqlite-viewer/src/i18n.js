// Texts of the board in the language of the user, and those that the kit brings itself.

import { texts } from "../lib/ui-kit/core.js";

const { i18n } = window.persephone;

export const locale = window.persephone.locale?.code || "en";
export const t = (key, params) => i18n.t(key, params);

const numbers = new Intl.NumberFormat(locale);
export const formatNumber = (number) => numbers.format(number);

/**
 * Call it once, before the first component of the kit is made. `kits` are the texts of its packages besides the core, by the part of their name in
 * lang/: the list of the tables has none, and doesn't load them.
 */
export function translatePage(kits = {}) {
    document.documentElement.lang = locale;
    for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = t(element.dataset.i18n);
    for (const element of document.querySelectorAll("[data-i18n-title]")) {
        element.title = t(element.dataset.i18nTitle);
        element.setAttribute("aria-label", element.title);
    }
    for (const element of document.querySelectorAll("[data-i18n-label]")) {
        element.placeholder = t(element.dataset.i18nLabel);
        element.setAttribute("aria-label", element.placeholder);
    }
    translateKit(texts, "kit.");
    for (const [name, kitTexts] of Object.entries(kits)) translateKit(kitTexts, `kit.${name}.`);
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

// Numbers, sizes and dates as texts.

import { locale } from "./i18n.js";

const whole = new Intl.NumberFormat(locale);
const rounded = new Intl.NumberFormat(locale, { maximumSignificantDigits: 3 });
const fixed = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" });

export const formatNumber = (number) => whole.format(number);
export const formatEntropy = (number) => fixed.format(number);
export const formatDate = (time) => date.format(time) + " UTC";

/** A number of any size, also a BigInt, as the tools for programs write it. */
export const hex = (number, digits = 0) => "0x" + number.toString(16).toUpperCase().padStart(digits, "0");

/** 352 KB (360,448 B) */
export function formatBytes(bytes) {
    const exact = `${formatNumber(bytes)} B`;
    if (bytes < 1024) return exact;
    const power = Math.min(3, Math.floor(Math.log2(bytes) / 10));
    const amount = bytes / 1024 ** power;
    return `${amount < 1000 ? rounded.format(amount) : whole.format(Math.round(amount))} ${["B", "KB", "MB", "GB"][power]} (${exact})`;
}

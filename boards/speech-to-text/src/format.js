// Numbers as text, in the language of the user.

import { locale } from "./i18n.js";

const megabytes = new Intl.NumberFormat(locale, { style: "unit", unit: "megabyte", maximumSignificantDigits: 4, maximumFractionDigits: 1, roundingPriority: "lessPrecision" });
const seconds = new Intl.NumberFormat(locale, { style: "unit", unit: "second", unitDisplay: "short", minimumFractionDigits: 1, maximumFractionDigits: 1 });

// The unit stays in the line of its number.
export const formatBytes = (bytes) => megabytes.format(bytes / 1_000_000).replaceAll(" ", "\u00a0");
export const formatSeconds = (milliseconds) => seconds.format(milliseconds / 1000);

/** 75 → “1:15”. */
export function formatClock(value) {
    const whole = Math.max(0, Math.floor(value));
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

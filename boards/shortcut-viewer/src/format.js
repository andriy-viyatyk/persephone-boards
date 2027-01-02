// Numbers, sizes and dates as texts.

import { locale } from "./i18n.js";

const whole = new Intl.NumberFormat(locale);
const rounded = new Intl.NumberFormat(locale, { maximumSignificantDigits: 3 });
const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" });

export const formatNumber = (number) => whole.format(number);

export const hex = (number, digits = 0) => "0x" + (number >>> 0).toString(16).toUpperCase().padStart(digits, "0");

/** In the time of this computer. Nothing, when there is no date or it can't be one. */
export const formatDate = (time) => (time && !Number.isNaN(time.getTime()) ? date.format(time) : undefined);

/** The date of a shell item. Windows writes it there in UTC, other than the FAT file system. */
export const formatDosDate = (time) => time && formatDate(new Date(Date.UTC(time.year, time.month - 1, time.day, time.hour, time.min, time.sec)));

/** 352 KB (360,448 B) */
export function formatBytes(bytes) {
    const exact = `${formatNumber(bytes)} B`;
    if (bytes < 1024) return exact;
    const power = Math.min(3, Math.floor(Math.log2(bytes) / 10));
    const amount = bytes / 1024 ** power;
    return `${amount < 1000 ? rounded.format(amount) : whole.format(Math.round(amount))} ${["B", "KB", "MB", "GB"][power]} (${exact})`;
}

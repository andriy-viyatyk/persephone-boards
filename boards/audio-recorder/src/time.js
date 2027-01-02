// A position in the recording as text: 01:23.4, with hours only when there are some.

const pad = (value) => String(value).padStart(2, "0");

export function formatTime(seconds) {
    const tenths = Math.max(0, Math.round((Number(seconds) || 0) * 10));
    const hours = Math.floor(tenths / 36000);
    return `${hours ? `${pad(hours)}:` : ""}${pad(Math.floor(tenths / 600) % 60)}:${pad(Math.floor(tenths / 10) % 60)}.${tenths % 10}`;
}

/** Seconds, or NaN. “83.4” and “1:23.4” are the same. */
export function parseTime(value) {
    const text = String(value).trim();
    if (!text) return NaN;
    const parts = text.split(":").map(Number);
    if (parts.length > 3 || parts.some((part) => !Number.isFinite(part))) return NaN;
    return parts.reduce((sum, part) => sum * 60 + part, 0);
}

/** For the ruler: whole seconds, and tenths only where it has marks between them. */
export function formatMark(seconds, withTenths) {
    const whole = Math.floor(seconds + 1e-6);
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor(whole / 60);
    return `${hours ? `${hours}:${pad(minutes % 60)}` : minutes}:${pad(whole % 60)}${withTenths ? `.${Math.round((seconds - whole) * 10)}` : ""}`;
}

import { parseHref, validatePath, encodeHref } from "./paths.mjs";

export const FILE_WATCH_INTERVAL_MS = 10_000;
export const TREE_WATCH_INTERVAL_MS = 30_000;
export const WATCH_BACKOFF_CAP_MS = 120_000;
/** First poll of a folder watch seeded from a served listing: soon, so a change made while the page opened shows quickly. */
const FOLDER_FIRST_POLL_MS = 2_000;
const watches = new Map();
const publishing = new Map();
// The last listing served per folder, so a new folder watch starts from what the Explorer is showing
// rather than from its own first poll (a change between the two would otherwise never be reported).
const RECENT_LISTING_MS = 60_000;
const MAX_RECENT_LISTINGS = 200;
const recentListings = new Map();
let readStat, readList, shuttingDown = false;
const key = (kind, id, path) => JSON.stringify([kind, id.toLowerCase(), path]);
const safeCode = (e) => /^[a-z0-9-]{1,48}$/u.test(e?.code || "") ? e.code : "watch-error";

export function configureWatches(ops) { readStat = ops.stat; readList = ops.list; }
export function noteListing(connectionId, path, result) {
    const listingKey = JSON.stringify([String(connectionId).toLowerCase(), path]);
    recentListings.delete(listingKey);
    recentListings.set(listingKey, { at: Date.now(), value: signature(result) });
    if (recentListings.size > MAX_RECENT_LISTINGS) recentListings.delete(recentListings.keys().next().value);
}
function recentListing(connectionId, path) {
    const entry = recentListings.get(JSON.stringify([String(connectionId).toLowerCase(), path]));
    return entry && Date.now() - entry.at <= RECENT_LISTING_MS ? entry.value : null;
}
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function signature(result) {
    const rows = (Array.isArray(result?.items) ? result.items : []).map((item) => ({ name: item.name, kind: item.isDirectory ? "directory" : "file", size: item.size ?? null, mtime: item.mtime ?? null }));
    rows.sort((a, b) => a.name.localeCompare(b.name) || String(a.kind).localeCompare(String(b.kind)) || String(a.size).localeCompare(String(b.size)) || String(a.mtime).localeCompare(String(b.mtime)));
    return { rows, truncated: result?.truncated === true };
}
function stop(entry) {
    entry.active = false; entry.generation++; clearTimeout(entry.timer); entry.timer = null; entry.controller?.abort();
    if (watches.get(entry.key) === entry) watches.delete(entry.key);
}
function schedule(entry, delay = entry.interval) {
    if (!entry.active || shuttingDown || entry.timer || entry.paused || entry.publishing) return;
    const generation = entry.generation;
    entry.timer = setTimeout(() => { entry.timer = null; if (entry.active && generation === entry.generation) void poll(entry); }, delay);
    entry.timer.unref?.();
}
function backoff(entry) { entry.failures++; return Math.min(WATCH_BACKOFF_CAP_MS, entry.interval * 2 ** Math.min(entry.failures - 1, 20)); }
async function poll(entry) {
    if (!entry.active || shuttingDown || entry.paused) return;
    if (entry.running || entry.publishing) { schedule(entry); return; }
    const generation = entry.generation, controller = new AbortController(); entry.controller = controller; entry.running = true;
    try {
        const value = entry.kind === "file"
            ? await readStat({ url: entry.url }, entry.path, { signal: controller.signal })
            : signature(await readList(entry.config, entry.path, { signal: controller.signal }));
        if (!entry.active || generation !== entry.generation || entry.publishing) return;
        const normalized = entry.kind === "file" ? { exists: value?.exists === true, size: value?.size ?? null, mtime: value?.mtime ?? null } : value;
        entry.failures = 0;
        if (entry.baseline === null) entry.baseline = normalized;
        else if (!same(entry.baseline, normalized)) { entry.baseline = normalized; for (const fn of [...entry.listeners]) { try { fn("change"); } catch { /* Ignore consumer callback errors. */ } } }
        schedule(entry);
    } catch (e) {
        if (!entry.active || generation !== entry.generation || controller.signal.aborted) return;
        const code = safeCode(e);
        if (!entry.reported.has(code)) { entry.reported.add(code); console.warn(`[kudu] watch: ${code}`); }
        if (e?.internalCategory === "authentication" || ["auth-failed", "permission-denied"].includes(code)) { entry.paused = true; return; }
        schedule(entry, backoff(entry));
    } finally { entry.running = false; if (entry.controller === controller) entry.controller = null; }
}
function subscribe(kind, config, path, listener, url = null) {
    if (shuttingDown) return () => {};
    if (typeof listener !== "function") throw Object.assign(new Error("The Kudu watch callback is invalid."), { code: "invalid-watch" });
    const id = String(config?.connectionId || "");
    const itemKey = key(kind, id, path);
    let entry = watches.get(itemKey);
    if (!entry) {
        const pub = publishing.get(JSON.stringify([id.toLowerCase(), path]));
        entry = { key: itemKey, kind, config, path, url, interval: kind === "file" ? FILE_WATCH_INTERVAL_MS : TREE_WATCH_INTERVAL_MS,
            listeners: new Set(), baseline: null, active: true, paused: false, timer: null, controller: null, running: false,
            generation: 0, failures: 0, reported: new Set(), publishing: pub?.count || 0 };
        if (kind === "folder") entry.baseline = recentListing(id, path);
        watches.set(itemKey, entry);
    }
    entry.listeners.add(listener);
    if (!entry.timer && !entry.running && !entry.publishing) schedule(entry, entry.baseline === null ? 0 : FOLDER_FIRST_POLL_MS);
    let disposed = false;
    return () => { if (disposed) return; disposed = true; entry.listeners.delete(listener); if (!entry.listeners.size) stop(entry); };
}
export function subscribeFile(config, onChange) {
    const { connectionId, path } = parseHref(config?.url);
    return subscribe("file", { connectionId }, path, onChange, config.url);
}
export function subscribeFolder(config, path, onChange) {
    validatePath(path); encodeHref(config?.connectionId, path);
    return subscribe("folder", config, path, onChange);
}
export function beginPublishing(connectionId, path) {
    const id = String(connectionId).toLowerCase(), pubKey = JSON.stringify([id, path]);
    let pub = publishing.get(pubKey); if (!pub) { pub = { count: 0 }; publishing.set(pubKey, pub); }
    pub.count++;
    for (const entry of watches.values()) if (entry.kind === "file" && entry.path === path && entry.config.connectionId.toLowerCase() === id) {
        entry.publishing++; entry.generation++; clearTimeout(entry.timer); entry.timer = null; entry.controller?.abort();
    }
    let done = false;
    return (success) => {
        if (done) return; done = true; pub.count = Math.max(0, pub.count - 1);
        for (const entry of watches.values()) if (entry.kind === "file" && entry.path === path && entry.config.connectionId.toLowerCase() === id) {
            entry.publishing = Math.max(0, entry.publishing - 1);
            if (success) entry.baseline = null;
            if (!entry.publishing) { if (success) void poll(entry); else schedule(entry); }
        }
        if (!pub.count) publishing.delete(pubKey);
    };
}
export function resumeConnection(connectionId) {
    const id = String(connectionId).toLowerCase();
    for (const entry of watches.values()) if (entry.config.connectionId.toLowerCase() === id) { entry.paused = false; entry.failures = 0; if (!entry.timer && !entry.running && !entry.publishing) schedule(entry, 0); }
}
export function shutdownWatches() {
    if (shuttingDown) return; shuttingDown = true;
    for (const entry of watches.values()) { entry.active = false; entry.generation++; clearTimeout(entry.timer); entry.controller?.abort(); entry.listeners.clear(); }
    watches.clear(); publishing.clear();
}

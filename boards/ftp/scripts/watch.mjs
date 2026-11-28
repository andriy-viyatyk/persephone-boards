import { retainWatch } from "./sessions.mjs";
import { parseHref, encodeHref, validatePath, coded } from "./paths.mjs";

// Keep polling cadence and retry policy together for review.
export const FILE_WATCH_INTERVAL_MS = 2_000;
export const TREE_WATCH_INTERVAL_MS = 10_000;
export const WATCH_BACKOFF_CAP_MS = 60_000;

const connections = new Map();
const publishing = new Map();
let contentStat;
let treeList;
let shuttingDown = false;

export function configureWatches({ stat, list }) { contentStat = stat; treeList = list; }
const keyFor = (kind, path) => JSON.stringify([kind, path]);
const safeCode = (error) => /^[a-z0-9-]{1,48}$/u.test(error?.code || "") ? error.code : "watch-error";

function report(connection, error) {
    const code = safeCode(error);
    if (connection.reported.has(code)) return;
    connection.reported.add(code);
    console.warn(`[ftp] watch: ${code}`);
}
function backoff(entry) {
    entry.failures += 1;
    return Math.min(WATCH_BACKOFF_CAP_MS, entry.interval * (2 ** Math.min(entry.failures - 1, 20)));
}
function connectionFor(id) {
    let connection = connections.get(id);
    if (!connection) {
        connection = { id, paths: new Map(), retention: retainWatch(id), paused: false, reported: new Set() };
        connections.set(id, connection);
    }
    return connection;
}
function schedule(entry, delay = entry.interval) {
    if (!entry.active || shuttingDown || entry.timer || entry.connection.paused || entry.publishing) return;
    const generation = entry.generation;
    entry.timer = setTimeout(() => {
        entry.timer = null;
        if (entry.active && generation === entry.generation) void poll(entry);
    }, delay);
    entry.timer.unref?.();
}
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function normalizeFile(value) {
    return { exists: value?.exists === true,
        size: Number.isSafeInteger(value?.size) && value.size >= 0 ? value.size : null,
        mtime: typeof value?.mtime === "string" && value.mtime ? value.mtime : null };
}
function compare(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
function treeSignature(result) {
    const rows = (Array.isArray(result?.items) ? result.items : []).map((item) => ({
        name: String(item?.name ?? ""),
        kind: item?.linkKind ?? (item?.isDirectory ? "directory" : "file"),
        size: Number.isSafeInteger(item?.size) && item.size >= 0 ? item.size : null,
        mtime: typeof item?.mtime === "string" && item.mtime ? item.mtime : null,
    }));
    rows.sort((a, b) => compare(a.name, b.name) || compare(String(a.kind), String(b.kind))
        || compare(String(a.size), String(b.size)) || compare(String(a.mtime), String(b.mtime)));
    return { rows, truncated: result?.truncated === true };
}
function disposePath(entry) {
    if (!entry.active) return;
    entry.active = false;
    entry.generation += 1;
    clearTimeout(entry.timer); entry.timer = null;
    entry.controller?.abort(); entry.controller = null;
    entry.listeners.clear();
    const connection = entry.connection;
    connection.paths.delete(keyFor(entry.kind, entry.path));
    if (!connection.paths.size) {
        connections.delete(connection.id);
        connection.retention.release();
    }
}
function dropConnection(connection) {
    if (connections.get(connection.id) !== connection) return;
    for (const entry of [...connection.paths.values()]) {
        entry.active = false; entry.generation += 1;
        clearTimeout(entry.timer); entry.timer = null;
        entry.controller?.abort(); entry.controller = null;
        entry.listeners.clear();
    }
    connection.paths.clear(); connections.delete(connection.id); connection.retention.release();
}
async function poll(entry) {
    if (!entry.active || shuttingDown || entry.connection.paused) return;
    if (entry.publishing || entry.inFlight) { schedule(entry); return; }
    const token = entry.generation;
    const controller = new AbortController();
    entry.controller = controller;
    const request = entry.kind === "file"
        ? contentStat({ url: entry.url }, { signal: controller.signal }).then(normalizeFile)
        : treeList({ connectionId: entry.connection.id }, entry.path, { signal: controller.signal }).then(treeSignature);
    entry.inFlight = request;
    try {
        const value = await request;
        if (!entry.active || token !== entry.generation || entry.publishing) return;
        entry.failures = 0;
        if (entry.baseline === null) entry.baseline = value;
        else if (!same(entry.baseline, value)) {
            entry.baseline = value;
            for (const listener of [...entry.listeners]) {
                try { listener("change"); } catch { report(entry.connection, { code: "watch-listener-failed" }); }
            }
        }
        schedule(entry);
    } catch (error) {
        if (!entry.active || token !== entry.generation || controller.signal.aborted) return;
        report(entry.connection, error);
        if (error?.internalCategory === "unknown-connection" || error?.code === "unknown-connection") {
            dropConnection(entry.connection); return;
        }
        if (error?.internalCategory === "authentication" || ["auth-failed", "tls-untrusted", "cert-changed"].includes(safeCode(error))) {
            entry.connection.paused = true; return;
        }
        schedule(entry, backoff(entry));
    } finally {
        if (entry.inFlight === request) entry.inFlight = null;
        if (entry.controller === controller) entry.controller = null;
        if (entry.active && entry.pollPending && !entry.publishing && !entry.timer) {
            entry.pollPending = false;
            schedule(entry);
        }
    }
}
function add(kind, id, path, listener, url = null) {
    if (shuttingDown) return () => {};
    if (typeof listener !== "function") throw coded("invalid-watch", "The watch callback is invalid.");
    const connection = connectionFor(id);
    const key = keyFor(kind, path);
    let entry = connection.paths.get(key);
    if (!entry) {
        const pub = publishing.get(JSON.stringify([id, path]));
        entry = { kind, path, url, connection, interval: kind === "file" ? FILE_WATCH_INTERVAL_MS : TREE_WATCH_INTERVAL_MS,
            listeners: new Set(), baseline: null, active: true, timer: null, inFlight: null, controller: null,
            generation: 0, failures: 0, publishing: pub?.count || 0, publicationSequence: pub?.sequence || 0,
            pollPending: false };
        connection.paths.set(key, entry);
    }
    entry.listeners.add(listener);
    if (entry.baseline === null && !entry.timer && !entry.inFlight && !entry.publishing) schedule(entry, 0);
    let disposed = false;
    return () => {
        if (disposed) return;
        disposed = true; entry.listeners.delete(listener);
        if (!entry.listeners.size) disposePath(entry);
    };
}
export function subscribeFile(config, onChange) {
    const parsed = parseHref(config?.url);
    return add("file", parsed.connectionId.toLowerCase(), parsed.path, onChange,
        `ftp://${parsed.connectionId.toLowerCase()}${parsed.path.split("/").map(encodeURIComponent).join("/")}`);
}
export function subscribeFolder(config, path, onChange) {
    const id = config?.connectionId;
    const href = encodeHref(id, path); // validates UUID and provider path synchronously
    if (typeof onChange !== "function") throw coded("invalid-watch", "The watch callback is invalid.");
    validatePath(path);
    return add("tree", id.toLowerCase(), path, onChange, href);
}
export function beginPublishing(connectionId, path) {
    const id = String(connectionId).toLowerCase();
    const key = JSON.stringify([id, path]);
    let state = publishing.get(key);
    if (!state) { state = { count: 0, sequence: 0, dirty: false }; publishing.set(key, state); }
    state.count += 1;
    const entry = connections.get(id)?.paths.get(keyFor("file", path));
    if (entry?.active) {
        entry.publishing = state.count; entry.generation += 1;
        clearTimeout(entry.timer); entry.timer = null;
        entry.controller?.abort();
    }
    let ended = false;
    return (published) => {
        if (ended) return;
        ended = true;
        if (published) { state.sequence += 1; state.dirty = true; }
        state.count = Math.max(0, state.count - 1);
        const current = connections.get(id)?.paths.get(keyFor("file", path));
        if (current?.active) {
            current.publishing = state.count; current.publicationSequence = state.sequence;
            if (!state.count && state.dirty) {
                state.dirty = false;
                current.baseline = null;
                void poll(current); // refresh quietly; next failure follows ordinary retry handling
            } else if (!state.count) schedule(current);
        }
        if (!state.count) publishing.delete(key);
    };
}
export function resumeConnection(connectionId) {
    const connection = connections.get(String(connectionId).toLowerCase());
    if (!connection) return;
    connection.paused = false;
    for (const entry of connection.paths.values()) {
        entry.failures = 0;
        if (!entry.timer && !entry.inFlight && !entry.publishing) schedule(entry, 0);
    }
}
export function shutdownWatches() {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const connection of connections.values()) {
        for (const entry of connection.paths.values()) {
            entry.active = false; entry.generation += 1;
            clearTimeout(entry.timer); entry.timer = null;
            entry.controller?.abort(); entry.controller = null;
            entry.listeners.clear();
        }
        connection.paths.clear(); connection.retention.release();
    }
    connections.clear(); publishing.clear();
}

import { getConnection, identityOf, loadAuth } from "./connections.mjs";
import { ensureWatchSession, retainWatch } from "./sessions.mjs";
import { childPath, encodeHref, validatePath, MAX_HREF_LENGTH } from "./paths.mjs";

// Folder polling is intentionally slower than the open-file watcher.
export const TREE_WATCH_INTERVAL_MS = 10_000;
export const TREE_WATCH_BACKOFF_CAP_MS = 60_000;
const MAX_ITEMS = 5_000;
const STOP_RETRY_CODES = new Set(["host-key-changed", "host-key-untrusted", "auth-failed", "unknown-connection"]);
const connections = new Map();
let shuttingDown = false;

const safeCode = (error) => /^[a-z0-9-]{1,48}$/u.test(error?.code || "") ? error.code : "watch-error";
function report(connection, error) {
    const code = safeCode(error);
    if (connection.reported.has(code)) return;
    connection.reported.add(code);
    console.warn(`[ssh] tree watch: ${code}`);
}
function schedule(entry, delay = TREE_WATCH_INTERVAL_MS) {
    if (!entry.active || shuttingDown || entry.connection.paused || entry.timer) return;
    const token = entry.generation;
    entry.timer = setTimeout(() => {
        entry.timer = null;
        if (entry.active && token === entry.generation) void poll(entry);
    }, delay);
    entry.timer.unref?.();
}
function signature(rows) {
    const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
    rows.sort((a, b) => compare(a.name, b.name) || compare(String(a.kind), String(b.kind))
        || compare(String(a.size), String(b.size)) || compare(String(a.mtime), String(b.mtime)));
    return rows;
}
function connectionFor(id) {
    let connection = connections.get(id);
    if (!connection) {
        connection = { id, folders: new Map(), retention: retainWatch(id), paused: false, failures: 0, reported: new Set(), session: null };
        connections.set(id, connection);
    }
    return connection;
}
async function getSession(connection) {
    if (connection.session && connection.session.entry.transportGeneration === connection.session.transportGeneration
        && connection.session.entry.backend === connection.session.backend) return connection.session;
    const record = await getConnection(connection.id);
    if (connections.get(connection.id) !== connection) throw Object.assign(new Error("Watch ended."), { code: "watch-removed" });
    const session = await ensureWatchSession(record, loadAuth, identityOf(record));
    if (connections.get(connection.id) !== connection) throw Object.assign(new Error("Watch ended."), { code: "watch-removed" });
    connection.session = session;
    return session;
}
async function listing(entry) {
    const session = await getSession(entry.connection);
    if (!entry.active) return null;
    const transportGeneration = session.transportGeneration;
    const rows = await session.backend.readdir(entry.path);
    const seen = new Set();
    const items = [];
    let truncated = Boolean(rows.truncated);
    for (const row of rows) {
        if (!entry.active) return null;
        const name = row?.filename;
        if (typeof name !== "string" || !name || name === "." || name === ".." || /[\\/\0]/u.test(name) || seen.has(name)) continue;
        seen.add(name);
        const itemPath = childPath(entry.path, name);
        let attrs = row.attrs;
        const symlink = session.backend.isSymlink(attrs);
        if (symlink) {
            try { attrs = await session.backend.stat(itemPath); }
            catch (error) { if (error?.code === "file-not-found") continue; throw error; }
        }
        const directory = session.backend.isDirectory(attrs);
        if (encodeHref(entry.connection.id, itemPath).length > MAX_HREF_LENGTH) continue;
        if (items.length >= MAX_ITEMS) { truncated = true; break; }
        const metadata = session.backend.metadata(attrs);
        items.push({ name, kind: directory ? (symlink ? "directory-symlink" : "directory") : (symlink ? "file-symlink" : "file"),
            size: Number.isSafeInteger(metadata?.size) && metadata.size >= 0 ? metadata.size : null,
            mtime: typeof metadata?.mtime === "string" && metadata.mtime ? metadata.mtime : null });
    }
    if (!entry.active || session.entry.transportGeneration !== transportGeneration || session.entry.backend !== session.backend) return null;
    return { items: signature(items), truncated };
}
function emit(entry) {
    for (const listener of [...entry.listeners]) {
        try { listener("change"); } catch { report(entry.connection, { code: "watch-listener-failed" }); }
    }
}
function disposeFolder(entry) {
    if (!entry.active) return;
    entry.active = false; entry.generation += 1;
    clearTimeout(entry.timer); entry.timer = null;
    entry.listeners.clear();
    const connection = entry.connection;
    connection.folders.delete(entry.path);
    if (!connection.folders.size) {
        connections.delete(connection.id);
        connection.retention.release();
    }
}
function dropConnection(connection) {
    if (connections.get(connection.id) !== connection) return;
    for (const entry of connection.folders.values()) {
        entry.active = false; entry.generation += 1;
        clearTimeout(entry.timer); entry.timer = null; entry.listeners.clear();
    }
    connection.folders.clear(); connections.delete(connection.id); connection.retention.release();
}
async function poll(entry) {
    if (!entry.active || shuttingDown || entry.connection.paused) return;
    if (entry.inFlight) { schedule(entry); return; }
    const token = entry.generation;
    const request = listing(entry);
    entry.inFlight = request;
    try {
        const value = await request;
        if (!entry.active || token !== entry.generation) return;
        if (!value) { schedule(entry); return; }
        entry.failures = 0; entry.connection.failures = 0;
        if (entry.baseline === null) entry.baseline = value;
        else if (JSON.stringify(entry.baseline) !== JSON.stringify(value)) { entry.baseline = value; emit(entry); }
        schedule(entry);
    } catch (error) {
        if (!entry.active || token !== entry.generation) return;
        report(entry.connection, error);
        if (safeCode(error) === "unknown-connection") { dropConnection(entry.connection); return; }
        if (STOP_RETRY_CODES.has(safeCode(error))) { entry.connection.paused = true; return; }
        entry.failures += 1; entry.connection.failures += 1;
        const delay = Math.min(TREE_WATCH_BACKOFF_CAP_MS, TREE_WATCH_INTERVAL_MS * (2 ** Math.min(entry.failures - 1, 20)),
            TREE_WATCH_INTERVAL_MS * (2 ** Math.min(entry.connection.failures - 1, 20)));
        schedule(entry, delay);
    } finally { if (entry.inFlight === request) entry.inFlight = null; }
}
export function subscribeTree(config, path, onChange) {
    if (typeof onChange !== "function") throw Object.assign(new Error("The SSH tree watch callback is invalid."), { code: "invalid-watch" });
    validatePath(path);
    const id = config?.connectionId;
    if (typeof id !== "string" || !/^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/iu.test(id)) {
        throw Object.assign(new Error("This SSH connection is no longer saved."), { code: "unknown-connection" });
    }
    if (shuttingDown) return () => {};
    const connection = connectionFor(id.toLowerCase());
    let entry = connection.folders.get(path);
    if (!entry) {
        entry = { connection, path, listeners: new Set(), baseline: null, active: true, timer: null, inFlight: null, generation: 0, failures: 0 };
        connection.folders.set(path, entry);
    }
    entry.listeners.add(onChange);
    if (entry.baseline === null && !entry.timer && !entry.inFlight) schedule(entry, 0);
    let disposed = false;
    return () => { if (disposed) return; disposed = true; entry.listeners.delete(onChange); if (!entry.listeners.size) disposeFolder(entry); };
}
export function resumeTreeConnection(connectionId) {
    const connection = connections.get(String(connectionId).toLowerCase());
    if (!connection) return;
    connection.paused = false; connection.failures = 0;
    for (const entry of connection.folders.values()) { entry.failures = 0; if (!entry.timer && !entry.inFlight) schedule(entry, 0); }
}
export function shutdownTreeWatches() {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const connection of connections.values()) {
        for (const entry of connection.folders.values()) {
            entry.active = false; entry.generation += 1; clearTimeout(entry.timer); entry.timer = null; entry.listeners.clear();
        }
        connection.folders.clear(); connection.retention.release();
    }
    connections.clear();
}

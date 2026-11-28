import { getConnection, identityOf, loadAuth } from "./connections.mjs";
import { ensureWatchSession, retainWatch } from "./sessions.mjs";
import { validatePath } from "./paths.mjs";
import * as sftpOps from "./sftp-ops.mjs";

// Watch cadence and recovery tuning. Keep these values together for operational review.
export const WATCH_INTERVAL_MS = 2_000;
export const WATCH_BACKOFF_CAP_MS = 60_000;
export const WATCH_CONNECTION_CHECK_MS = 30_000;

const STOP_RETRY_CODES = new Set(["host-key-changed", "host-key-untrusted", "auth-failed", "unknown-connection"]);
const connections = new Map();
const publishingByPath = new Map();
let shuttingDown = false;

function publishKey(connectionId, path) { return JSON.stringify([String(connectionId).toLowerCase(), path]); }

function safeCode(error) {
    const code = typeof error?.code === "string" ? error.code : "watch-error";
    return /^[a-z0-9-]{1,48}$/u.test(code) ? code : "watch-error";
}

function report(entry, error) {
    const code = safeCode(error);
    if (entry.reported.has(code)) return;
    entry.reported.add(code);
    console.warn(`[ssh] watch: ${code}`);
}

function snapshot(attrs) {
    if (!Number.isSafeInteger(attrs?.size) || attrs.size < 0 || !Number.isFinite(attrs?.mtime) || attrs.mtime < 0) {
        const error = new Error("Invalid SFTP metadata.");
        error.code = "sftp-unavailable";
        throw error;
    }
    return { exists: true, size: attrs.size, mtime: attrs.mtime };
}

function sameSnapshot(a, b) {
    return a?.exists === b?.exists && (!a?.exists || (a.size === b.size && a.mtime === b.mtime));
}

function backoff(entry) {
    entry.failures += 1;
    return Math.min(WATCH_BACKOFF_CAP_MS, WATCH_INTERVAL_MS * (2 ** Math.min(entry.failures - 1, 20)));
}

function schedule(pathEntry, delay = WATCH_INTERVAL_MS) {
    if (!pathEntry.active || shuttingDown || pathEntry.timer) return;
    const generation = pathEntry.generation;
    pathEntry.timer = setTimeout(() => {
        pathEntry.timer = null;
        if (pathEntry.active && generation === pathEntry.generation) void poll(pathEntry);
    }, delay);
    pathEntry.timer.unref?.();
}

function connectionFor(id) {
    let entry = connections.get(id);
    if (!entry) {
        entry = { id, paths: new Map(), lease: retainWatch(id), session: null, generation: 0,
            checkTimer: null, checkFailures: 0, failures: 0, retryPaused: false, reported: new Set() };
        connections.set(id, entry);
        scheduleConnectionCheck(entry);
    }
    return entry;
}

function scheduleConnectionCheck(entry, delay = WATCH_CONNECTION_CHECK_MS) {
    if (shuttingDown || !entry.paths.size || entry.checkTimer) return;
    const generation = entry.generation;
    entry.checkTimer = setTimeout(async () => {
        entry.checkTimer = null;
        if (shuttingDown || generation !== entry.generation || !entry.paths.size) return;
        try {
            await getConnection(entry.id);
            if (generation === entry.generation) entry.checkFailures = 0;
            scheduleConnectionCheck(entry);
        } catch (error) {
            if (generation !== entry.generation) return;
            if (safeCode(error) === "unknown-connection") { dropConnection(entry); return; }
            report(entry, error);
            entry.checkFailures += 1;
            scheduleConnectionCheck(entry, Math.min(WATCH_BACKOFF_CAP_MS, WATCH_CONNECTION_CHECK_MS * (2 ** Math.min(entry.checkFailures - 1, 8))));
        }
    }, delay);
    entry.checkTimer.unref?.();
}

function dropConnection(entry) {
    if (connections.get(entry.id) !== entry) return;
    entry.generation += 1;
    clearTimeout(entry.checkTimer);
    entry.checkTimer = null;
    for (const pathEntry of entry.paths.values()) {
        pathEntry.active = false;
        pathEntry.generation += 1;
        clearTimeout(pathEntry.timer);
        pathEntry.timer = null;
        pathEntry.listeners.clear();
    }
    entry.paths.clear();
    connections.delete(entry.id);
    entry.lease.release();
}

async function getSession(entry) {
    if (entry.session && entry.session.entry.transportGeneration === entry.session.transportGeneration
        && entry.session.entry.sftp === entry.session.sftp) return entry.session;
    const record = await getConnection(entry.id);
    if (connections.get(entry.id) !== entry) throw Object.assign(new Error("Watch ended."), { code: "watch-removed" });
    const session = await ensureWatchSession(record, loadAuth, identityOf(record));
    if (connections.get(entry.id) !== entry) throw Object.assign(new Error("Watch ended."), { code: "watch-removed" });
    entry.session = session;
    return session;
}

function emitChange(pathEntry) {
    for (const listener of [...pathEntry.listeners]) {
        try { listener("change"); }
        catch { report(pathEntry.connection, { code: "watch-listener-failed" }); }
    }
}

async function statOnce(pathEntry) {
    const token = pathEntry.generation;
    const request = (async () => {
        const session = await getSession(pathEntry.connection);
        if (!pathEntry.active) return null;
        const transportGeneration = session.transportGeneration;
        let result;
        try { result = snapshot(await sftpOps.stat(session.sftp, pathEntry.path)); }
        catch (error) {
            if (error?.code === "file-not-found") result = { exists: false };
            else throw error;
        }
        if (!pathEntry.active || token !== pathEntry.generation
            || session.entry.transportGeneration !== transportGeneration || session.entry.sftp !== session.sftp) return null;
        return result;
    })();
    pathEntry.inFlight = request;
    try {
        return await request;
    } finally {
        if (pathEntry.inFlight === request) pathEntry.inFlight = null;
        if (pathEntry.active && pathEntry.refreshPending && !pathEntry.publishing) {
            pathEntry.refreshPending = false;
            void refreshBaseline(pathEntry);
        }
        if (pathEntry.active && pathEntry.pollPending && !pathEntry.publishing) {
            pathEntry.pollPending = false;
            schedule(pathEntry);
        }
    }
}

async function refreshBaseline(pathEntry) {
    if (!pathEntry.active || pathEntry.publishing || pathEntry.inFlight) {
        if (pathEntry.active && !pathEntry.publishing) pathEntry.refreshPending = true;
        return;
    }
    const generation = pathEntry.generation;
    const publication = pathEntry.publicationSequence;
    try {
        const value = await statOnce(pathEntry);
        if (value && pathEntry.active && generation === pathEntry.generation
            && publication === pathEntry.publicationSequence && pathEntry.publishing === 0) {
            pathEntry.baseline = value;
            pathEntry.baselineSequence = publication;
        }
    } catch (error) { report(pathEntry.connection, error); }
    finally { if (pathEntry.active && !pathEntry.timer && !pathEntry.publishing) schedule(pathEntry); }
}

async function poll(pathEntry) {
    if (!pathEntry.active || shuttingDown) return;
    if (pathEntry.connection.retryPaused) return;
    if (pathEntry.publishing || pathEntry.inFlight) { schedule(pathEntry); return; }
    const generation = pathEntry.generation;
    try {
        const value = await statOnce(pathEntry);
        if (!pathEntry.active || generation !== pathEntry.generation) return;
        if (!value) { schedule(pathEntry); return; }
        pathEntry.failures = 0;
        pathEntry.connection.failures = 0;
        pathEntry.connection.retryPaused = false;
        if (pathEntry.baseline === null) pathEntry.baseline = value;
        else if (!sameSnapshot(pathEntry.baseline, value)) {
            pathEntry.baseline = value;
            emitChange(pathEntry);
        }
        schedule(pathEntry);
    } catch (error) {
        if (!pathEntry.active || generation !== pathEntry.generation) return;
        const code = safeCode(error);
        report(pathEntry.connection, error);
        if (code === "unknown-connection") { dropConnection(pathEntry.connection); return; }
        if (STOP_RETRY_CODES.has(code)) {
            pathEntry.connection.retryPaused = true;
            return;
        }
        const delay = backoff(pathEntry);
        pathEntry.connection.failures += 1;
        schedule(pathEntry, Math.max(delay, Math.min(WATCH_BACKOFF_CAP_MS,
            WATCH_INTERVAL_MS * (2 ** Math.min(pathEntry.connection.failures - 1, 20)))));
    }
}

function removePath(pathEntry) {
    if (!pathEntry.active) return;
    pathEntry.active = false;
    pathEntry.generation += 1;
    clearTimeout(pathEntry.timer);
    pathEntry.timer = null;
    pathEntry.listeners.clear();
    const connection = pathEntry.connection;
    connection.paths.delete(pathEntry.path);
    if (!connection.paths.size) {
        connection.generation += 1;
        clearTimeout(connection.checkTimer);
        connection.checkTimer = null;
        connections.delete(connection.id);
        connection.lease.release();
    }
}

export function subscribe(parsed, listener) {
    if (shuttingDown) return () => {};
    validatePath(parsed.path);
    const id = parsed.connectionId.toLowerCase();
    const connection = connectionFor(id);
    let pathEntry = connection.paths.get(parsed.path);
    if (!pathEntry) {
        pathEntry = { connection, path: parsed.path, listeners: new Set(), baseline: null,
            active: true, timer: null, inFlight: null, generation: 0, failures: 0,
            publishing: publishingByPath.get(publishKey(id, parsed.path))?.count || 0,
            publicationSequence: publishingByPath.get(publishKey(id, parsed.path))?.sequence || 0,
            baselineSequence: 0, refreshPending: false, pollPending: false };
        connection.paths.set(parsed.path, pathEntry);
    }
    pathEntry.listeners.add(listener);
    scheduleConnectionCheck(connection);
    if (pathEntry.baseline === null && !pathEntry.timer && !pathEntry.inFlight) schedule(pathEntry, 0);
    let disposed = false;
    return () => {
        if (disposed) return;
        disposed = true;
        pathEntry.listeners.delete(listener);
        if (!pathEntry.listeners.size) removePath(pathEntry);
    };
}

export function beginPublishing(connectionId, path) {
    const id = String(connectionId).toLowerCase();
    const key = publishKey(id, path);
    let state = publishingByPath.get(key);
    if (!state) {
        const existing = connections.get(id)?.paths.get(path);
        state = { count: 0, sequence: existing?.publicationSequence || 0, dirty: false };
        publishingByPath.set(key, state);
    }
    state.count += 1;
    const pathEntry = connections.get(id)?.paths.get(path);
    if (pathEntry?.active) {
        pathEntry.publishing = state.count;
        pathEntry.generation += 1;
        clearTimeout(pathEntry.timer);
        pathEntry.timer = null;
    }
    let ended = false;
    return (published) => {
        if (ended) return;
        ended = true;
        if (published) { state.sequence += 1; state.dirty = true; }
        state.count = Math.max(0, state.count - 1);
        const current = connections.get(id)?.paths.get(path);
        if (current?.active) {
            current.publishing = state.count;
            current.publicationSequence = state.sequence;
            if (!state.count) {
                if (state.dirty) {
                    state.dirty = false;
                    void refreshBaseline(current);
                } else if (!current.inFlight) schedule(current);
                else current.pollPending = true;
            }
        }
        if (!state.count) publishingByPath.delete(key);
    };
}

export function resumeConnection(connectionId) {
    const entry = connections.get(String(connectionId).toLowerCase());
    if (!entry) return;
    entry.retryPaused = false;
    entry.failures = 0;
    for (const pathEntry of entry.paths.values()) {
        pathEntry.failures = 0;
        if (!pathEntry.timer && !pathEntry.inFlight) schedule(pathEntry, 0);
    }
}

export function shutdownWatches() {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const entry of connections.values()) {
        entry.generation += 1;
        clearTimeout(entry.checkTimer);
        entry.checkTimer = null;
        for (const pathEntry of entry.paths.values()) {
            pathEntry.active = false;
            pathEntry.generation += 1;
            clearTimeout(pathEntry.timer);
            pathEntry.timer = null;
            pathEntry.listeners.clear();
        }
        entry.paths.clear();
        entry.lease.release();
    }
    connections.clear();
    publishingByPath.clear();
}

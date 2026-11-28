import { loadSavedConnection } from "./connections.mjs";
import { createAuthenticatedClient } from "./connection.mjs";
import { coded } from "./paths.mjs";

export const MAX_CLIENTS_PER_CONNECTION = 3;
export const IDLE_DISCONNECT_MS = 60_000;
export const RANGE_CONTINUATION_IDLE_MS = 10_000;
const pools = new Map();
const allClients = new Set();
let shuttingDown = false;

export function identityOf(record) {
    return JSON.stringify([record.host, record.port, record.protocol, record.user, record.certificate?.sha256 || null]);
}
function poolFor(id) {
    id = String(id).toLowerCase();
    let pool = pools.get(id);
    if (!pool) { pool = { id, clients: new Set(), waiters: [], creating: 0, closed: false, watchRefs: 0, retainedSlot: null }; pools.set(id, pool); }
    return pool;
}
function closeSlot(pool, slot) {
    if (!slot || slot.closed) return;
    slot.closed = true; clearTimeout(slot.idleTimer); slot.idleTimer = null;
    pool.clients.delete(slot); allClients.delete(slot.client);
    if (pool.retainedSlot === slot) pool.retainedSlot = null;
    try { slot.client.close(); } catch { /* best effort */ }
}
function scheduleIdle(pool, slot) {
    if (slot.closed || slot.busy || shuttingDown) return;
    if (pool.watchRefs > 0) {
        if (!pool.retainedSlot || pool.retainedSlot.closed) pool.retainedSlot = slot;
        if (pool.retainedSlot === slot) { clearTimeout(slot.idleTimer); slot.idleTimer = null; return; }
    }
    clearTimeout(slot.idleTimer);
    slot.idleTimer = setTimeout(() => {
        if (!slot.busy && !(pool.watchRefs > 0 && pool.retainedSlot === slot)) closeSlot(pool, slot);
        pump(pool);
    }, IDLE_DISCONNECT_MS);
    slot.idleTimer.unref?.();
}
async function createSlot(pool, signal) {
    pool.creating++;
    let client, record = null, abortClient = null;
    try {
        // Reload metadata and the secret immediately before every authenticated client.
        const saved = await loadSavedConnection(pool.id);
        record = saved.record;
        const { password } = saved;
        if (signal?.aborted) throw coded("aborted", "The FTP operation was cancelled.");
        const identity = identityOf(record);
        client = await createAuthenticatedClient(record, password, 12_000, (created) => {
            client = created; allClients.add(created);
            abortClient = () => { try { created.close(); } catch { /* best effort */ } };
            signal?.addEventListener("abort", abortClient, { once: true });
            if (signal?.aborted) abortClient();
        });
        if (shuttingDown || pool.closed) { client.close(); throw coded("service-unavailable", "The FTP service is shutting down."); }
        const slot = { client, identity, busy: false, closed: false, idleTimer: null };
        pool.clients.add(slot); allClients.add(client);
        return slot;
    } catch (error) {
        if (client) { allClients.delete(client); try { client.close(); } catch { /* best effort */ } }
        const safe = normalizeError(error);
        const changedPin = Boolean(record?.certificate && safe.code === "tls-untrusted");
        const result = coded(changedPin ? "cert-changed" : safe.code,
            `FTP connection ${pool.id}: ${changedPin ? "The saved FTP certificate changed." : safe.message}`);
        if (error?.internalCategory) result.internalCategory = error.internalCategory;
        if (error?.code === "unknown-connection") result.internalCategory = "unknown-connection";
        else if (error?.code === "auth-failed") result.internalCategory = "authentication";
        throw result;
    } finally { signal?.removeEventListener("abort", abortClient); pool.creating--; }
}
function pump(pool) {
    if (shuttingDown || pool.closed) return;
    while (pool.waiters.length) {
        const waiter = pool.waiters[0];
        if (waiter.signal?.aborted) { pool.waiters.shift(); waiter.cleanup(); waiter.reject(coded("aborted", "The FTP operation was cancelled.")); continue; }
        const slot = [...pool.clients].find((item) => !item.closed && !item.busy && item.identity === waiter.identity);
        if (slot) {
            pool.waiters.shift(); waiter.cleanup(); slot.busy = true; clearTimeout(slot.idleTimer); slot.idleTimer = null; waiter.resolve(slot); continue;
        }
        // Discard stale idle sessions before allocating for the current saved profile.
        for (const stale of [...pool.clients]) if (!stale.busy && stale.identity !== waiter.identity) closeSlot(pool, stale);
        if (pool.clients.size + pool.creating < MAX_CLIENTS_PER_CONNECTION) {
            pool.waiters.shift(); waiter.creating = true;
            createSlot(pool, waiter.signal).then((slot) => {
                if (slot.identity !== waiter.identity) { closeSlot(pool, slot); waiter.cleanup(); waiter.reject(coded("connection-changed", "The saved FTP connection changed while reconnecting.")); }
                else if (waiter.signal?.aborted) { closeSlot(pool, slot); waiter.cleanup(); waiter.reject(coded("aborted", "The FTP operation was cancelled.")); }
                else { slot.busy = true; waiter.cleanup(); waiter.resolve(slot); }
                pump(pool);
            }, (error) => { waiter.cleanup(); waiter.reject(error); pump(pool); });
            continue;
        }
        break;
    }
}
export function normalizeError(error) {
    if (error?.code && ["provider-read-only", "tls-untrusted", "cert-changed", "permission-denied", "file-not-found", "connection-failed", "provider-invalid-result", "provider-failed"].includes(error.code)) return error;
    const code = String(error?.code || "").toUpperCase();
    const message = String(error?.message || "");
    if (message === "cert-changed" || code === "CERT_CHANGED") return coded("cert-changed", "The saved certificate changed.");
    if (["ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT", "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "ERR_TLS_CERT_SIGNATURE_ALGORITHM_UNSUPPORTED"].includes(code)
        || /certificate|self.signed|unknown.ca|unable.to.verify|hostname/iu.test(message)) return coded("tls-untrusted", "The FTP server certificate is not trusted.");
    if (["ETIMEDOUT", "ERR_SOCKET_TIMEOUT", "TIMEOUT"].includes(code) || /timeout|timed out/iu.test(message)) return coded("connection-failed", "The FTP connection timed out.");
    if (["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN", "ENOTFOUND", "EPIPE"].includes(code)
        || /\b(?:421|425|426)\b/u.test(message)) return coded("connection-failed", "The FTP connection failed.");
    if (/\b(?:530|532|553|550)\b/u.test(message) || /permission denied|not logged in|access denied/iu.test(message)) return coded("permission-denied", "The FTP server denied this operation.");
    if (["invalid-path", "invalid-href", "invalid-range", "invalid-write", "invalid-write-chunk", "file-too-large", "provider-invalid-result"].includes(error?.code)) {
        return coded("provider-invalid-result", "The FTP request is invalid.");
    }
    return coded("provider-failed", "The FTP operation failed.");
}
export function retainWatch(connectionId) {
    if (shuttingDown) throw coded("service-unavailable", "The FTP service is shutting down.");
    const pool = poolFor(String(connectionId).toLowerCase());
    pool.watchRefs += 1;
    if (!pool.retainedSlot || pool.retainedSlot.closed) {
        pool.retainedSlot = [...pool.clients].find((slot) => !slot.closed && !slot.busy) || null;
        if (pool.retainedSlot) { clearTimeout(pool.retainedSlot.idleTimer); pool.retainedSlot.idleTimer = null; }
    }
    let released = false;
    return { release() {
        if (released) return;
        released = true;
        pool.watchRefs = Math.max(0, pool.watchRefs - 1);
        if (pool.watchRefs) return;
        pool.retainedSlot = null;
        for (const slot of pool.clients) if (!slot.busy) scheduleIdle(pool, slot);
    } };
}
export async function acquireClient(connectionId, { signal } = {}) {
    if (shuttingDown) throw coded("service-unavailable", "The FTP service is shutting down.");
    let record;
    try { ({ record } = await loadSavedConnection(connectionId)); }
    catch (error) { const safe = normalizeError(error); const result = coded(safe.code, `FTP connection ${connectionId}: ${safe.message}`); if (error?.code === "unknown-connection") result.internalCategory = "unknown-connection"; else if (error?.code === "auth-failed") result.internalCategory = "authentication"; throw result; }
    const pool = poolFor(record.id), identity = identityOf(record);
    if (signal?.aborted) throw coded("aborted", "The FTP operation was cancelled.");
    return await new Promise((resolve, reject) => {
        const waiter = { identity, signal, resolve, reject, cleanup: () => signal?.removeEventListener("abort", onAbort) };
        const onAbort = () => {
            const index = pool.waiters.indexOf(waiter);
            if (index >= 0) pool.waiters.splice(index, 1);
            waiter.cleanup(); reject(coded("aborted", "The FTP operation was cancelled.")); pump(pool);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        pool.waiters.push(waiter); pump(pool);
    }).then((slot) => {
        let released = false;
        const discard = () => { if (released) return; released = true; closeSlot(pool, slot); pump(pool); };
        const release = () => { if (released) return; released = true; slot.busy = false; scheduleIdle(pool, slot); pump(pool); };
        const onAbort = () => discard();
        if (signal?.aborted) { discard(); throw coded("aborted", "The FTP operation was cancelled."); }
        signal?.addEventListener("abort", onAbort, { once: true });
        return { client: slot.client, record, identity, release() { signal?.removeEventListener("abort", onAbort); release(); }, discard() { signal?.removeEventListener("abort", onAbort); discard(); } };
    });
}
export async function withClient(connectionId, fn, options = {}) {
    const lease = await acquireClient(connectionId, options);
    try {
        if (options.signal?.aborted) throw coded("aborted", "The FTP operation was cancelled.");
        return await fn(lease.client, lease.record, lease);
    } catch (error) {
        const safe = normalizeError(error);
        if (options.signal?.aborted || error?.code === "aborted" || ["connection-failed", "tls-untrusted", "cert-changed"].includes(safe.code)) lease.discard();
        const changedPin = Boolean(lease.record.certificate && safe.code === "tls-untrusted");
        const result = coded(changedPin ? "cert-changed" : safe.code, `FTP connection ${connectionId}: ${changedPin ? "The saved FTP certificate changed." : safe.message}`);
        if (error?.internalCategory) result.internalCategory = error.internalCategory;
        throw result;
    } finally { lease.release(); }
}
export async function shutdown() {
    shuttingDown = true;
    for (const pool of pools.values()) {
        pool.closed = true;
        for (const waiter of pool.waiters.splice(0)) { waiter.cleanup(); waiter.reject(coded("service-unavailable", "The FTP service is shutting down.")); }
        for (const slot of [...pool.clients]) closeSlot(pool, slot);
    }
    for (const client of [...allClients]) { try { client.close(); } catch { /* best effort */ } }
    allClients.clear(); pools.clear();
}

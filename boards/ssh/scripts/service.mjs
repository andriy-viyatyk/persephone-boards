import { randomUUID } from "node:crypto";
import { coded, getConnection, loadAuth, readConnections, testConnection, identityOf } from "./connections.mjs";
import { acquireSession, retainStaged, releaseStaged, shutdown, MAX_CHUNK_BYTES, OPERATION_TIMEOUT_MS } from "./sessions.mjs";
import * as sftpOps from "./sftp-ops.mjs";
import { validatePath, parseHref, encodeHref, childPath, basename, parentPath, assertMutablePath, MAX_HREF_LENGTH } from "./paths.mjs";
import { beginPublishing, resumeConnection, shutdownWatches, subscribe } from "./watch.mjs";
import { resumeTreeConnection, shutdownTreeWatches, subscribeTree } from "./tree-watch.mjs";
import { closeTerminals, registerTerminalProvider } from "./terminal.mjs";

const TREE_TYPE = "ssh/connection";
const MAX_ITEMS = 5000;
const MAX_BUFFERED_BYTES = 256 * 1024 * 1024;
const stagedWrites = new Map();

function checkSignal(signal) {
    if (signal?.aborted) throw coded("request-cancelled", "The SSH request was cancelled.");
}

async function withBackendTimeout(backend, work, timeout = OPERATION_TIMEOUT_MS, externalSignal) {
    checkSignal(externalSignal);
    const deadlineAt = Date.now() + timeout;
    if (!backend.abortable) return sftpOps.withOperationTimeout(work(externalSignal, deadlineAt), timeout);
    const controller = new AbortController();
    const relayAbort = () => controller.abort();
    externalSignal?.addEventListener("abort", relayAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
    timer.unref?.();
    try {
        return await sftpOps.withOperationTimeout(work(controller.signal, deadlineAt), timeout + 1500);
    } catch (error) {
        if (timedOut) throw coded("timeout", "The remote SSH operation timed out; its outcome may be uncertain.");
        throw error;
    } finally {
        clearTimeout(timer);
        externalSignal?.removeEventListener("abort", relayAbort);
    }
}

function operationId() { return randomUUID(); }

async function withSession(id, work) {
    const record = await getConnection(id);
    const lease = await acquireSession(record, loadAuth, identityOf(record));
    try {
        const result = await work(record, lease);
        resumeConnection(id);
        resumeTreeConnection(id);
        return result;
    }
    finally { lease.release(); }
}

async function authorized(id, expectedEntry = null) {
    const record = await getConnection(id);
    if (!record.writable) throw coded("provider-read-only", "Writes are disabled for this SSH connection.");
    if (expectedEntry) {
        const identity = identityOf(record);
        if (identity !== expectedEntry.recordIdentity) throw coded("connection-changed", "The saved connection changed during an operation.");
    }
    const lease = await acquireSession(record, loadAuth, identityOf(record));
    return { record, lease };
}

function checkTarget(path, homePath) {
    validatePath(path);
    assertMutablePath(path, homePath);
    if (!parentPath(path)) throw coded("protected-path", "The filesystem root cannot be changed.");
}

async function targetIsDirectory(backend, path, signal) {
    try { return backend.isDirectory(await backend.stat(path, { signal })); }
    catch (error) { if (error.code === "file-not-found") return false; throw error; }
}

async function openTemp(backend, target, signal) {
    const name = basename(target);
    const directory = parentPath(target);
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const temp = `${directory === "/" ? "" : directory}/.${name}.persephone-${randomUUID()}.tmp` || "/";
        // 0o666 lets the server's umask decide a new file's mode, as for any other new file;
        // publishStage copies an existing target's mode onto the temp before replacing it.
        try { return { path: temp, handle: await backend.open(temp, "wx", 0o666, { signal }) }; }
        catch (error) {
            if (error.code === "already-exists") continue;
            try { await backend.lstat(temp); }
            catch (checkError) { if (checkError.code === "file-not-found") throw error; throw checkError; }
        }
    }
    throw coded("temp-create-failed", "Could not create a unique remote temporary file.");
}

async function cleanupTemp(backend, temp, primaryError = null, signal) {
    try { await backend.unlinkIfPresent(temp, { signal }); }
    catch { throw coded("write-cleanup-failed", "The temporary remote file could not be cleaned up."); }
    if (primaryError) throw primaryError;
}

async function beginStage(config, signal, maxSessions = 16) {
    checkSignal(signal);
    const { connectionId, path } = config || {};
    validatePath(path);
    if (stagedWrites.size >= maxSessions) throw coded("write-session-limit", "Too many remote writes are already open.");
    const { record, lease } = await authorized(connectionId);
    let tempInfo;
    let deadlineAt = Date.now() + OPERATION_TIMEOUT_MS;
    try {
        checkSignal(signal);
        checkTarget(path, lease.homePath);
        tempInfo = await withBackendTimeout(lease.backend, async (operationSignal, operationDeadline) => {
            deadlineAt = operationDeadline;
            checkSignal(operationSignal);
            const parent = parentPath(path);
            if (!parent || !lease.backend.isDirectory(await lease.backend.stat(parent, { signal: operationSignal }))) throw coded("invalid-path", "The destination folder does not exist.");
            if (await targetIsDirectory(lease.backend, path, operationSignal)) throw coded("invalid-path", "A directory cannot be replaced with file content.");
            checkSignal(operationSignal);
            return openTemp(lease.backend, path, operationSignal);
        }, OPERATION_TIMEOUT_MS, signal);
        checkSignal(signal);
        const token = operationId();
        const session = { token, connectionId, identity: identityOf(record), entry: lease.entry, backend: lease.backend,
            target: path, temp: tempInfo.path, handle: tempInfo.handle, offset: 0, state: "open", busy: Promise.resolve(),
            cleanupPromise: null, leaseReleased: false };
        stagedWrites.set(token, session);
        retainStaged(lease.entry);
        resumeConnection(connectionId);
        resumeTreeConnection(connectionId);
        return session;
    } catch (error) {
        if (tempInfo) {
            const remaining = Math.max(1, deadlineAt - Date.now());
            await withBackendTimeout(lease.backend, (operationSignal) => cleanupTemp(lease.backend, tempInfo.path, null, operationSignal), remaining).catch(() => {});
        }
        throw error;
    } finally { lease.release(); }
}

function queueSession(session, fn) {
    const result = session.busy.then(async () => {
        if (session.state !== "open") throw coded("write-closed", "This remote write session is closed.");
        return fn();
    });
    session.busy = result.catch(() => {});
    return result;
}

function releaseWrite(session) {
    if (session.leaseReleased) return;
    session.leaseReleased = true;
    stagedWrites.delete(session.token);
    releaseStaged(session.entry);
}

async function abortStage(session, { cleanupFailure = true, deadlineAt = Date.now() + OPERATION_TIMEOUT_MS } = {}) {
    if (session.cleanupPromise) return session.cleanupPromise;
    if (session.state === "committed" || session.state === "aborted") return;
    session.state = "aborting";
    session.cleanupPromise = (async () => {
        await session.busy;
        let failure = null;
        try {
            const remaining = Math.max(1, deadlineAt - Date.now());
            await withBackendTimeout(session.backend, async (signal) => {
                try { await session.backend.close(session.handle, { signal }); } catch { /* may have closed during failed I/O */ }
                await session.backend.unlinkIfPresent(session.temp, { signal });
            }, remaining);
        } catch { failure = coded("write-cleanup-failed", "The temporary remote file could not be cleaned up."); }
        session.state = "aborted";
        releaseWrite(session);
        if (failure && cleanupFailure) throw failure;
    })();
    return session.cleanupPromise;
}

async function writeChunk(session, bytes, signal) {
    checkSignal(signal);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_CHUNK_BYTES) throw coded("invalid-write-chunk", "The write chunk must be at most 1 MiB.");
    await withBackendTimeout(session.backend, (operationSignal) => queueSession(session, async () => {
        checkSignal(operationSignal);
        await session.backend.writeAt(session.handle, bytes, session.offset, { signal: operationSignal });
        checkSignal(operationSignal);
        session.offset += bytes.byteLength;
    }), OPERATION_TIMEOUT_MS, signal);
}

async function ensureAuthorizedStage(session, signal) {
    checkSignal(signal);
    const { record, lease } = await authorized(session.connectionId, session.entry);
    if (identityOf(record) !== session.identity) { lease.release(); throw coded("connection-changed", "The saved connection changed during this write."); }
    checkSignal(signal);
    return lease;
}

async function publishStage(session, signal) {
    const finishPublishing = beginPublishing(session.connectionId, session.target);
    let lease;
    let deadlineAt = Date.now() + OPERATION_TIMEOUT_MS;
    try {
        await withBackendTimeout(session.backend, async (operationSignal, operationDeadline) => {
            deadlineAt = operationDeadline;
            lease = await ensureAuthorizedStage(session, operationSignal);
            await queueSession(session, async () => {
                checkSignal(operationSignal);
                await session.backend.close(session.handle, { signal: operationSignal });
                checkSignal(operationSignal);
                if (await targetIsDirectory(session.backend, session.target, operationSignal)) throw coded("invalid-path", "A directory cannot be replaced with file content.");
                // Replacing a file keeps its permission bits (owner/group cannot be kept over SFTP).
                let targetAttrs = null;
                try { targetAttrs = await session.backend.stat(session.target, { signal: operationSignal }); }
                catch (error) { if (error.code !== "file-not-found") throw error; }
                if (Number.isInteger(targetAttrs?.mode)) await session.backend.chmod(session.temp, targetAttrs.mode & 0o7777, { signal: operationSignal });
                checkSignal(operationSignal);
                await session.backend.publishRename(session.temp, session.target, { signal: operationSignal });
                session.state = "committed";
                releaseWrite(session);
            });
        }, OPERATION_TIMEOUT_MS, signal);
    } catch (error) {
        if (session.state !== "committed") await abortStage(session, { deadlineAt }).catch(() => {});
        throw error;
    } finally {
        lease?.release();
        finishPublishing(session.state === "committed");
        if (session.state === "committed") { resumeConnection(session.connectionId); resumeTreeConnection(session.connectionId); }
    }
}

async function treeList(config, path, { signal } = {}) {
    checkSignal(signal);
    validatePath(path);
    return withSession(config?.connectionId, async (record, lease) => {
        const rows = await lease.backend.readdir(path, { signal });
        checkSignal(signal);
        const seen = new Set();
        const items = [];
        let truncated = Boolean(rows.truncated);
        for (const row of rows) {
            checkSignal(signal);
            const name = row.filename;
            if (!name || name === "." || name === ".." || /[\\/\0]/.test(name) || seen.has(name)) continue;
            seen.add(name);
            const itemPath = childPath(path, name);
            let attrs = row.attrs;
            let symlink = lease.backend.isSymlink(attrs);
            if (symlink) {
                try { attrs = await lease.backend.stat(itemPath, { signal }); }
                catch (error) { if (error.code === "file-not-found") continue; throw error; }
            }
            const directory = lease.backend.isDirectory(attrs);
            const href = encodeHref(record.id, itemPath);
            if (href.length > MAX_HREF_LENGTH) continue;
            if (items.length >= MAX_ITEMS) { truncated = true; break; }
            items.push({ name, path: itemPath, href, isDirectory: directory, ...lease.backend.metadata(attrs) });
        }
        return { items, truncated, readOnly: !record.writable };
    });
}

async function treeStat(config, path, { signal } = {}) {
    checkSignal(signal);
    validatePath(path);
    return withSession(config?.connectionId, async (record, lease) => {
        checkSignal(signal);
        const href = encodeHref(record.id, path);
        let attrs;
        let linkKind;
        try {
            attrs = await lease.backend.lstat(path, { signal });
            const symlink = lease.backend.isSymlink(attrs);
            if (symlink) {
                try {
                    const followed = await lease.backend.stat(path, { signal });
                    attrs = followed;
                    linkKind = lease.backend.isDirectory(followed) ? "directory-symlink" : "file-symlink";
                } catch (error) {
                    if (error.code === "file-not-found") return { exists: false, isDirectory: false, href };
                    throw error;
                }
            } else linkKind = lease.backend.isDirectory(attrs) ? "directory" : "file";
            const directory = linkKind.startsWith("directory");
            return { exists: true, isDirectory: directory, href, linkKind,
                ...(directory ? { deleteMode: "recursive" } : {}), ...lease.backend.metadata(attrs) };
        } catch (error) {
            if (error.code === "file-not-found") return { exists: false, isDirectory: false, href };
            throw error;
        }
    });
}

async function treeMkdir(config, path, { signal } = {}) {
    checkSignal(signal);
    validatePath(path);
    const { record, lease } = await authorized(config?.connectionId);
    try {
        checkTarget(path, lease.homePath);
        await withBackendTimeout(lease.backend, async (operationSignal) => {
            const parent = parentPath(path);
            if (!parent || !lease.backend.isDirectory(await lease.backend.stat(parent, { signal: operationSignal }))) throw coded("invalid-path", "The parent folder does not exist.");
            await lease.backend.mkdir(path, { signal: operationSignal });
        }, OPERATION_TIMEOUT_MS, signal);
        resumeConnection(config?.connectionId);
        resumeTreeConnection(config?.connectionId);
    } finally { lease.release(); }
}

async function treeRename(config, oldPath, newPath, { signal } = {}) {
    checkSignal(signal);
    validatePath(oldPath); validatePath(newPath);
    if (oldPath === newPath) return;
    const { record, lease } = await authorized(config?.connectionId);
    try {
        checkTarget(oldPath, lease.homePath); checkTarget(newPath, lease.homePath);
        await withBackendTimeout(lease.backend, async (operationSignal) => {
            const parent = parentPath(newPath);
            if (!parent || !lease.backend.isDirectory(await lease.backend.stat(parent, { signal: operationSignal }))) throw coded("invalid-path", "The destination folder does not exist.");
            try { await lease.backend.lstat(newPath, { signal: operationSignal }); throw coded("already-exists", "The destination already exists."); }
            catch (error) { if (error.code !== "file-not-found") throw error; }
            await lease.backend.rename(oldPath, newPath, { signal: operationSignal });
        }, OPERATION_TIMEOUT_MS, signal);
        resumeConnection(config?.connectionId);
        resumeTreeConnection(config?.connectionId);
    } finally { lease.release(); }
}

async function treeDelete(config, path, { signal } = {}) {
    validatePath(path);
    const { record, lease } = await authorized(config?.connectionId);
    try {
        checkTarget(path, lease.homePath);
        await withBackendTimeout(lease.backend, (operationSignal) => lease.backend.deleteTree(path, { signal: operationSignal, recheckWritable: async () => {
            const check = await authorized(lease.entry.id, lease.entry);
            try { checkTarget(path, check.lease.homePath); }
            finally { check.lease.release(); }
        } }), OPERATION_TIMEOUT_MS, signal);
        resumeConnection(config?.connectionId);
        resumeTreeConnection(config?.connectionId);
    } finally { lease.release(); }
}

async function contentPath(config) {
    if (!config || typeof config.url !== "string") throw coded("invalid-href", "The SSH content link is missing.");
    return parseHref(config.url);
}

async function readWhole(config, options) {
    const { connectionId, path } = await contentPath(config);
    checkSignal(options?.signal);
    return withSession(connectionId, async (_record, lease) => {
        if (typeof lease.backend.readBinary === "function") {
            const bytes = await lease.backend.readBinary(path, { signal: options?.signal });
            checkSignal(options?.signal);
            if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_BUFFERED_BYTES) throw coded("sftp-unavailable", "The remote file response was invalid.");
            return bytes;
        }
        const attrs = await lease.backend.stat(path, { signal: options?.signal });
        checkSignal(options?.signal);
        const size = attrs.size;
        if (!Number.isSafeInteger(size) || size < 0 || size > MAX_BUFFERED_BYTES) throw coded("file-too-large", "Use ranged reading for files larger than 256 MiB.");
        const handle = await lease.backend.open(path, "r", undefined, { signal: options?.signal });
        try {
            const chunks = [];
            let offset = 0;
            while (offset < size) {
                checkSignal(options?.signal);
                const chunk = await lease.backend.readAt(handle, offset, Math.min(MAX_CHUNK_BYTES, size - offset), { signal: options?.signal });
                if (!chunk.byteLength) break;
                chunks.push(chunk); offset += chunk.byteLength;
            }
            const output = new Uint8Array(offset);
            let cursor = 0;
            for (const chunk of chunks) { output.set(chunk, cursor); cursor += chunk.byteLength; }
            return output;
        } finally { await lease.backend.close(handle).catch(() => {}); }
    });
}

async function readRange(config, range, options) {
    const { connectionId, path } = await contentPath(config);
    if (!range || !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end < range.start) {
        throw coded("invalid-range", "The requested byte range is invalid.");
    }
    const length = Math.min(range.end - range.start + 1, MAX_CHUNK_BYTES);
    checkSignal(options?.signal);
    return withSession(connectionId, async (_record, lease) => {
        const handle = await lease.backend.open(path, "r", undefined, { signal: options?.signal });
        try {
            const chunks = [];
            let offset = range.start;
            let remaining = length;
            while (remaining > 0) {
                checkSignal(options?.signal);
                const chunk = await lease.backend.readAt(handle, offset, remaining, { signal: options?.signal });
                if (!chunk.byteLength) break;
                chunks.push(chunk); offset += chunk.byteLength; remaining -= chunk.byteLength;
            }
            const output = new Uint8Array(length - remaining);
            let cursor = 0;
            for (const chunk of chunks) { output.set(chunk, cursor); cursor += chunk.byteLength; }
            return output;
        } finally { await lease.backend.close(handle).catch(() => {}); }
    });
}

async function contentStat(config, options) {
    const { connectionId, path } = await contentPath(config);
    checkSignal(options?.signal);
    return withSession(connectionId, async (_record, lease) => {
        checkSignal(options?.signal);
        let attrs;
        try { attrs = await lease.backend.stat(path, { signal: options?.signal }); }
        catch (error) { if (error.code === "file-not-found") return { exists: false }; throw error; }
        if (!Number.isSafeInteger(attrs.size) || attrs.size < 0 || !Number.isFinite(attrs.mtime) || attrs.mtime < 0) {
            throw coded("sftp-unavailable", "The server did not return valid file metadata.");
        }
        return { exists: true, ...lease.backend.metadata(attrs) };
    });
}

async function writeBinary(config, data) {
    if (!(data instanceof Uint8Array) || data.byteLength > MAX_BUFFERED_BYTES) throw coded("invalid-write", "The remote file must be a byte array no larger than 256 MiB.");
    const { connectionId, path } = await contentPath(config);
    let session;
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 9_000);
    deadline.unref?.();
    try {
        await sftpOps.withOperationTimeout((async () => {
            try {
                session = await beginStage({ connectionId, path }, controller.signal);
                for (let offset = 0; offset < data.byteLength; offset += MAX_CHUNK_BYTES) {
                    await writeChunk(session, data.subarray(offset, offset + MAX_CHUNK_BYTES), controller.signal);
                }
                await publishStage(session, controller.signal);
            } catch (error) { if (session) await abortStage(session).catch(() => {}); throw error; }
        })(), 9_500);
    } finally { clearTimeout(deadline); }
}

persephone.providers.register(TREE_TYPE, {
    writable: true,
    readBinary: readWhole,
    readRange,
    stat: contentStat,
    watch(config, onChange) {
        if (typeof onChange !== "function") throw coded("invalid-watch", "The SSH watch callback is invalid.");
        const parsed = parseHref(config?.url);
        return subscribe(parsed, onChange);
    },
    writeBinary,
    async writeBegin(config, { signal } = {}) {
        // The host passes the content descriptor ({ url }); beginStage takes the parsed target.
        const session = await sftpOps.withOperationTimeout(beginStage(await contentPath(config), signal));
        return session;
    },
    async writeChunk(session, bytes, { signal } = {}) {
        if (!session || stagedWrites.get(session.token) !== session) throw coded("write-closed", "This remote write session is closed.");
        await writeChunk(session, bytes, signal);
    },
    async writeCommit(session, { signal } = {}) {
        if (!session || stagedWrites.get(session.token) !== session) throw coded("write-closed", "This remote write session is closed.");
        await publishStage(session, signal);
    },
    async writeAbort(session) {
        if (!session || stagedWrites.get(session.token) !== session) return;
        await sftpOps.withOperationTimeout(abortStage(session));
    },
});

persephone.treeProviders.register(TREE_TYPE, {
    list: treeList,
    stat: treeStat,
    mkdir: treeMkdir,
    rename: treeRename,
    delete: treeDelete,
    watch(config, path, onChange) { return subscribeTree(config, path, onChange); },
});

registerTerminalProvider();

persephone.service.onRequest(async (message) => {
    if (message?.op === "test") {
        try {
            const record = message.connection;
            // Tests intentionally accept unsaved draft records and never persist or reuse a session.
            if (!record || typeof record.host !== "string" || !record.host.trim() || !Number.isInteger(record.port)
                || record.port < 1 || record.port > 65535 || typeof record.user !== "string"
                || !["agent", "key", "password"].includes(record.authMethod)) return { ok: false, code: "invalid-connection" };
            return await testConnection(record);
        } catch (error) { return { ok: false, code: error?.code || "service-error" }; }
    }
    if (message?.op === "home") {
        return withSession(message.connectionId, async (_record, lease) => ({ path: validatePath(lease.homePath) }));
    }
    return { ok: false, code: "invalid-operation", message: "This SSH service operation is not supported." };
});

persephone.service.onShutdown(async () => {
    closeTerminals();
    shutdownTreeWatches();
    shutdownWatches();
    for (const session of [...stagedWrites.values()]) await abortStage(session).catch(() => {});
    stagedWrites.clear();
    await shutdown();
});

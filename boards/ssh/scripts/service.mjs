import { randomUUID } from "node:crypto";
import { coded, getConnection, loadAuth, readConnections, testConnection, identityOf } from "./connections.mjs";
import { acquireSession, retainStaged, releaseStaged, shutdown, MAX_CHUNK_BYTES, OPERATION_TIMEOUT_MS } from "./sessions.mjs";
import * as sftpOps from "./sftp-ops.mjs";
import { validatePath, parseHref, encodeHref, childPath, basename, parentPath, assertMutablePath, MAX_HREF_LENGTH } from "./paths.mjs";
import { beginPublishing, resumeConnection, shutdownWatches, subscribe } from "./watch.mjs";

const TREE_TYPE = "ssh/connection";
const MAX_ITEMS = 5000;
const MAX_BUFFERED_BYTES = 256 * 1024 * 1024;
const stagedWrites = new Map();

function checkSignal(signal) {
    if (signal?.aborted) throw coded("request-cancelled", "The SSH request was cancelled.");
}

function operationId() { return randomUUID(); }

async function withSession(id, work) {
    const record = await getConnection(id);
    const lease = await acquireSession(record, loadAuth, identityOf(record));
    try {
        const result = await work(record, lease);
        resumeConnection(id);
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

async function targetIsDirectory(sftp, path) {
    try { return sftpOps.isDirectory(await sftpOps.stat(sftp, path)); }
    catch (error) { if (error.code === "file-not-found") return false; throw error; }
}

async function openTemp(sftp, target) {
    const name = basename(target);
    const directory = parentPath(target);
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const temp = `${directory === "/" ? "" : directory}/.${name}.persephone-${randomUUID()}.tmp` || "/";
        // 0o666 lets the server's umask decide a new file's mode, as for any other new file;
        // publishStage copies an existing target's mode onto the temp before replacing it.
        try { return { path: temp, handle: await sftpOps.open(sftp, temp, "wx", 0o666) }; }
        catch (error) {
            if (error.code === "already-exists") continue;
            try { await sftpOps.lstat(sftp, temp); }
            catch (checkError) { if (checkError.code === "file-not-found") throw error; throw checkError; }
        }
    }
    throw coded("temp-create-failed", "Could not create a unique remote temporary file.");
}

async function cleanupTemp(sftp, temp, primaryError = null) {
    try { await sftpOps.unlinkIfPresent(sftp, temp); }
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
    try {
        checkSignal(signal);
        checkTarget(path, lease.homePath);
        const parent = parentPath(path);
        if (!parent || !sftpOps.isDirectory(await sftpOps.stat(lease.sftp, parent))) throw coded("invalid-path", "The destination folder does not exist.");
        if (await targetIsDirectory(lease.sftp, path)) throw coded("invalid-path", "A directory cannot be replaced with file content.");
        checkSignal(signal);
        tempInfo = await sftpOps.withOperationTimeout(openTemp(lease.sftp, path));
        checkSignal(signal);
        const token = operationId();
        const session = { token, connectionId, identity: identityOf(record), entry: lease.entry, sftp: lease.sftp,
            target: path, temp: tempInfo.path, handle: tempInfo.handle, offset: 0, state: "open", busy: Promise.resolve(),
            cleanupPromise: null, leaseReleased: false };
        stagedWrites.set(token, session);
        retainStaged(lease.entry);
        resumeConnection(connectionId);
        return session;
    } catch (error) {
        if (tempInfo) await cleanupTemp(lease.sftp, tempInfo.path).catch(() => {});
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

async function abortStage(session, { cleanupFailure = true } = {}) {
    if (session.cleanupPromise) return session.cleanupPromise;
    if (session.state === "committed" || session.state === "aborted") return;
    session.state = "aborting";
    session.cleanupPromise = (async () => {
        await session.busy;
        try { await sftpOps.close(session.sftp, session.handle); } catch { /* may have closed during failed I/O */ }
        let failure = null;
        try { await sftpOps.unlinkIfPresent(session.sftp, session.temp); } catch { failure = coded("write-cleanup-failed", "The temporary remote file could not be cleaned up."); }
        session.state = "aborted";
        releaseWrite(session);
        if (failure && cleanupFailure) throw failure;
    })();
    return session.cleanupPromise;
}

async function writeChunk(session, bytes, signal) {
    checkSignal(signal);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_CHUNK_BYTES) throw coded("invalid-write-chunk", "The write chunk must be at most 1 MiB.");
    await sftpOps.withOperationTimeout(queueSession(session, async () => {
        checkSignal(signal);
        await sftpOps.writeAt(session.sftp, session.handle, bytes, session.offset);
        checkSignal(signal);
        session.offset += bytes.byteLength;
    }));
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
    try {
        lease = await ensureAuthorizedStage(session, signal);
        await sftpOps.withOperationTimeout(queueSession(session, async () => {
            checkSignal(signal);
            await sftpOps.close(session.sftp, session.handle);
            checkSignal(signal);
            if (await targetIsDirectory(session.sftp, session.target)) throw coded("invalid-path", "A directory cannot be replaced with file content.");
            // Replacing a file keeps its permission bits (owner/group cannot be kept over SFTP).
            let targetAttrs = null;
            try { targetAttrs = await sftpOps.stat(session.sftp, session.target); }
            catch (error) { if (error.code !== "file-not-found") throw error; }
            if (Number.isInteger(targetAttrs?.mode)) await sftpOps.chmod(session.sftp, session.temp, targetAttrs.mode & 0o7777);
            checkSignal(signal);
            if (sftpOps.hasPosixRename(session.sftp)) {
                await sftpOps.publishRename(session.sftp, session.temp, session.target);
                session.state = "committed";
                releaseWrite(session);
            } else {
                let exists = true;
                try { await sftpOps.lstat(session.sftp, session.target); }
                catch (error) { if (error.code === "file-not-found") exists = false; else throw error; }
                if (!exists) {
                    await sftpOps.rename(session.sftp, session.temp, session.target);
                    session.state = "committed";
                    releaseWrite(session);
                    return;
                }
                const directory = parentPath(session.target);
                const name = basename(session.target);
                let backup;
                for (let attempt = 0; attempt < 5; attempt += 1) {
                    const candidate = `${directory === "/" ? "" : directory}/.${name}.persephone-${randomUUID()}.bak`;
                    try { await sftpOps.lstat(session.sftp, candidate); }
                    catch (checkError) { if (checkError.code === "file-not-found") { backup = candidate; break; } throw checkError; }
                }
                if (!backup) throw coded("backup-create-failed", "Could not reserve a safe remote backup name.");
                await sftpOps.rename(session.sftp, session.target, backup);
                try {
                    checkSignal(signal);
                    await sftpOps.rename(session.sftp, session.temp, session.target);
                } catch (replaceError) {
                    try { await sftpOps.rename(session.sftp, backup, session.target); }
                    catch { throw coded("backup-restore-failed", "The replacement failed and the previous file remains in a .bak file for recovery."); }
                    throw replaceError;
                }
                session.state = "committed";
                releaseWrite(session);
                try { await sftpOps.unlink(session.sftp, backup); }
                catch { throw coded("backup-cleanup-failed", "The new file was saved; the previous version remains in a .bak file."); }
            }
        }));
    } catch (error) {
        if (session.state !== "committed") await abortStage(session).catch(() => {});
        throw error;
    } finally {
        lease?.release();
        finishPublishing(session.state === "committed");
        if (session.state === "committed") resumeConnection(session.connectionId);
    }
}

async function treeList(config, path, { signal } = {}) {
    checkSignal(signal);
    validatePath(path);
    return withSession(config?.connectionId, async (record, lease) => {
        const rows = await sftpOps.readdir(lease.sftp, path);
        checkSignal(signal);
        const seen = new Set();
        const items = [];
        let truncated = false;
        for (const row of rows) {
            checkSignal(signal);
            const name = row.filename;
            if (!name || name === "." || name === ".." || /[\\/\0]/.test(name) || seen.has(name)) continue;
            seen.add(name);
            const itemPath = childPath(path, name);
            let attrs = row.attrs;
            let symlink = sftpOps.isSymlink(attrs);
            if (symlink) {
                try { attrs = await sftpOps.stat(lease.sftp, itemPath); }
                catch (error) { if (error.code === "file-not-found") continue; throw error; }
            }
            const directory = sftpOps.isDirectory(attrs);
            const href = encodeHref(record.id, itemPath);
            if (href.length > MAX_HREF_LENGTH) continue;
            if (items.length >= MAX_ITEMS) { truncated = true; break; }
            items.push({ name, path: itemPath, href, isDirectory: directory, ...sftpOps.metadata(attrs) });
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
            attrs = await sftpOps.lstat(lease.sftp, path);
            const symlink = sftpOps.isSymlink(attrs);
            if (symlink) {
                try {
                    const followed = await sftpOps.stat(lease.sftp, path);
                    attrs = followed;
                    linkKind = sftpOps.isDirectory(followed) ? "directory-symlink" : "file-symlink";
                } catch (error) {
                    if (error.code === "file-not-found") return { exists: false, isDirectory: false, href };
                    throw error;
                }
            } else linkKind = sftpOps.isDirectory(attrs) ? "directory" : "file";
            const directory = linkKind.startsWith("directory");
            return { exists: true, isDirectory: directory, href, linkKind,
                ...(directory ? { deleteMode: "recursive" } : {}), ...sftpOps.metadata(attrs) };
        } catch (error) {
            if (error.code === "file-not-found") return { exists: false, isDirectory: false, href };
            throw error;
        }
    });
}

async function treeMkdir(config, path) {
    validatePath(path);
    const { record, lease } = await authorized(config?.connectionId);
    try {
        checkTarget(path, lease.homePath);
        const parent = parentPath(path);
        if (!parent || !sftpOps.isDirectory(await sftpOps.stat(lease.sftp, parent))) throw coded("invalid-path", "The parent folder does not exist.");
        await sftpOps.withOperationTimeout(sftpOps.mkdir(lease.sftp, path));
        resumeConnection(config?.connectionId);
    } finally { lease.release(); }
}

async function treeRename(config, oldPath, newPath) {
    validatePath(oldPath); validatePath(newPath);
    if (oldPath === newPath) return;
    const { record, lease } = await authorized(config?.connectionId);
    try {
        checkTarget(oldPath, lease.homePath); checkTarget(newPath, lease.homePath);
        const parent = parentPath(newPath);
        if (!parent || !sftpOps.isDirectory(await sftpOps.stat(lease.sftp, parent))) throw coded("invalid-path", "The destination folder does not exist.");
        try { await sftpOps.lstat(lease.sftp, newPath); throw coded("already-exists", "The destination already exists."); }
        catch (error) { if (error.code !== "file-not-found") throw error; }
        await sftpOps.withOperationTimeout(sftpOps.rename(lease.sftp, oldPath, newPath));
        resumeConnection(config?.connectionId);
    } finally { lease.release(); }
}

async function recursiveDelete(sftp, path, lease, startedAt, counter, signal) {
    checkSignal(signal);
    if (Date.now() - startedAt > OPERATION_TIMEOUT_MS) throw coded("timeout", "The remote delete timed out; some items may already have been removed.");
    const link = await sftpOps.lstat(sftp, path);
    if (sftpOps.isSymlink(link) || !sftpOps.isDirectory(link)) {
        if (++counter.count % 10 === 0) {
            const check = await authorized(lease.entry.id, lease.entry);
            check.lease.release();
            if (Date.now() - startedAt > OPERATION_TIMEOUT_MS) throw coded("timeout", "The remote delete timed out; some items may already have been removed.");
        }
        checkSignal(signal);
        return sftpOps.unlink(sftp, path);
    }
    const entries = await sftpOps.readdir(sftp, path);
    for (const entry of entries) {
        if (entry.filename === "." || entry.filename === "..") continue;
        await recursiveDelete(sftp, childPath(path, entry.filename), lease, startedAt, counter, signal);
    }
    if (++counter.count % 10 === 0) {
        const check = await authorized(lease.entry.id, lease.entry);
        check.lease.release();
    }
    checkSignal(signal);
    return sftpOps.rmdir(sftp, path);
}

async function treeDelete(config, path) {
    validatePath(path);
    const { record, lease } = await authorized(config?.connectionId);
    try {
        checkTarget(path, lease.homePath);
        await sftpOps.withOperationTimeout(recursiveDelete(lease.sftp, path, lease, Date.now(), { count: 0 }));
        resumeConnection(config?.connectionId);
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
        const attrs = await sftpOps.stat(lease.sftp, path);
        checkSignal(options?.signal);
        const size = attrs.size;
        if (!Number.isSafeInteger(size) || size < 0 || size > MAX_BUFFERED_BYTES) throw coded("file-too-large", "Use ranged reading for files larger than 256 MiB.");
        const handle = await sftpOps.open(lease.sftp, path, "r");
        try {
            const chunks = [];
            let offset = 0;
            while (offset < size) {
                checkSignal(options?.signal);
                const chunk = await sftpOps.readAt(lease.sftp, handle, offset, Math.min(MAX_CHUNK_BYTES, size - offset));
                if (!chunk.byteLength) break;
                chunks.push(chunk); offset += chunk.byteLength;
            }
            const output = new Uint8Array(offset);
            let cursor = 0;
            for (const chunk of chunks) { output.set(chunk, cursor); cursor += chunk.byteLength; }
            return output;
        } finally { await sftpOps.close(lease.sftp, handle).catch(() => {}); }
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
        const handle = await sftpOps.open(lease.sftp, path, "r");
        try {
            const chunks = [];
            let offset = range.start;
            let remaining = length;
            while (remaining > 0) {
                checkSignal(options?.signal);
                const chunk = await sftpOps.readAt(lease.sftp, handle, offset, remaining);
                if (!chunk.byteLength) break;
                chunks.push(chunk); offset += chunk.byteLength; remaining -= chunk.byteLength;
            }
            const output = new Uint8Array(length - remaining);
            let cursor = 0;
            for (const chunk of chunks) { output.set(chunk, cursor); cursor += chunk.byteLength; }
            return output;
        } finally { await sftpOps.close(lease.sftp, handle).catch(() => {}); }
    });
}

async function contentStat(config, options) {
    const { connectionId, path } = await contentPath(config);
    checkSignal(options?.signal);
    return withSession(connectionId, async (_record, lease) => {
        checkSignal(options?.signal);
        let attrs;
        try { attrs = await sftpOps.stat(lease.sftp, path); }
        catch (error) { if (error.code === "file-not-found") return { exists: false }; throw error; }
        if (!Number.isSafeInteger(attrs.size) || attrs.size < 0 || !Number.isFinite(attrs.mtime) || attrs.mtime < 0) {
            throw coded("sftp-unavailable", "The server did not return valid file metadata.");
        }
        return { exists: true, ...sftpOps.metadata(attrs) };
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
});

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
    shutdownWatches();
    for (const session of [...stagedWrites.values()]) await abortStage(session).catch(() => {});
    stagedWrites.clear();
    await shutdown();
});

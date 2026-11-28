import { PassThrough } from "node:stream";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { testDraft } from "./connection.mjs";
import { loadSavedConnection } from "./connections.mjs";
import { withClient, acquireClient, identityOf, normalizeError, shutdown } from "./sessions.mjs";
import { readRange as readRangeContinuation, shutdownRanges } from "./range-reader.mjs";
import { validatePath, validateSegment, childPath, parentPath, basename, encodeHref, parseHref, assertMutablePath, coded } from "./paths.mjs";
import { configureWatches, subscribeFile, subscribeFolder, beginPublishing, resumeConnection, shutdownWatches } from "./watch.mjs";

const TYPE = "ftp/connection";
const MAX_BUFFERED_BYTES = 256 * 1024 * 1024;
const MAX_CHUNK_BYTES = 1024 * 1024;
const MAX_ITEMS = 5000;
const staged = new Map();

function checkSignal(signal) { if (signal?.aborted) throw coded("aborted", "The FTP operation was cancelled."); }
function normalizeMtime(value) {
    if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
    if (typeof value === "string" && value) { const date = new Date(value); if (Number.isFinite(date.getTime())) return date.toISOString(); }
    return undefined;
}
function metadata(info) {
    const size = Number(info?.size);
    const modifiedAt = normalizeMtime(info?.modifiedAt);
    return { ...(Number.isSafeInteger(size) && size >= 0 && (size > 0 || modifiedAt) ? { size } : {}), ...(modifiedAt ? { mtime: modifiedAt } : {}) };
}
function infoKind(info) {
    if (info?.isSymbolicLink) return info.isDirectory ? "directory-symlink" : "file-symlink";
    if (info?.isDirectory) return "directory";
    if (info?.isFile) return "file";
    return null;
}
function safeItems(infos, path, id) {
    const items = [], seen = new Set(); let truncated = false;
    for (const info of infos) {
        const name = info?.name;
        try { validateSegment(name); } catch { continue; }
        if (!infoKind(info)) continue;
        if (seen.has(name)) continue;
        seen.add(name);
        if (items.length >= MAX_ITEMS) { truncated = true; break; }
        const child = childPath(path, name);
        try {
            items.push({ name, path: child, href: encodeHref(id, child), isDirectory: Boolean(info.isDirectory && !info.isSymbolicLink), linkKind: infoKind(info), ...metadata(info) });
        } catch { /* An entry that cannot be represented safely is omitted. */ }
    }
    return { items, truncated };
}
function responseCode(response) { return Number(String(response?.code || "").slice(0, 3)); }
function factsFromMlst(response) {
    const text = String(response?.message || "");
    const line = text.split(/\r?\n/u).map((part) => part.trim()).find((part) => /(?:^|\s)(?:type|size|modify)=/iu.test(part));
    if (!line) return null;
    const facts = {};
    for (const match of line.matchAll(/(?:^|\s)([a-z0-9.-]+)=([^;\s]+);/giu)) facts[match[1].toLowerCase()] = match[2];
    return Object.keys(facts).length ? facts : null;
}
function factsMetadata(facts) {
    const size = /^\d+$/u.test(facts?.size || "") ? Number(facts.size) : NaN;
    const raw = facts?.modify;
    let mtime;
    if (raw && /^\d{14}(?:\.\d+)?$/u.test(raw)) {
        const date = new Date(`${raw.slice(0,4)}-${raw.slice(4,6)}-${raw.slice(6,8)}T${raw.slice(8,10)}:${raw.slice(10,12)}:${raw.slice(12,14)}Z`);
        if (Number.isFinite(date.getTime())) mtime = date.toISOString();
    }
    return { ...(Number.isSafeInteger(size) && size >= 0 ? { size } : {}), ...(mtime ? { mtime } : {}) };
}
function pathModuleSafe(linkPath, target) {
    try { return validatePath(path.posix.resolve(parentPath(linkPath), target)); }
    catch { return null; }
}
function isDefiniteMissing(error) { return error?.code === "file-not-found"; }
async function parentContains(client, path) {
    if (path === "/") return true;
    const parent = parentPath(path), name = basename(path);
    try { return (await client.list(parent)).some((entry) => entry.name === name); }
    catch (error) { throw normalizeError(error); }
}
async function probeFacts(client, path) {
    const features = await client.features();
    if (features?.has?.("MLST")) {
        try {
            const result = await client.send(`MLST ${path}`);
            const facts = factsFromMlst(result);
            if (facts) {
                const type = facts.type || "";
                const symlink = /slink/iu.test(type);
                const linkTarget = symlink ? /slink:(.*)$/iu.exec(type)?.[1] : undefined;
                return { exists: true, ...factsMetadata(facts), isDirectory: /^(?:cdir|pdir|dir)$/iu.test(type), ...(symlink ? { linkKind: "file-symlink", ...(linkTarget ? { linkTarget } : {}) } : {}) };
            }
        } catch (error) {
            const code = responseCode(error);
            if (code === 550) return (await parentContains(client, path)) ? null : { exists: false };
            if (code && code !== 500 && code !== 502 && code !== 504) throw normalizeError(error);
        }
    }
    let size, mtime;
    if (features?.has?.("SIZE")) {
        try { size = await client.size(path); }
        catch (error) { if (responseCode(error) !== 550) throw normalizeError(error); }
    }
    if (features?.has?.("MDTM")) {
        try { mtime = await client.lastMod(path); }
        catch (error) { if (responseCode(error) !== 550) throw normalizeError(error); }
    }
    if (size !== undefined || mtime !== undefined) return { exists: true, ...(Number.isSafeInteger(size) && size >= 0 ? { size } : {}), ...(normalizeMtime(mtime) ? { mtime: normalizeMtime(mtime) } : {}) };
    const parentExists = await parentContains(client, path);
    return parentExists ? null : { exists: false };
}
async function statInfo(client, path) {
    validatePath(path);
    const facts = await probeFacts(client, path);
    if (facts?.exists === false) return facts;
    if (facts?.exists && typeof facts.isDirectory === "boolean" && !facts.linkKind?.endsWith("symlink")) return facts;
    const parent = path === "/" ? "/" : parentPath(path);
    try {
        const rows = await client.list(parent);
        const name = path === "/" ? "." : basename(path);
        const row = path === "/" ? { isDirectory: true, name: "/" } : rows.find((entry) => entry.name === name);
        if (!row) return facts?.exists ? facts : { exists: false };
        const kind = infoKind(row) || "file";
        let linkKind = kind;
        if (row.isSymbolicLink) {
            linkKind = "file-symlink";
            const target = facts?.linkTarget || row.link;
            if (typeof target === "string" && target && !/[\0\r\n\\]/u.test(target)) {
                const resolved = pathModuleSafe(path, target);
                if (resolved) {
                    const targetInfo = await probeFacts(client, resolved);
                    if (targetInfo?.isDirectory === true) linkKind = "directory-symlink";
                    else if (targetInfo?.exists && (targetInfo.size !== undefined || targetInfo.isDirectory === false)) linkKind = "file-symlink";
                    else if (targetInfo?.exists) {
                        try { await client.list(`${resolved}/`); linkKind = "directory-symlink"; }
                        catch (error) { if (!/\b550\b/u.test(String(error?.message || ""))) throw normalizeError(error); }
                    }
                }
            }
        }
        return { ...facts, exists: true, isDirectory: Boolean(row.isDirectory && !row.isSymbolicLink), linkKind, ...metadata(row) };
    } catch (error) {
        if (facts?.exists && responseCode(error) === 550) return facts;
        if (isDefiniteMissing(error)) return { exists: false };
        throw normalizeError(error);
    }
}
async function currentWritable(connectionId) {
    let record;
    try { ({ record } = await loadSavedConnection(connectionId)); }
    catch (error) { const safe = normalizeError(error); throw coded(safe.code, `FTP connection ${connectionId}: ${safe.message}`); }
    if (!record.writable) throw coded("provider-read-only", `Writing is disabled for FTP connection ${record.id}.`);
    return record;
}
function identifiedError(connectionId, error, certificate) {
    const safe = normalizeError(error);
    const changedPin = Boolean(certificate && safe.code === "tls-untrusted");
    return coded(changedPin ? "cert-changed" : safe.code,
        `FTP connection ${connectionId}: ${changedPin ? "The saved FTP certificate changed." : safe.message}`);
}
async function authorizeStage(session) {
    const record = await currentWritable(session.connectionId);
    if (identityOf(record) !== session.identity) throw coded("provider-failed", `FTP connection ${session.connectionId} changed during this upload.`);
    return record;
}
async function homeFor(client) {
    const value = await client.pwd();
    try { return validatePath(value); } catch { throw coded("provider-invalid-result", "The FTP server returned an invalid home folder."); }
}
async function assertTarget(client, path) {
    const home = await homeFor(client);
    assertMutablePath(path, home);
    return home;
}
async function assertParentDirectory(client, path) {
    const parent = parentPath(path);
    if (!parent) throw coded("invalid-path", "The FTP destination has no parent folder.");
    const info = await statInfo(client, parent);
    if (!info.exists || !info.isDirectory) throw coded("invalid-path", "The FTP parent folder does not exist.");
}

async function readWhole(config, { signal } = {}) {
    const { connectionId, path } = parseHref(config?.url);
    checkSignal(signal);
    return await withClient(connectionId, async (client) => {
        const info = await statInfo(client, path);
        if (!info.exists) throw coded("file-not-found", "The FTP file was not found.");
        if (info.isDirectory) throw coded("invalid-path", "A directory cannot be opened as file content.");
        if (Number.isSafeInteger(info.size) && info.size > MAX_BUFFERED_BYTES) throw coded("file-too-large", "Use ranged reading for files larger than 256 MiB.");
        const chunks = [];
        let total = 0;
        const { Writable } = await import("node:stream");
        const sink = new Writable({ write(chunk, _encoding, callback) {
            total += chunk.length;
            if (total > MAX_BUFFERED_BYTES) return callback(coded("file-too-large", "The FTP file exceeds 256 MiB."));
            chunks.push(Buffer.from(chunk)); callback();
        }});
        await client.downloadTo(sink, path);
        return new Uint8Array(Buffer.concat(chunks, total));
    }, { signal });
}
async function contentRange(config, range, options = {}) {
    const { connectionId, path } = parseHref(config?.url);
    const result = await readRangeContinuation(connectionId, path, range, options);
    resumeConnection(connectionId);
    return result;
}
async function contentStat(config, { signal } = {}) {
    const { connectionId, path } = parseHref(config?.url);
    checkSignal(signal);
    return await withClient(connectionId, async (client) => {
        const info = await statInfo(client, path);
        if (!info.exists) return { exists: false };
        return { exists: true, ...(Number.isSafeInteger(info.size) && info.size >= 0 ? { size: info.size } : {}), ...(info.mtime ? { mtime: info.mtime } : {}) };
    }, { signal });
}

function operationQueue(session, fn) {
    const next = session.busy.then(fn);
    session.busy = next.catch(() => {});
    return next;
}
async function cleanupTemp(connectionId, path) {
    try {
        await withClient(connectionId, async (client) => {
            try { await client.remove(path); }
            catch (error) {
                if (responseCode(error) !== 550) throw error;
                const existing = await statInfo(client, path);
                if (existing.exists) throw error;
            }
        });
    }
    catch { throw coded("write-cleanup-failed", `FTP connection ${connectionId}: the temporary upload could not be cleaned up.`); }
}
async function beginStage(connectionId, path, signal) {
    checkSignal(signal); validatePath(path);
    const record = await currentWritable(connectionId);
    const lease = await acquireClient(record.id, { signal });
    let uploadLease = lease, source = null, transfer = null, temp = null, session = null, transferError = null;
    try {
        if (identityOf(lease.record) !== identityOf(record)) throw coded("provider-failed", `FTP connection ${record.id} changed during upload setup.`);
        await assertTarget(lease.client, path);
        await assertParentDirectory(lease.client, path);
        const existing = await statInfo(lease.client, path);
        if (existing.exists && existing.isDirectory) throw coded("invalid-path", "A directory cannot be replaced with file content.");
        temp = childPath(parentPath(path), `.persephone-${randomUUID()}.ftp-tmp`);
        source = new PassThrough({ highWaterMark: MAX_CHUNK_BYTES });
        source.on("error", (error) => { transferError = error; if (session) session.transferError = error; });
        await currentWritable(record.id);
        transfer = lease.client.uploadFrom(source, temp);
        transfer.catch(() => {});
        session = { token: randomUUID(), connectionId: record.id, identity: identityOf(record), target: path, temp, source, transfer, lease: uploadLease, offset: 0,
            state: "open", busy: Promise.resolve(), aborting: null, transferError };
        staged.set(session.token, session);
        return session;
    } catch (error) {
        if (source) source.destroy();
        lease.discard();
        if (temp) await cleanupTemp(record.id, temp);
        throw normalizeError(error);
    }
}
async function writeChunk(session, bytes, signal) {
    if (!session || staged.get(session.token) !== session || session.state !== "open") throw coded("write-closed", "This FTP write session is closed.");
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_CHUNK_BYTES) throw coded("invalid-write-chunk", "FTP write chunks must be at most 1 MiB.");
    checkSignal(signal); await authorizeStage(session);
    return operationQueue(session, async () => {
        checkSignal(signal); await authorizeStage(session);
        if (session.transferError) throw identifiedError(session.connectionId, session.transferError, session.lease.record.certificate);
        await new Promise((resolve, reject) => {
            const failed = (error) => { cleanup(); reject(identifiedError(session.connectionId, error, session.lease.record.certificate)); };
            const cleanup = () => { session.source.off("error", failed); signal?.removeEventListener("abort", aborted); };
            const aborted = () => { cleanup(); reject(coded("aborted", "The FTP write was cancelled.")); };
            session.source.once("error", failed); signal?.addEventListener("abort", aborted, { once: true });
            if (signal?.aborted) return aborted();
            session.source.write(Buffer.from(bytes), (error) => { cleanup(); error ? reject(identifiedError(session.connectionId, error, session.lease.record.certificate)) : resolve(); });
        });
        session.offset += bytes.byteLength;
    });
}
async function publishStage(session, signal) {
    if (!session || staged.get(session.token) !== session || session.state !== "open") throw coded("write-closed", "This FTP write session is closed.");
    checkSignal(signal); await authorizeStage(session);
    return operationQueue(session, async () => {
        checkSignal(signal); await authorizeStage(session);
        session.state = "committing";
        session.source.end();
        let finishPublishing = () => {};
        let published = false;
        try {
            await session.transfer;
            if (session.state !== "committing") throw coded("aborted", "The FTP write was cancelled.");
            checkSignal(signal); await authorizeStage(session);
            finishPublishing = beginPublishing(session.connectionId, session.target);
            await withClient(session.connectionId, async (client) => {
                if (session.state !== "committing") throw coded("aborted", "The FTP write was cancelled.");
                await authorizeStage(session);
                await assertTarget(client, session.target); await assertParentDirectory(client, session.target);
                try { await client.rename(session.temp, session.target); }
                catch (error) {
                    // Some servers reject rename over an existing file; this fallback has a non-atomic window.
                    if (![550, 553].includes(responseCode(error))) throw error;
                    const target = await statInfo(client, session.target);
                    if (!target.exists || target.isDirectory) throw error;
                    await authorizeStage(session);
                    if (session.state !== "committing") throw coded("aborted", "The FTP write was cancelled.");
                    await client.remove(session.target);
                    await authorizeStage(session);
                    if (session.state !== "committing") throw coded("aborted", "The FTP write was cancelled.");
                    await client.rename(session.temp, session.target);
                }
            }, { signal });
            published = true;
            session.state = "committed"; staged.delete(session.token); session.lease.release();
        } catch (error) {
            session.state = "open";
            await abortStage(session).catch(() => {});
            throw identifiedError(session.connectionId, error, session.lease.record.certificate);
        } finally {
            finishPublishing(published);
            if (published) resumeConnection(session.connectionId);
        }
    });
}
async function abortStage(session) {
    if (!session || session.state === "aborted" || session.state === "committed") return;
    if (session.aborting) return session.aborting;
    session.state = "aborting";
    session.aborting = (async () => {
        // Reload authorization for lifecycle consistency, but always clean only this session's private temp.
        await loadSavedConnection(session.connectionId).catch(() => {});
        session.source.destroy();
        session.lease.discard();
        await session.transfer.catch(() => {});
        try { await cleanupTemp(session.connectionId, session.temp); }
        finally { session.state = "aborted"; staged.delete(session.token); }
    })();
    return session.aborting;
}
async function writeBinary(config, data, { signal } = {}) {
    if (!(data instanceof Uint8Array) || data.byteLength > MAX_BUFFERED_BYTES) throw coded("invalid-write", "FTP file writes are limited to 256 MiB.");
    const { connectionId, path } = parseHref(config?.url);
    const session = await beginStage(connectionId, path, signal);
    try {
        for (let offset = 0; offset < data.byteLength; offset += MAX_CHUNK_BYTES) await writeChunk(session, data.subarray(offset, offset + MAX_CHUNK_BYTES), signal);
        return await publishStage(session, signal);
    } catch (error) { await abortStage(session).catch(() => {}); throw error; }
}

async function treeList(config, path, { signal } = {}) {
    checkSignal(signal); validatePath(path);
    return await withClient(config?.connectionId, async (client, record) => {
        const rows = await client.list(path); checkSignal(signal);
        const result = safeItems(rows, path, record.id);
        return { ...result, readOnly: !record.writable };
    }, { signal });
}
async function treeStat(config, path, { signal } = {}) {
    checkSignal(signal); validatePath(path);
    return await withClient(config?.connectionId, async (client, record) => {
        const href = encodeHref(record.id, path);
        const info = await statInfo(client, path);
        if (!info.exists) return { exists: false, isDirectory: false, href };
        const linkKind = info.linkKind || (info.isDirectory ? "directory" : "file");
        return { exists: true, isDirectory: Boolean(info.isDirectory), href, linkKind,
            ...(info.isDirectory ? { deleteMode: "recursive" } : {}), ...(Number.isSafeInteger(info.size) && info.size >= 0 ? { size: info.size } : {}), ...(info.mtime ? { mtime: info.mtime } : {}) };
    }, { signal });
}
async function treeMkdir(config, path, { signal } = {}) {
    checkSignal(signal); validatePath(path); await currentWritable(config?.connectionId);
    return await withClient(config.connectionId, async (client) => {
        await assertTarget(client, path); await assertParentDirectory(client, path);
        await currentWritable(config.connectionId); await client.send(`MKD ${path}`);
    }, { signal });
}
async function treeRename(config, oldPath, newPath, { signal } = {}) {
    checkSignal(signal); validatePath(oldPath); validatePath(newPath);
    if (oldPath === newPath) return;
    await currentWritable(config?.connectionId);
    return await withClient(config.connectionId, async (client) => {
        await assertTarget(client, oldPath); await assertTarget(client, newPath); await assertParentDirectory(client, newPath);
        const dest = await statInfo(client, newPath); if (dest.exists) throw coded("already-exists", "The FTP destination already exists.");
        await currentWritable(config.connectionId); await client.rename(oldPath, newPath);
    }, { signal });
}
async function treeDelete(config, path, { signal } = {}) {
    checkSignal(signal); validatePath(path); await currentWritable(config?.connectionId);
    return await withClient(config.connectionId, async (client) => {
        await assertTarget(client, path);
        const rootInfo = await statInfo(client, path);
        if (!rootInfo.exists) throw coded("file-not-found", "The FTP path was not found.");
        let count = 0;
        const remove = async (target, isDirectory) => {
            checkSignal(signal); await currentWritable(config.connectionId); await assertTarget(client, target);
            if (++count % 10 === 0) await currentWritable(config.connectionId);
            if (!isDirectory) { await client.remove(target); return; }
            const entries = await client.list(target);
            for (const entry of entries) {
                let name; try { name = validateSegment(entry.name); } catch { continue; }
                if (name === "." || name === "..") continue;
                const child = childPath(target, name);
                // A symbolic link is always a leaf, even when its target is a directory.
                await remove(child, Boolean(entry.isDirectory && !entry.isSymbolicLink));
            }
            await currentWritable(config.connectionId); await client.removeEmptyDir(target);
        };
        await remove(path, Boolean(rootInfo.isDirectory && rootInfo.linkKind !== "symlink"));
    }, { signal });
}

configureWatches({ stat: contentStat, list: treeList });
persephone.providers.register(TYPE, {
    writable: true,
    readRange: contentRange,
    async stat(config, options) { const result = await contentStat(config, options); resumeConnection(parseHref(config?.url).connectionId); return result; },
    async readBinary(config, options) { const result = await readWhole(config, options); resumeConnection(parseHref(config?.url).connectionId); return result; },
    async writeBinary(config, data, options) { const result = await writeBinary(config, data, options); resumeConnection(parseHref(config?.url).connectionId); return result; },
    watch: subscribeFile,
    async writeBegin(config, { signal } = {}) { const { connectionId, path } = parseHref(config?.url); return beginStage(connectionId, path, signal); },
    async writeChunk(session, bytes, { signal } = {}) { return writeChunk(session, bytes, signal); },
    async writeCommit(session, { signal } = {}) { return publishStage(session, signal); },
    async writeAbort(session) { await abortStage(session); },
});
persephone.treeProviders.register(TYPE, {
    async list(config, path, options) { const result = await treeList(config, path, options); resumeConnection(config?.connectionId); return result; },
    async stat(config, path, options) { const result = await treeStat(config, path, options); resumeConnection(config?.connectionId); return result; },
    async mkdir(config, path, options) { const result = await treeMkdir(config, path, options); resumeConnection(config?.connectionId); return result; },
    async rename(config, from, to, options) { const result = await treeRename(config, from, to, options); resumeConnection(config?.connectionId); return result; },
    async delete(config, path, options) { const result = await treeDelete(config, path, options); resumeConnection(config?.connectionId); return result; },
    watch: subscribeFolder,
});

persephone.service.onRequest(async (message) => {
    if (message?.op === "test") {
        try { return await testDraft(message.connection); }
        catch (error) { return { ok: false, code: error?.code || "service-error" }; }
    }
    if (message?.op === "home") {
        try { const result = await withClient(message.connectionId, async (client) => ({ path: await homeFor(client) })); resumeConnection(message.connectionId); return result; }
        catch (error) { throw normalizeError(error); }
    }
    return { ok: false, code: "invalid-operation", message: "This FTP service operation is not supported." };
});
persephone.service.onShutdown(async () => {
    shutdownWatches();
    for (const session of [...staged.values()]) await abortStage(session).catch(() => {});
    await shutdownRanges();
    await shutdown();
});

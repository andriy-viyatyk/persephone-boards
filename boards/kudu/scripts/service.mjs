import { randomUUID, createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, rm, stat, unlink } from "node:fs/promises";
import { loadSavedConnection, validRecord } from "./connections.mjs";
import { testDraft, requestVfs, mapError, shutdownHttp } from "./http.mjs";
import { closeTerminals, registerTerminalProvider } from "./terminal.mjs";
import { validatePath, validateSegment, childPath, parentPath, basename, encodeHref, parseHref, encodeVfsPath, assertMutablePath } from "./paths.mjs";
import { configureWatches, subscribeFile, subscribeFolder, beginPublishing, resumeConnection, shutdownWatches, noteListing } from "./watch.mjs";

const TYPE = "kudu/connection";
const MAX_READ_BYTES = 256 * 1024 * 1024;
const MAX_RANGE_BYTES = 1024 * 1024;
const MAX_CHUNK_BYTES = 1024 * 1024;
const MAX_ITEMS = 5000;
const staged = new Map();
const tempRoot = path.join(os.tmpdir(), `persephone-kudu-${process.pid}-${randomUUID()}`);
const coded = (code, message) => Object.assign(new Error(message), { code });
let shuttingDown = false;
let staleSweepDone = false;

registerTerminalProvider();

function checkSignal(signal) { if (signal?.aborted) throw coded("aborted", "The Kudu operation was cancelled."); }
function validMtime(value) {
    if (typeof value !== "string" || !value) return undefined;
    const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}
function validSize(value) { return Number.isSafeInteger(value) && value >= 0 ? value : undefined; }
function safeItems(rows, folder, id) {
    const items = [], seen = new Set(); let truncated = false;
    for (const row of rows) {
        try { validateSegment(row?.name); } catch { continue; }
        if (seen.has(row.name) || typeof row.mime !== "string") continue;
        seen.add(row.name);
        if (items.length >= MAX_ITEMS) { truncated = true; break; }
        const isDirectory = row.mime === "inode/directory";
        try {
            const child = childPath(folder, row.name), mtime = validMtime(row.mtime), size = validSize(row.size);
            items.push({ name: row.name, path: child, href: encodeHref(id, child), exists: true, isDirectory, linkKind: isDirectory ? "directory" : "file",
                ...(size !== undefined ? { size } : {}), ...(mtime ? { mtime } : {}) });
        } catch { /* Omit names that cannot be safely represented as links. */ }
    }
    if (rows.length > MAX_ITEMS && items.length >= MAX_ITEMS) truncated = true;
    return { items, truncated };
}
function identityOf(record, password) {
    const credentialHash = createHash("sha256").update(password || "").digest("hex");
    return JSON.stringify([record.id.toLowerCase(), record.scmUrl, record.authMethod, record.tenant, record.user, record.startFolder, record.writable, credentialHash]);
}
async function saved(connectionId) {
    try {
        const result = await loadSavedConnection(connectionId);
        if (!validRecord(result.record)) throw coded("invalid-connection", "The saved Kudu connection is invalid.");
        return result;
    } catch (e) {
        const code = ["invalid-connection", "auth-failed"].includes(e?.code) ? e.code : "invalid-connection";
        const message = code === "auth-failed" ? "Saved credentials are unavailable." : "The saved connection is invalid or unavailable.";
        throw coded(code, `Kudu connection ${String(connectionId)}: ${message}`);
    }
}
async function sweepStaleTemps() {
    if (staleSweepDone) return; staleSweepDone = true;
    const cutoff = Date.now() - 7 * 24 * 60 * 60_000;
    let entries; try { entries = await readdir(os.tmpdir(), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
        const match = /^persephone-kudu-(\d+)-[0-9a-f-]{36}$/iu.exec(entry.name);
        if (!match || !entry.isDirectory() || entry.name === path.basename(tempRoot)) continue;
        const pid = Number(match[1]); if (!Number.isSafeInteger(pid) || pid <= 0) continue;
        try { process.kill(pid, 0); continue; } catch (e) { if (e.code !== "ESRCH") continue; }
        const dir = path.join(os.tmpdir(), entry.name), info = await stat(dir).catch(() => null);
        if (!info?.isDirectory() || info.mtimeMs > cutoff) continue;
        let files; try { files = await readdir(dir, { withFileTypes: true }); } catch { continue; }
        let safe = true;
        for (const file of files) {
            if (!file.isFile() || !/^[0-9a-f-]{36}\.spool$/iu.test(file.name)) { safe = false; break; }
            const fileInfo = await stat(path.join(dir, file.name)).catch(() => null);
            if (!fileInfo?.isFile() || fileInfo.mtimeMs > cutoff) { safe = false; break; }
        }
        if (safe) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
}
async function currentWritable(connectionId) {
    const result = await saved(connectionId);
    if (!result.record.writable) throw coded("provider-read-only", `Writing is disabled for Kudu connection ${result.record.id}.`);
    return result;
}
async function authorizedStage(stage) {
    const current = await currentWritable(stage.connectionId);
    if (identityOf(current.record, current.password) !== stage.identity) throw coded("connection-changed", `Kudu connection ${stage.connectionId} changed during this upload.`);
    return current;
}
async function verifyWritableStillCurrent(record, password) {
    const current = await currentWritable(record.id);
    if (identityOf(current.record, current.password) !== identityOf(record, password)) throw coded("connection-changed", `Kudu connection ${record.id} changed before the operation.`);
    return current;
}
async function remoteList(config, folder, options = {}) {
    validatePath(folder); checkSignal(options.signal);
    const connectionId = config?.connectionId;
    const { record, password } = await saved(connectionId);
    const response = await requestVfs(record.id, record, password, folder, { directory: true, signal: options.signal });
    let rows;
    try { rows = await response.json(); } catch { throw coded("provider-invalid-result", "The Kudu server returned an invalid folder listing."); }
    if (!Array.isArray(rows)) throw coded("provider-invalid-result", "The Kudu server returned an invalid folder listing.");
    resumeConnection(record.id);
    return safeItems(rows, folder, record.id);
}
async function findEntry(connectionId, pathValue, options = {}) {
    validatePath(pathValue); checkSignal(options.signal);
    if (pathValue === "/") return { exists: true, isDirectory: true, linkKind: "directory", deleteMode: "recursive" };
    const parent = parentPath(pathValue);
    const listing = await remoteList({ connectionId }, parent, options);
    return listing.items.find((item) => item.name === basename(pathValue)) || { exists: false };
}
async function contentStat(config, { signal } = {}) {
    const parsed = parseHref(config?.url); checkSignal(signal);
    const found = await findEntry(parsed.connectionId, parsed.path, { signal });
    if (!found.exists) return { exists: false };
    if (!found.isDirectory && found.size === undefined) throw coded("provider-invalid-result", "The Kudu listing omitted a file size required for ranged reads.");
    return { exists: true, ...(found.isDirectory ? {} : { size: found.size ?? 0 }), ...(found.mtime ? { mtime: found.mtime } : {}) };
}
async function contentRead(config, { signal } = {}) {
    const parsed = parseHref(config?.url); checkSignal(signal);
    const found = await findEntry(parsed.connectionId, parsed.path, { signal });
    if (!found.exists) throw coded("file-not-found", "The Kudu file was not found.");
    if (found.isDirectory) throw coded("invalid-path", "A folder cannot be opened as file content.");
    if (found.size > MAX_READ_BYTES) throw coded("file-too-large", "Use ranged reading for files larger than 256 MiB.");
    const { record, password } = await saved(parsed.connectionId);
    const response = await requestVfs(record.id, record, password, parsed.path, { signal });
    const reader = response.body?.getReader(); if (!reader) return new Uint8Array();
    const parts = []; let total = 0;
    try {
        while (true) {
            checkSignal(signal);
            const { done, value } = await reader.read(); if (done) break;
            total += value.byteLength;
            if (total > MAX_READ_BYTES) { await reader.cancel(); throw coded("file-too-large", "The Kudu file exceeds 256 MiB."); }
            parts.push(Buffer.from(value));
        }
    } finally { reader.releaseLock(); }
    resumeConnection(record.id);
    return new Uint8Array(Buffer.concat(parts, total));
}
async function contentRange(config, range, { signal } = {}) {
    const parsed = parseHref(config?.url);
    if (!range || !Number.isSafeInteger(range.start) || range.start < 0 || !Number.isSafeInteger(range.end) || range.end < range.start || range.end - range.start + 1 > MAX_RANGE_BYTES) throw coded("invalid-range", "The Kudu byte range is invalid.");
    checkSignal(signal);
    const found = await findEntry(parsed.connectionId, parsed.path, { signal });
    if (!found.exists || found.isDirectory) return new Uint8Array();
    if (found.size === undefined) throw coded("provider-invalid-result", "The Kudu listing omitted a file size required for ranged reads.");
    if (range.start >= found.size) return new Uint8Array();
    const { record, password } = await saved(parsed.connectionId);
    const response = await requestVfs(record.id, record, password, parsed.path, { headers: { Range: `bytes=${range.start}-${range.end}` }, signal, acceptStatuses: [416] });
    if (response.status === 416) { await response.body?.cancel().catch(() => {}); return new Uint8Array(); }
    const expected = range.end - range.start + 1;
    if (response.status === 206) {
        const header = response.headers.get("content-range") || "";
        const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/u.exec(header);
        if (!match || Number(match[1]) !== range.start || Number(match[2]) < range.start || Number(match[2]) > range.end) throw coded("provider-invalid-result", "The Kudu server returned an invalid byte range.");
        const reader = response.body?.getReader(); if (!reader) return new Uint8Array();
        const chunks = []; let total = 0;
        try {
            while (total <= expected) {
                checkSignal(signal);
                const { done, value } = await reader.read(); if (done) break;
                total += value.byteLength;
                if (total > expected) { await reader.cancel(); throw coded("provider-invalid-result", "The Kudu server returned too many bytes."); }
                chunks.push(Buffer.from(value));
            }
        } finally { reader.releaseLock(); }
        resumeConnection(record.id);
        return new Uint8Array(Buffer.concat(chunks, total));
    }
    if (response.status !== 200) throw coded("provider-invalid-result", "The Kudu server returned an invalid byte range response.");
    const reader = response.body?.getReader(); if (!reader) return new Uint8Array();
    let skipped = 0; const chunks = []; let total = 0;
    try {
        while (total < expected) {
            checkSignal(signal);
            const { done, value } = await reader.read(); if (done) break;
            let offset = 0;
            if (skipped < range.start) { const n = Math.min(value.byteLength, range.start - skipped); skipped += n; offset += n; }
            if (offset < value.byteLength && total < expected) {
                const n = Math.min(value.byteLength - offset, expected - total); chunks.push(Buffer.from(value.subarray(offset, offset + n))); total += n;
            }
        }
        if (total === expected) await reader.cancel().catch(() => {});
    } finally { reader.releaseLock(); }
    resumeConnection(record.id);
    return new Uint8Array(Buffer.concat(chunks, total));
}
async function treeList(config, pathValue, { signal } = {}) {
    checkSignal(signal); const result = await remoteList(config, pathValue, { signal });
    const { record } = await saved(config?.connectionId);
    noteListing(config.connectionId, pathValue, result);
    // The host reads readOnly from the listing of the tree's own root, which is usually the start folder, not "/".
    return { ...result, readOnly: !record.writable };
}
async function treeStat(config, pathValue, { signal } = {}) {
    checkSignal(signal); const found = await findEntry(config?.connectionId, pathValue, { signal });
    if (!found.exists) return { exists: false };
    return { exists: true, isDirectory: found.isDirectory, linkKind: found.isDirectory ? "directory" : "file",
        href: encodeHref(config.connectionId, pathValue), ...(found.size !== undefined ? { size: found.size } : {}), ...(found.mtime ? { mtime: found.mtime } : {}),
        ...(found.isDirectory ? { deleteMode: "recursive" } : {}) };
}
async function assertParent(connectionId, pathValue) {
    const found = await findEntry(connectionId, parentPath(pathValue));
    if (!found.exists || !found.isDirectory) throw coded("invalid-path", "The Kudu parent folder does not exist.");
}
async function treeMkdir(config, pathValue) {
    const target = assertMutablePath(pathValue); let { record, password } = await currentWritable(config?.connectionId);
    await assertParent(record.id, target);
    const found = await findEntry(record.id, target);
    if (found.exists && !found.isDirectory) throw coded("conflict", "A file already exists at this path.");
    ({ record, password } = await verifyWritableStillCurrent(record, password));
    await requestVfs(record.id, record, password, target, { method: "PUT", directory: true, bodyFactory: () => Buffer.alloc(0), headers: { "Content-Length": "0" } });
    resumeConnection(record.id);
}
async function treeDelete(config, pathValue) {
    const target = assertMutablePath(pathValue); let { record, password } = await currentWritable(config?.connectionId);
    const found = await findEntry(record.id, target);
    if (!found.exists) throw coded("file-not-found", "The Kudu path was not found.");
    ({ record, password } = await verifyWritableStillCurrent(record, password));
    await requestVfs(record.id, record, password, target, { method: "DELETE", directory: found.isDirectory, query: found.isDirectory ? { recursive: "true" } : null, headers: { "If-Match": "*" } });
    resumeConnection(record.id);
}
async function cleanupStage(stage) {
    let failed = false;
    try { await stage.handle?.close(); } catch { failed = true; }
    stage.handle = null;
    try { await unlink(stage.file); } catch (e) { if (e.code !== "ENOENT") failed = true; }
    if (failed) throw coded("write-cleanup-failed", `Kudu connection ${stage.connectionId}: the local upload spool could not be cleaned up.`);
}
async function beginStage(config, { signal } = {}) {
    const parsed = parseHref(config?.url); validatePath(parsed.path); checkSignal(signal);
    if (shuttingDown) throw coded("service-unavailable", "The Kudu service is shutting down.");
    if (staged.size >= 16) throw coded("write-limit", "Too many Kudu uploads are open.");
    let { record, password } = await currentWritable(parsed.connectionId);
    await assertParent(record.id, parsed.path);
    const existing = await findEntry(record.id, parsed.path);
    if (existing.exists && existing.isDirectory) throw coded("invalid-path", "A folder cannot be replaced with file content.");
    ({ record, password } = await verifyWritableStillCurrent(record, password));
    await sweepStaleTemps();
    await mkdir(tempRoot, { recursive: true, mode: 0o700 });
    const token = randomUUID(), file = path.join(tempRoot, `${token}.spool`);
    const handle = await open(file, "wx", 0o600);
    const stage = { token, connectionId: record.id, identity: identityOf(record, password), target: parsed.path, file, handle, bytes: 0, state: "open", chain: Promise.resolve(), commitPromise: null };
    staged.set(token, stage); return stage;
}
function stageFor(handle) { if (!handle || staged.get(handle.token) !== handle || handle.state === "aborted" || handle.state === "committed") throw coded("write-closed", "The Kudu write session is closed."); return handle; }
async function writeChunk(handle, bytes, { signal } = {}) {
    const stage = stageFor(handle);
    if (stage.state !== "open") throw coded("write-closed", "The Kudu write session is closed.");
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_CHUNK_BYTES) throw coded("invalid-write-chunk", "Kudu write chunks must be at most 1 MiB.");
    checkSignal(signal); await authorizedStage(stage);
    const operation = stage.chain.then(async () => {
        checkSignal(signal); await authorizedStage(stage);
        if (stage.state !== "open") throw coded("write-closed", "The Kudu write session is closed.");
        let offset = 0; while (offset < bytes.byteLength) { const result = await stage.handle.write(bytes, offset, bytes.byteLength - offset, stage.bytes + offset); offset += result.bytesWritten; }
        stage.bytes += bytes.byteLength;
    });
    stage.chain = operation.catch(() => {}); return operation;
}
async function writeCommit(handle, { signal } = {}) {
    const stage = stageFor(handle);
    if (stage.commitPromise) return stage.commitPromise;
    checkSignal(signal); await authorizedStage(stage);
    stage.state = "committing";
    stage.commitPromise = (async () => {
        await stage.chain; await authorizedStage(stage); await stage.handle.sync(); await stage.handle.close(); stage.handle = null;
        const { record, password } = await authorizedStage(stage);
        const finishPublishing = beginPublishing(stage.connectionId, stage.target);
        let success = false;
        try {
            // Once this PUT starts, deadline, cancellation, and writeAbort must not cut its body.
            await requestVfs(record.id, record, password, stage.target, { method: "PUT", headers: { "If-Match": "*", "Content-Length": String(stage.bytes) }, bodyFactory: () => createReadStream(stage.file), protectPut: true, signal });
            success = true; stage.state = "committed"; staged.delete(stage.token);
        } catch (e) {
            stage.state = "failed"; staged.delete(stage.token); throw e;
        } finally {
            finishPublishing(success);
            if (success) resumeConnection(stage.connectionId);
            await cleanupStage(stage);
        }
    })();
    return stage.commitPromise;
}
async function writeAbort(handle) {
    if (!handle || staged.get(handle.token) !== handle) return;
    const stage = handle;
    if (stage.commitPromise) { await stage.commitPromise.catch(() => {}); return; }
    if (stage.state === "aborting") return stage.abortPromise;
    stage.state = "aborting";
    stage.abortPromise = (async () => {
        await stage.chain.catch(() => {});
        try { await cleanupStage(stage); }
        finally { stage.state = "aborted"; staged.delete(stage.token); }
    })();
    return stage.abortPromise;
}
async function writeBinary(config, data, { signal } = {}) {
    if (!(data instanceof Uint8Array) || data.byteLength > MAX_READ_BYTES) throw coded("invalid-write", "Kudu buffered writes are limited to 256 MiB.");
    checkSignal(signal);
    const stage = await beginStage(config, { signal });
    try {
        for (let offset = 0; offset < data.byteLength; offset += MAX_CHUNK_BYTES) await writeChunk(stage, data.subarray(offset, offset + MAX_CHUNK_BYTES), { signal });
        return await writeCommit(stage, { signal });
    } catch (e) { await writeAbort(stage); throw e; }
}

configureWatches({ stat: contentStat, list: treeList });
persephone.providers.register(TYPE, {
    writable: true, readBinary: contentRead, readRange: contentRange, stat: contentStat, writeBinary,
    writeBegin: beginStage, writeChunk, writeCommit, writeAbort, watch: subscribeFile,
});
persephone.treeProviders.register(TYPE, { list: treeList, stat: treeStat, mkdir: treeMkdir, delete: treeDelete, watch: subscribeFolder });
persephone.service.onRequest(async (message) => {
    if (message?.op !== "test") return { ok: false, code: "invalid-operation" };
    try { return await testDraft(message.connection); }
    catch (e) { return { ok: false, code: mapError(e).code || "service-error" }; }
});
persephone.service.onShutdown(async () => {
    shuttingDown = true;
    shutdownWatches();
    await closeTerminals();
    await shutdownHttp();
    for (const stage of [...staged.values()]) {
        if (stage.commitPromise) {
            console.warn(`[kudu] shutdown interrupted upload for connection ${stage.connectionId}; the remote target may be incomplete.`);
            await stage.commitPromise.catch(() => {});
        } else await writeAbort(stage);
    }
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
});

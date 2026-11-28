import { coded, MAX_CHUNK_BYTES, OPERATION_TIMEOUT_MS } from "./sessions.mjs";
import { randomUUID } from "node:crypto";

export function mapSftpError(error) {
    const code = String(error?.code || "");
    if (["ENOENT", "2"].includes(code)) return coded("file-not-found", "The remote file was not found.");
    if (["EACCES", "EPERM", "3"].includes(code)) return coded("permission-denied", "The server denied access to this remote path.");
    if (["ENOTDIR", "4"].includes(code)) return coded("invalid-path", "The remote path is invalid.");
    if (["EEXIST"].includes(code)) return coded("already-exists", "A remote file with that name already exists.");
    return coded("sftp-unavailable", "The SFTP operation failed.");
}

function call(sftp, method, args) {
    return new Promise((resolve, reject) => {
        try {
            sftp[method](...args, (error, value) => error ? reject(mapSftpError(error)) : resolve(value));
        } catch (error) { reject(mapSftpError(error)); }
    });
}

export const readdir = (sftp, path) => call(sftp, "readdir", [path]);
export const stat = (sftp, path) => call(sftp, "stat", [path]);
export const lstat = (sftp, path) => call(sftp, "lstat", [path]);
// SFTP v3 has no "exists" status: OpenSSH answers mkdir on an existing name with the generic
// failure (4). Check the name afterwards so the caller gets already-exists, as exec mode does.
export async function mkdir(sftp, path) {
    try { await call(sftp, "mkdir", [path]); }
    catch (error) {
        const exists = await call(sftp, "lstat", [path]).then(() => true, () => false);
        throw exists ? coded("already-exists", "A remote file with that name already exists.") : error;
    }
}
export const rename = (sftp, oldPath, newPath) => call(sftp, "rename", [oldPath, newPath]);
export const unlink = (sftp, path) => call(sftp, "unlink", [path]);
export const rmdir = (sftp, path) => call(sftp, "rmdir", [path]);
export const readlink = (sftp, path) => call(sftp, "readlink", [path]);
export const chmod = (sftp, path, mode) => call(sftp, "chmod", [path, mode]);

export async function open(sftp, path, flags, mode) { return call(sftp, "open", [path, flags, mode]); }
export async function close(sftp, handle) { return call(sftp, "close", [handle]); }
export async function unlinkIfPresent(sftp, path) {
    try { await unlink(sftp, path); } catch (error) { if (error.code !== "file-not-found") throw error; }
}

export async function readAt(sftp, handle, position, length) {
    const buffer = Buffer.alloc(length);
    const bytes = await new Promise((resolve, reject) => {
        try { sftp.read(handle, buffer, 0, length, position, (error, count) => error ? reject(mapSftpError(error)) : resolve(count)); }
        catch (error) { reject(mapSftpError(error)); }
    });
    return new Uint8Array(buffer.subarray(0, bytes));
}

export async function writeAt(sftp, handle, data, position) {
    let offset = 0;
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    while (offset < bytes.length) {
        const chunkLength = Math.min(MAX_CHUNK_BYTES, bytes.length - offset);
        const count = await new Promise((resolve, reject) => {
            try {
                sftp.write(handle, bytes, offset, chunkLength, position + offset,
                    (error, written) => error ? reject(mapSftpError(error)) : resolve(written));
            } catch (error) { reject(mapSftpError(error)); }
        });
        if (!Number.isInteger(count) || count <= 0) throw coded("sftp-unavailable", "The server did not accept the remote write.");
        offset += count;
    }
    return offset;
}

export function hasPosixRename(sftp) { return sftp?._extensions?.["posix-rename@openssh.com"] === "1"; }
export async function publishRename(sftp, oldPath, newPath) {
    if (hasPosixRename(sftp) && typeof sftp.ext_openssh_rename === "function") {
        return new Promise((resolve, reject) => {
            try { sftp.ext_openssh_rename(oldPath, newPath, (error) => error ? reject(mapSftpError(error)) : resolve()); }
            catch (error) { reject(mapSftpError(error)); }
        });
    }
    let exists = true;
    try { await lstat(sftp, newPath); }
    catch (error) { if (error.code === "file-not-found") exists = false; else throw error; }
    if (!exists) return rename(sftp, oldPath, newPath);
    const directory = newPath.slice(0, newPath.lastIndexOf("/")) || "/";
    const name = newPath.slice(newPath.lastIndexOf("/") + 1);
    let backup;
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const candidate = `${directory === "/" ? "" : directory}/.${name}.persephone-${randomUUID()}.bak`;
        try { await lstat(sftp, candidate); }
        catch (checkError) { if (checkError.code === "file-not-found") { backup = candidate; break; } throw checkError; }
    }
    if (!backup) throw coded("backup-create-failed", "Could not reserve a safe remote backup name.");
    await rename(sftp, newPath, backup);
    try { await rename(sftp, oldPath, newPath); }
    catch (replaceError) {
        try { await rename(sftp, backup, newPath); }
        catch { throw coded("backup-restore-failed", "The replacement failed and the previous file remains in a .bak file for recovery."); }
        throw replaceError;
    }
    try { await unlink(sftp, backup); }
    catch { throw coded("backup-cleanup-failed", "The new file was saved; the previous version remains in a .bak file."); }
}

export function isSymlink(attrs) { return Number.isInteger(attrs?.mode) && (attrs.mode & 0o170000) === 0o120000; }
export function isDirectory(attrs) { return Number.isInteger(attrs?.mode) && (attrs.mode & 0o170000) === 0o040000; }
export function metadata(attrs) {
    return {
        ...(Number.isSafeInteger(attrs?.size) && attrs.size >= 0 ? { size: attrs.size } : {}),
        ...(Number.isFinite(attrs?.mtime) && attrs.mtime >= 0 ? { mtime: new Date(attrs.mtime * 1000).toISOString() } : {}),
    };
}

export async function withOperationTimeout(promise, timeout = OPERATION_TIMEOUT_MS) {
    let timer;
    try {
        return await Promise.race([promise, new Promise((_, reject) => {
            timer = setTimeout(() => reject(coded("timeout", "The SFTP operation timed out.")), timeout);
            timer.unref?.();
        })]);
    } finally { clearTimeout(timer); }
}

// Session-bound backend contract: methods take absolute paths (plus an optional
// { signal }) and return normalized ssh2 attributes with numeric mode, size and
// epoch-second mtime. Handles stay opaque to service orchestration.
export function createBackend(sftp, homePath) {
    return {
        kind: "sftp", homePath,
        readdir: (path) => readdir(sftp, path), stat: (path) => stat(sftp, path), lstat: (path) => lstat(sftp, path),
        mkdir: (path) => mkdir(sftp, path), rename: (from, to) => rename(sftp, from, to), unlink: (path) => unlink(sftp, path),
        rmdir: (path) => rmdir(sftp, path), chmod: (path, mode) => chmod(sftp, path, mode),
        open: (path, flags, mode) => open(sftp, path, flags, mode), close: (handle) => close(sftp, handle),
        readAt: (handle, position, length) => readAt(sftp, handle, position, length),
        writeAt: (handle, data, position) => writeAt(sftp, handle, data, position),
        unlinkIfPresent: (path) => unlinkIfPresent(sftp, path),
        hasPosixRename: () => hasPosixRename(sftp), publishRename: (from, to) => publishRename(sftp, from, to),
        isSymlink, isDirectory, metadata,
        async deleteTree(path, { signal, recheckWritable } = {}) {
            let count = 0;
            const startedAt = Date.now();
            const walk = async (current) => {
                if (signal?.aborted) throw coded("request-cancelled", "The SSH request was cancelled.");
                if (Date.now() - startedAt > OPERATION_TIMEOUT_MS) throw coded("timeout", "The remote delete timed out; some items may already have been removed.");
                const attrs = await lstat(sftp, current);
                if (isSymlink(attrs) || !isDirectory(attrs)) {
                    if (++count % 10 === 0) await recheckWritable?.();
                    if (signal?.aborted) throw coded("request-cancelled", "The SSH request was cancelled.");
                    return unlink(sftp, current);
                }
                for (const row of await readdir(sftp, current)) {
                    if (row.filename === "." || row.filename === "..") continue;
                    const child = current === "/" ? `/${row.filename}` : `${current}/${row.filename}`;
                    await walk(child);
                }
                if (++count % 10 === 0) await recheckWritable?.();
                if (signal?.aborted) throw coded("request-cancelled", "The SSH request was cancelled.");
                return rmdir(sftp, current);
            };
            return walk(path);
        },
    };
}

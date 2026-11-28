import { coded, MAX_CHUNK_BYTES } from "./sessions.mjs";
import { randomUUID } from "node:crypto";
import { MAX_PATH_LENGTH } from "./paths.mjs";

// Exec metadata and output limits. Keep protocol bounds together for review.
const MAX_STDERR_BYTES = 16 * 1024;
const MAX_LISTING_BYTES = 64 * 1024 * 1024;
const MAX_BUFFERED_BYTES = 256 * 1024 * 1024;
const MAX_SEGMENT_LENGTH = 255;
const MAX_ITEMS = 5000;

const fail = (code, message) => coded(code, message);
const safeFailure = () => fail("sftp-unavailable", "The remote SSH operation failed.");

export function quotePath(value) {
    validateExecPath(value);
    return `'${value.replaceAll("'", "'\\''")}'`;
}

function validateExecPath(value) {
    if (typeof value !== "string" || !value.startsWith("/") || value.length > MAX_PATH_LENGTH
        || value.includes("\0") || /[\r\n]/u.test(value) || value.includes("\\")
        || (value !== "/" && value.slice(1).split("/").some((part) => !part || part === "." || part === ".."))) {
        throw fail("invalid-path", "The remote path cannot be represented by this server.");
    }
    return value;
}

function validateName(value) {
    if (typeof value !== "string" || !value || value.length > MAX_SEGMENT_LENGTH || value === "." || value === ".."
        || /[\\/\0\r\n]/u.test(value)) throw fail("invalid-path", "The remote filename cannot be represented by this server.");
    return value;
}

function parseStatus(stdout, stderr, status, signal) {
    if (signal || status !== 0) {
        const text = Buffer.concat(stderr).toString("utf8");
        if (text.includes("__PERSEPHONE_EXISTS__")) throw fail("already-exists", "A remote file with that name already exists.");
        if (text.includes("__PERSEPHONE_MISSING__")) throw fail("file-not-found", "The remote file was not found.");
        if (text.includes("__PERSEPHONE_DENIED__")) throw fail("permission-denied", "The server denied access to this remote path.");
        if (/No such file|not found/iu.test(text)) throw fail("file-not-found", "The remote file was not found.");
        if (/Permission denied|Operation not permitted/iu.test(text)) throw fail("permission-denied", "The server denied access to this remote path.");
        if (/File exists/iu.test(text)) throw fail("already-exists", "A remote file with that name already exists.");
        throw safeFailure();
    }
    return stdout;
}

async function run(client, command, { input = null, signal, maxOutput = MAX_BUFFERED_BYTES, allowNonzero = false } = {}) {
    if (signal?.aborted) throw fail("request-cancelled", "The SSH request was cancelled.");
    return new Promise((resolve, reject) => {
        let channel = null;
        let settled = false;
        let exitStatus;
        let exitSignal = null;
        let closed = false;
        let abortError = null;
        let abortTimer = null;
        let stdoutBytes = 0;
        let stderrBytes = 0;
        const stdout = [];
        const stderr = [];
        const finish = (error, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(abortTimer);
            signal?.removeEventListener("abort", onAbort);
            if (channel) {
                channel.removeListener("data", onData);
                channel.removeListener("error", onStreamError);
                channel.removeListener("exit", onExit);
                channel.removeListener("close", onClose);
                channel.stderr?.removeListener("data", onErrorData);
            }
            error ? reject(error) : resolve(value);
        };
        const onData = (chunk) => {
            if (abortError) return;
            stdoutBytes += chunk.length;
            if (stdoutBytes > maxOutput) {
                try { channel.close(); } catch { /* best effort */ }
                finish(fail("output-too-large", "The remote response exceeded its safe size limit."));
                return;
            }
            stdout.push(Buffer.from(chunk));
        };
        const onErrorData = (chunk) => {
            const remaining = MAX_STDERR_BYTES - stderrBytes;
            if (remaining > 0) stderr.push(Buffer.from(chunk.subarray(0, remaining)));
            stderrBytes = Math.min(MAX_STDERR_BYTES, stderrBytes + chunk.length);
            // Continue draining stderr after the retained diagnostic cap.
        };
        const onStreamError = () => finish(safeFailure());
        const onExit = (code, signalName) => { exitStatus = code; exitSignal = signalName || null; };
        const onClose = () => {
            closed = true;
            if (abortError) return finish(abortError);
            if (exitStatus === undefined) return finish(fail("sftp-unavailable", "The remote command ended without an exit status."));
            const output = Buffer.concat(stdout, stdoutBytes);
            if (allowNonzero) return finish(null, { stdout: output, stderr: Buffer.concat(stderr, stderrBytes), status: exitStatus, signal: exitSignal });
            try { finish(null, parseStatus(output, stderr, exitStatus, exitSignal)); }
            catch (error) { finish(error); }
        };
        const onAbort = () => {
            abortError = fail("request-cancelled", "The SSH request was cancelled; the remote outcome may be uncertain.");
            if (channel) {
                try { channel.close(); } catch { /* best effort */ }
                abortTimer = setTimeout(() => finish(abortError), 1000);
                abortTimer.unref?.();
            } else finish(abortError);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        try {
            client.exec(`LC_ALL=C; export LC_ALL; ${command}`, (error, stream) => {
                if (error) return finish(safeFailure());
                channel = stream;
                if (settled) { try { stream.close(); } catch { /* best effort */ } return; }
                stream.on("data", onData);
                stream.stderr?.on("data", onErrorData);
                stream.on("error", onStreamError);
                stream.on("exit", onExit);
                stream.on("close", onClose);
                if (signal?.aborted) return onAbort();
                if (input) {
                    (async () => {
                        try {
                            for (const chunk of input) {
                                if (settled || signal?.aborted) throw fail("request-cancelled", "The SSH request was cancelled; the remote outcome may be uncertain.");
                                if (!stream.write(chunk)) await new Promise((res, rej) => {
                                    stream.once("drain", res); stream.once("error", rej);
                                });
                            }
                            stream.end();
                        } catch (writeError) {
                            if (!settled) { try { stream.close(); } catch { /* best effort */ } finish(writeError?.code ? writeError : safeFailure()); }
                        }
                    })();
                } else stream.end();
            });
        } catch { finish(safeFailure()); }
    });
}

function parseDecimal(value, code = "sftp-unavailable") {
    if (!/^\d+$/u.test(value)) throw fail(code, "The server returned invalid metadata.");
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 0) throw fail(code, "The server returned invalid metadata.");
    return number;
}

function parseOctal(value) {
    if (!/^[0-7]+$/u.test(value)) throw fail("sftp-unavailable", "The server returned invalid metadata.");
    const number = Number.parseInt(value, 8);
    if (!Number.isSafeInteger(number) || number < 0 || number > 0o7777) throw fail("sftp-unavailable", "The server returned invalid metadata.");
    return number;
}

function parseStat(output) {
    const text = output.toString("ascii").trim();
    const match = /^(\d+)\s+(\d+(?:\.\d+)?)\s+(\d+)\s+(.+)$/u.exec(text);
    if (!match) throw fail("sftp-unavailable", "The server returned invalid metadata.");
    const size = parseDecimal(match[1]);
    const mtime = Number(match[2]);
    const mode = parseOctal(match[3]);
    if (!Number.isFinite(mtime) || mtime < 0 || mode > 0o7777) throw fail("sftp-unavailable", "The server returned invalid metadata.");
    const kindText = match[4].toLowerCase();
    const type = /symbolic link|symlink/u.test(kindText) ? 0o120000
        : /directory/u.test(kindText) ? 0o040000
            : /fifo|named pipe/u.test(kindText) ? 0o010000
                : /socket/u.test(kindText) ? 0o140000
                    : /character/u.test(kindText) ? 0o020000
                        : /block/u.test(kindText) ? 0o060000 : 0o100000;
    return { size, mtime, mode: type | mode, kind: kindText };
}

async function statCommand(client, path, follow = true, signal) {
    const p = quotePath(path);
    const tests = follow
        ? [`stat -L -c '%s %Y %a %F' ${p}`, `stat -L -f '%z %m %Lp %HT' ${p}`]
        : [`stat -c '%s %Y %a %F' ${p}`, `stat -f '%z %m %Lp %HT' ${p}`];
    for (const command of tests) {
        try { return parseStat(await run(client, command, { signal, maxOutput: 1024 })); }
        catch (error) { if (error.code !== "sftp-unavailable") throw error; }
    }
    throw safeFailure();
}

async function findListing(client, path, signal) {
    const command = `find ${quotePath(path)} -mindepth 1 -maxdepth 1 -printf '%f\\0%y\\0%Y\\0%s\\0%T@\\0%m\\0'`;
    try { return await run(client, command, { signal, maxOutput: MAX_LISTING_BYTES }); }
    catch (error) { if (error.code === "file-not-found" || error.code === "permission-denied") throw error; return null; }
}

async function fifoRange(client, path, start, length, signal) {
    const token = randomUUID();
    const base = `/tmp/.persephone-ssh-${token}`;
    const dir = quotePath(base), fifo = quotePath(`${base}/fifo`), status = quotePath(`${base}/status`), errors = quotePath(`${base}/errors`);
    const source = quotePath(path);
    const command = `umask 077; dir=${dir}; mkdir "$dir" || exit 2; fifo=${fifo}; status=${status}; errors=${errors}; trap 'rm -rf "$dir"' 0 HUP INT TERM; mkfifo "$fifo" || exit 2; (tail -c +${start + 1} ${source} > "$fifo" 2>"$errors"; rc=$?; echo "$rc" > "$status"; exit "$rc") & producer=$!; head -c ${length} < "$fifo"; consumer=$?; wait "$producer"; wait_status=$?; code=$(cat "$status" 2>/dev/null); [ "$consumer" -eq 0 ] || exit 3; if [ "$code" = 0 ]; then [ ! -s "$errors" ] || exit 4; elif [ "$code" = 141 ] && [ ! -s "$errors" ] && [ "$wait_status" -eq 141 ]; then :; else exit 5; fi`;
    return run(client, command, { signal, maxOutput: MAX_CHUNK_BYTES });
}

function recordsFromFind(data) {
    const fields = [];
    let start = 0;
    let rows = [];
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const seen = new Set();
    for (let i = 0; i < data.length; i += 1) {
        if (data[i] !== 0) continue;
        fields.push(data.subarray(start, i)); start = i + 1;
        if (fields.length !== 6) continue;
        const [nameField, typeField, targetField, sizeField, timeField, modeField] = fields;
        fields.length = 0;
        let name;
        try { name = decoder.decode(nameField); } catch { continue; }
        if (!name || /[\\/\0\r\n]/u.test(name) || name.length > MAX_SEGMENT_LENGTH || name === "." || name === ".." || seen.has(name)) continue;
        seen.add(name);
        const decodeAscii = (field) => field.toString("ascii");
        const size = parseDecimal(decodeAscii(sizeField));
        const mtime = Number(decodeAscii(timeField));
        const mode = parseOctal(decodeAscii(modeField));
        if (!Number.isFinite(mtime) || mtime < 0 || mode > 0o7777) throw safeFailure();
        if (rows.length <= MAX_ITEMS) rows.push({ name, type: decodeAscii(typeField), targetType: decodeAscii(targetField), size, mtime, mode });
    }
    if (start !== data.length || fields.length) throw safeFailure();
    Object.defineProperty(rows, "truncated", { value: seen.size > MAX_ITEMS });
    return rows;
}

async function loopListing(client, path, signal) {
    // Portable sh fallback. Names remain in shell variables and are never line parsed.
    const p = quotePath(path);
    const script = `dir=${p}; [ -d "$dir" ] && [ -r "$dir" ] || exit 20; prefix=$dir; [ "$prefix" = / ] && prefix=; count=0; for f in "$prefix"/* "$prefix"/.[!.]* "$prefix"/..?*; do [ -e "$f" ] || [ -L "$f" ] || continue; n=\${f##*/}; [ -n "$n" ] || continue; case "$n" in *'\n'*) continue;; esac; if [ -L "$f" ]; then t=l; if [ -e "$f" ]; then [ -d "$f" ] && y=d || y=f; s=$(stat -L -c '%s %Y %a' "$f" 2>/dev/null) || s=$(stat -L -f '%z %m %Lp' "$f" 2>/dev/null) || continue; else continue; fi; elif [ -d "$f" ]; then t=d; y=d; s=$(stat -c '%s %Y %a' "$f" 2>/dev/null) || s=$(stat -f '%z %m %Lp' "$f" 2>/dev/null) || continue; else t=f; y=f; s=$(stat -c '%s %Y %a' "$f" 2>/dev/null) || s=$(stat -f '%z %m %Lp' "$f" 2>/dev/null) || continue; fi; set -- $s; printf '%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0' "$n" "$t" "$y" "$1" "$2" "$3"; count=$((count + 1)); [ "$count" -lt 5001 ] || break; done`;
    try { return await run(client, script, { signal, maxOutput: MAX_LISTING_BYTES }); }
    catch (error) { if (error.code === "file-not-found" || error.code === "permission-denied") throw error; throw safeFailure(); }
}

async function probeFindFormat(client, home) {
    const directory = `${home === "/" ? "" : home}/.persephone-find-probe-${randomUUID()}`;
    const names = ["space name", "single'quote", "$dollar", "-leading"];
    const entries = names.map((name) => quotePath(`${directory}/${name}`));
    try {
        await run(client, `umask 077; mkdir ${quotePath(directory)} || exit 2; : > ${entries[0]} && : > ${entries[1]} && : > ${entries[2]} && : > ${entries[3]}`);
        const sample = await run(client, `find ${quotePath(directory)} -mindepth 1 -maxdepth 1 -printf '%f\\0%y\\0%Y\\0%s\\0%T@\\0%m\\0'`, { maxOutput: 4096 });
        const rows = recordsFromFind(sample);
        return rows.length === names.length && names.every((name) => rows.some((row) => row.name === name));
    } catch { return false; }
    finally { await run(client, `rm -rf ${quotePath(directory)}`).catch(() => {}); }
}

function attrs(row) {
    const type = row.type === "d" || row.type === "directory" ? 0o040000
        : row.type === "l" || row.type === "link" ? 0o120000 : 0o100000;
    return { size: row.size, mtime: row.mtime, mode: type | row.mode };
}

export async function createBackend(client) {
    const probe = await run(client, "pwd -P", { maxOutput: 4096 });
    const home = probe.toString("utf8").replace(/\n$/u, "");
    validateExecPath(home);
    // Probe find's NUL format against controlled names before selecting its fast path.
    const findFormat = await probeFindFormat(client, home);
    let statFlavor = null;
    for (const command of [`stat -L -c '%s %Y %a %F' /dev/null`, `stat -L -f '%z %m %Lp %HT' /dev/null`]) {
        try { parseStat(await run(client, command, { maxOutput: 1024 })); statFlavor = command.includes(" -c ") ? "gnu" : "bsd"; break; }
        catch { /* try the next probed flavor */ }
    }
    if (!statFlavor) throw safeFailure();
    let lstatAvailable = false;
    for (const command of [`stat -c '%s %Y %a %F' /dev/null`, `stat -f '%z %m %Lp %HT' /dev/null`]) {
        try { parseStat(await run(client, command, { maxOutput: 1024 })); lstatAvailable = true; break; }
        catch { /* try the other non-following stat flavor */ }
    }
    if (!lstatAvailable) throw safeFailure();
    let rangeMode = null;
    try {
        const output = await run(client, "printf 'abcdef' | dd iflag=skip_bytes,count_bytes skip=2 count=2 2>/dev/null", { maxOutput: 8 });
        if (output.equals(Buffer.from("cd"))) rangeMode = "dd";
    } catch { /* probe tail/head fallback below */ }
    if (!rangeMode) {
        try {
            const probe = await run(client, "printf 'abcdef' | tail -c +3 | head -c 2", { maxOutput: 8 });
            if (probe.equals(Buffer.from("cd"))) rangeMode = "tail-head";
        } catch { /* unsupported range utility */ }
    }
    const probeId = randomUUID();
    const probeSource = quotePath(`/tmp/.persephone-${probeId}-source`);
    const probeDest = quotePath(`/tmp/.persephone-${probeId}-dest`);
    let moveTargetFlag = false;
    try {
        await run(client, `: > ${probeSource} || exit 10; mv -fT ${probeSource} ${probeDest}; rc=$?; if [ "$rc" -eq 0 ] && [ -f ${probeDest} ] && [ ! -e ${probeSource} ]; then ok=0; else ok=1; fi; rm -f ${probeSource} ${probeDest}; exit "$ok"`);
        moveTargetFlag = true;
    } catch { await run(client, `rm -f ${probeSource} ${probeDest}`).catch(() => {}); }
    let moveNoClobberFlag = false;
    try {
        await run(client, `printf x > ${probeSource} || exit 10; printf y > ${probeDest} || exit 11; mv -nT ${probeSource} ${probeDest}; rc=$?; if [ "$rc" -eq 0 ] && [ -f ${probeSource} ] && [ "$(cat ${probeDest})" = y ]; then ok=0; else ok=1; fi; rm -f ${probeSource} ${probeDest}; exit "$ok"`);
        moveNoClobberFlag = true;
    } catch { await run(client, `rm -f ${probeSource} ${probeDest}`).catch(() => {}); }
    const stat = async (path, { signal } = {}) => statCommand(client, validateExecPath(path), true, signal);
    const lstat = async (path, { signal } = {}) => statCommand(client, validateExecPath(path), false, signal);
    const backend = {
        homePath: home, abortable: true,
        async readdir(path, { signal } = {}) {
            validateExecPath(path);
            let data = findFormat ? await findListing(client, path, signal) : null;
            let rows;
            if (data !== null) {
                try { rows = recordsFromFind(data); }
                catch { data = null; }
            }
            if (data === null) { data = await loopListing(client, path, signal); rows = recordsFromFind(data); }
            if (signal?.aborted) throw fail("request-cancelled", "The SSH request was cancelled.");
            const result = [];
            let truncated = Boolean(rows.truncated) || rows.length > MAX_ITEMS;
            for (const row of rows.slice(0, MAX_ITEMS + 1)) {
                let full;
                try { full = validateExecPath(path === "/" ? `/${row.name}` : `${path}/${row.name}`); }
                catch (error) { if (error.code === "invalid-path") continue; throw error; }
                let meta = attrs(row);
                if (row.type === "l") {
                    if (row.targetType === "N") continue;
                    try { meta = await stat(full); } catch (error) { if (error.code === "file-not-found") continue; throw error; }
                }
                result.push({ filename: row.name, attrs: meta });
            }
            Object.defineProperty(result, "truncated", { value: truncated });
            return result;
        },
        stat, lstat,
        async mkdir(path, { signal } = {}) { await run(client, `if [ -e ${quotePath(path)} ] || [ -L ${quotePath(path)} ]; then echo __PERSEPHONE_EXISTS__ >&2; exit 17; fi; mkdir ${quotePath(path)}`, { signal }); },
        async rename(oldPath, newPath, { signal } = {}) {
            const src = quotePath(oldPath), dest = quotePath(newPath);
            if (moveNoClobberFlag) {
                await run(client, `mv -nT ${src} ${dest}`, { signal });
                try { await lstat(oldPath); } catch (error) { if (error.code === "file-not-found") return; throw error; }
                throw fail("already-exists", "The destination already exists.");
            }
            await run(client, `if [ -e ${dest} ] || [ -L ${dest} ]; then echo __PERSEPHONE_EXISTS__ >&2; exit 17; fi; mv -f ${src} ${dest}`, { signal });
        },
        async unlink(path, { signal } = {}) { await run(client, `rm -f ${quotePath(path)}`, { signal }); },
        async rmdir(path, { signal } = {}) { await run(client, `rmdir ${quotePath(path)}`, { signal }); },
        async chmod(path, mode, { signal } = {}) { if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw fail("invalid-path", "The remote mode is invalid."); await run(client, `chmod ${mode.toString(8)} ${quotePath(path)}`, { signal }); },
        async open(path, flags, _mode, { signal } = {}) {
            validateExecPath(path);
            if (flags === "wx") {
                await run(client, `set -C; : > ${quotePath(path)}`, { signal });
                return { path, closed: false };
            }
            if (flags === "r") {
                const operand = quotePath(path);
                await run(client, `if [ ! -e ${operand} ] && [ ! -L ${operand} ]; then echo __PERSEPHONE_MISSING__ >&2; exit 18; fi; [ -f ${operand} ] && [ -r ${operand} ]`, { signal });
                return { path, closed: false };
            }
            throw fail("sftp-unavailable", "This remote file mode is unsupported.");
        },
        async close(handle) { if (handle) handle.closed = true; },
        async readAt(handle, position, length, { signal } = {}) {
            if (!rangeMode) throw safeFailure();
            if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(position + 1) || !Number.isSafeInteger(length) || length < 0 || length > MAX_CHUNK_BYTES) throw fail("invalid-range", "The requested byte range is invalid.");
            const p = quotePath(handle.path);
            const command = rangeMode === "dd"
                ? `dd if=${p} iflag=skip_bytes,count_bytes skip=${position} count=${length} 2>/dev/null`
                : null;
            const output = rangeMode === "dd" ? await run(client, command, { signal, maxOutput: MAX_CHUNK_BYTES })
                : await fifoRange(client, handle.path, position, length, signal);
            return new Uint8Array(output);
        },
        async writeAt(handle, data, position, { signal } = {}) {
            if (!Number.isSafeInteger(position) || position !== (handle.offset || 0)) throw fail("invalid-write", "Remote chunks must be written sequentially.");
            if (!(data instanceof Uint8Array) || data.byteLength > MAX_CHUNK_BYTES) throw fail("invalid-write-chunk", "The write chunk must be at most 1 MiB.");
            await run(client, `cat >> ${quotePath(handle.path)}`, { signal, input: [Buffer.from(data.buffer, data.byteOffset, data.byteLength)] });
            handle.offset = position + data.byteLength;
        },
        async unlinkIfPresent(path, { signal } = {}) { try { await run(client, `rm -f ${quotePath(path)}`, { signal }); } catch (error) { if (error.code !== "file-not-found") throw error; } },
        hasPosixRename() { return false; },
        async publishRename(oldPath, newPath, { signal } = {}) {
            const source = quotePath(oldPath), target = quotePath(newPath);
            if (moveTargetFlag) return run(client, `mv -fT ${source} ${target}`, { signal });
            return run(client, `[ -f ${source} ] && [ ! -L ${source} ] && [ ! -d ${target} ] && mv -f ${source} ${target}`, { signal });
        },
        async deleteTree(path, { signal, recheckWritable } = {}) {
            if (signal?.aborted) throw fail("request-cancelled", "The SSH request was cancelled; some remote items may already have been removed.");
            if (recheckWritable) await recheckWritable();
            await run(client, `rm -rf ${quotePath(path)}`, { signal });
        },
        isSymlink: (value) => Number.isInteger(value?.mode) && (value.mode & 0o170000) === 0o120000,
        isDirectory: (value) => Number.isInteger(value?.mode) && (value.mode & 0o170000) === 0o040000,
        metadata(value) {
            return { ...(Number.isSafeInteger(value?.size) && value.size >= 0 ? { size: value.size } : {}),
                ...(Number.isFinite(value?.mtime) && value.mtime >= 0 ? { mtime: new Date(value.mtime * 1000).toISOString() } : {}) };
        },
        async readBinary(path, { signal } = {}) {
            const value = await stat(path, { signal });
            if (value.size > MAX_BUFFERED_BYTES) throw fail("file-too-large", "Use ranged reading for files larger than 256 MiB.");
            return new Uint8Array(await run(client, `cat ${quotePath(path)}`, { signal, maxOutput: MAX_BUFFERED_BYTES }));
        },
        async readRange(path, start, length, { signal } = {}) {
            if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(length) || length < 0 || length > MAX_CHUNK_BYTES) throw fail("invalid-range", "The requested byte range is invalid.");
            const handle = { path };
            return backend.readAt(handle, start, length, { signal });
        },
        async writeBinary(path, data, { signal } = {}) {
            if (!(data instanceof Uint8Array) || data.byteLength > MAX_BUFFERED_BYTES) throw fail("invalid-write", "The remote file is too large.");
            const handle = await backend.open(path, "wx");
            try { await backend.writeAt(handle, data.subarray(0, MAX_CHUNK_BYTES), 0, { signal });
                for (let offset = MAX_CHUNK_BYTES; offset < data.byteLength; offset += MAX_CHUNK_BYTES) await backend.writeAt(handle, data.subarray(offset, Math.min(data.byteLength, offset + MAX_CHUNK_BYTES)), offset, { signal });
            } catch (error) { await backend.unlinkIfPresent(path).catch(() => {}); throw error; }
            return handle;
        },
        async chmodTemp(path, mode) { return backend.chmod(path, mode); },
        async targetIsDirectory(path) { try { return backend.isDirectory(await stat(path)); } catch (error) { if (error.code === "file-not-found") return false; throw error; } },
        async hasPath(path) { try { await lstat(path); return true; } catch (error) { if (error.code === "file-not-found") return false; throw error; } },
        async checkReadableDirectory(path) { const result = await run(client, `[ -d ${quotePath(path)} ] && [ -r ${quotePath(path)} ]`); return result; },
    };
    return backend;
}

export const isSymlink = (attrs) => Number.isInteger(attrs?.mode) && (attrs.mode & 0o170000) === 0o120000;
export const isDirectory = (attrs) => Number.isInteger(attrs?.mode) && (attrs.mode & 0o170000) === 0o040000;
export function metadata(attrs) { return { ...(Number.isSafeInteger(attrs?.size) && attrs.size >= 0 ? { size: attrs.size } : {}), ...(Number.isFinite(attrs?.mtime) && attrs.mtime >= 0 ? { mtime: new Date(attrs.mtime * 1000).toISOString() } : {}) }; }

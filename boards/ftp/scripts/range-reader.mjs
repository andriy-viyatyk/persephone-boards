import { Writable } from "node:stream";
import { acquireClient, RANGE_CONTINUATION_IDLE_MS, normalizeError } from "./sessions.mjs";
import { validatePath, coded } from "./paths.mjs";

const active = new Map();
const MAX_RANGE = 1024 * 1024;

function makeSink() {
    let pending = null, reader = null, ended = false, failed = null;
    const wake = () => { if (reader) { const done = reader; reader = null; done(); } };
    const sink = new Writable({
        write(chunk, _encoding, callback) {
            pending = { bytes: Buffer.from(chunk), offset: 0, callback };
            wake();
            // Hold the write callback until the consumer has taken the whole FTP chunk.
        },
        final(callback) { ended = true; wake(); callback(); },
        destroy(error, callback) { failed = error || coded("aborted", "The FTP range transfer was cancelled."); ended = true; wake(); callback(error); },
    });
    return {
        sink,
        async take(count) {
            const chunks = []; let total = 0;
            while (total < count) {
                if (failed) throw normalizeError(failed);
                if (pending && pending.offset < pending.bytes.length) {
                    const size = Math.min(count - total, pending.bytes.length - pending.offset);
                    chunks.push(pending.bytes.subarray(pending.offset, pending.offset + size));
                    pending.offset += size; total += size;
                    if (pending.offset >= pending.bytes.length) { const done = pending; pending = null; done.callback(); }
                    continue;
                }
                if (ended) break;
                await new Promise((resolve) => { reader = resolve; });
            }
            if (pending && pending.offset > 0 && pending.offset < pending.bytes.length) {
                pending.bytes = Buffer.from(pending.bytes.subarray(pending.offset));
                pending.offset = 0;
            }
            return total ? Buffer.concat(chunks, total) : Buffer.alloc(0);
        },
        fail(error) { failed = error; ended = true; wake(); },
        isEnded: () => ended,
        hasPending: () => Boolean(pending && pending.offset < pending.bytes.length),
    };
}
function clearIdle(item) { clearTimeout(item.timer); item.timer = null; }
function armIdle(item) {
    clearIdle(item);
    item.timer = setTimeout(() => abort(item), RANGE_CONTINUATION_IDLE_MS);
    item.timer.unref?.();
}
async function abort(item) {
    if (!item || item.closed) return;
    item.closed = true; clearIdle(item);
    if (active.get(item.connectionId) === item) active.delete(item.connectionId);
    item.sink.fail(coded("aborted", "The FTP range transfer was cancelled."));
    item.sink.sink.destroy();
    item.lease.discard();
    await item.transfer.catch(() => {});
}
async function start(connectionId, path, offset, signal) {
    validatePath(path);
    const lease = await acquireClient(connectionId, { signal });
    const channel = makeSink();
    const item = { connectionId, path, lease, sink: channel, nextOffset: offset, closed: false, timer: null, transfer: null };
    active.set(connectionId, item);
    channel.sink.once("finish", () => {
        if (item.closed) return;
        item.closed = true; clearIdle(item);
        if (active.get(connectionId) === item) active.delete(connectionId);
        item.lease.release();
    });
    item.transfer = lease.client.downloadTo(channel.sink, path, offset).then(() => undefined,
        (error) => { channel.fail(error); if (!item.closed) { lease.discard(); item.closed = true; clearIdle(item); active.delete(connectionId); } });
    item.transfer.catch(() => {});
    armIdle(item);
    return item;
}
export async function readRange(connectionId, path, range, { signal } = {}) {
    if (!range || !Number.isSafeInteger(range.start) || range.start < 0 || !Number.isSafeInteger(range.end)
        || range.end < range.start || range.end - range.start + 1 > MAX_RANGE) throw coded("invalid-range", "The FTP byte range is invalid.");
    if (signal?.aborted) throw coded("aborted", "The FTP operation was cancelled.");
    let item = active.get(connectionId);
    if (item && (item.path !== path || item.nextOffset !== range.start || item.closed)) { await abort(item); item = null; }
    if (!item) item = await start(connectionId, path, range.start, signal);
    clearIdle(item);
    const abortForSignal = () => { void abort(item); };
    signal?.addEventListener("abort", abortForSignal, { once: true });
    try {
        const expected = range.end - range.start + 1;
        const bytes = await item.sink.take(expected);
        item.nextOffset += bytes.byteLength;
        if (bytes.byteLength < expected || (item.sink.isEnded() && !item.sink.hasPending())) {
            await item.transfer.catch(() => {});
            item.closed = true; clearIdle(item); active.delete(connectionId); item.lease.release();
        } else armIdle(item);
        return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    } catch (error) {
        await abort(item);
        const safe = normalizeError(error);
        const changedPin = Boolean(item.lease.record.certificate && safe.code === "tls-untrusted");
        throw coded(changedPin ? "cert-changed" : safe.code, `FTP connection ${connectionId}: ${changedPin ? "The saved FTP certificate changed." : safe.message}`);
    } finally { signal?.removeEventListener("abort", abortForSignal); }
}
export async function shutdownRanges() { for (const item of [...active.values()]) await abort(item); active.clear(); }

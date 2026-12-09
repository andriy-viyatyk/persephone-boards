// Identical copy in boards/ssh/scripts and boards/kudu/scripts. Edit both (cmp must report no difference).
// Transport-independent part of terminal@1 resume: the headless screen mirror, the session registry with its
// limits, attach validation, screen chunking, and the `sessions` / `onOwnerReleased` registration.
import xtermMirror from "../lib/xterm-mirror.bundle.cjs";

// Same as the Terminal board's xterm scrollback, so a re-attached tab loses no more history than a live one.
export const MIRROR_SCROLLBACK_LINES = 5000;
// Below the platform's 1 MiB service-channel message cap.
export const ATTACH_SCREEN_CHUNK_BYTES = 32 * 1024;
// Equals the Terminal board's tab limit; live, detached and exited sessions all count.
export const MAX_SESSIONS_PER_OWNER = 16;
// Per service; counted at open time so detached sessions never need eviction.
export const MAX_SESSIONS_TOTAL = 64;
// Same bound as MAX_DIMENSION in both providers.
const MAX_DIMENSION = 65535;
// The platform's reserved lifecycle codes; a board cannot import them.
export const DETACHED_CODE = "channel-detached";
export const OWNER_RELEASED_CODE = "owner-released";

const coded = (code, message) => Object.assign(new Error(message), { code });

export class ScreenMirror {
    constructor(cols, rows) {
        const { Terminal, SerializeAddon, Unicode11Addon } = xtermMirror;
        this.term = new Terminal({ cols, rows, scrollback: MIRROR_SCROLLBACK_LINES, allowProposedApi: true });
        this.term.loadAddon(new Unicode11Addon());
        this.term.unicode.activeVersion = "11";
        this.serialize = new SerializeAddon();
        this.term.loadAddon(this.serialize);
        this.disposed = false;
    }

    write(text) {
        if (!this.disposed) this.term.write(text);
    }

    resize(cols, rows) {
        if (!this.disposed) this.term.resize(cols, rows);
    }

    // The screen exactly as of the moment of the call: the empty write queues behind everything written so far.
    snapshot() {
        return new Promise((resolve) => {
            if (this.disposed) { resolve(""); return; }
            this.term.write("", () => resolve(this.disposed ? "" : this.serialize.serialize()));
        });
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        try { this.term.dispose(); } catch { /* best effort */ }
    }
}

export class SessionRegistry {
    constructor() {
        this.sessions = new Set();
    }

    // Reserve a slot synchronously before any async work.
    add(session) {
        if (this.sessions.size >= MAX_SESSIONS_TOTAL) return "busy";
        let owned = 0;
        for (const item of this.sessions) if (item.ownerKey === session.ownerKey) owned += 1;
        if (owned >= MAX_SESSIONS_PER_OWNER) return "busy";
        this.sessions.add(session);
        return "ok";
    }

    find(ownerKey, sessionId) {
        for (const session of this.sessions) {
            if (session.ownerKey === ownerKey && session.sessionId === sessionId) return session;
        }
        return null;
    }

    // Insertion order is open order, so oldest first.
    list(ownerKey) {
        const rows = [];
        for (const session of this.sessions) if (session.ownerKey === ownerKey) rows.push(session.summary());
        return rows;
    }

    remove(session) {
        this.sessions.delete(session);
    }

    releaseOwner(ownerKey) {
        for (const session of [...this.sessions]) {
            if (session.ownerKey !== ownerKey) continue;
            try { session.endForOwnerRelease(); } catch { /* best effort */ }
            this.sessions.delete(session);
        }
    }

    closeAll() {
        for (const session of [...this.sessions]) {
            try { session.close(false); } catch { /* best effort */ }
            this.sessions.delete(session);
        }
    }
}

export function parseAttach(rawOptions) {
    if (!rawOptions || typeof rawOptions !== "object" || Array.isArray(rawOptions)) {
        throw coded("invalid-open", "The terminal attach options are invalid.");
    }
    const allowed = new Set(["sessionId", "cols", "rows"]);
    if (Object.keys(rawOptions).some((key) => !allowed.has(key))) {
        throw coded("invalid-open", "The terminal attach options contain an unsupported field.");
    }
    const { sessionId, cols, rows } = rawOptions;
    if (typeof sessionId !== "string" || !sessionId || sessionId.includes("\0")) {
        throw coded("invalid-open", "sessionId must be a non-empty NUL-free string.");
    }
    for (const [name, value] of [["cols", cols], ["rows", rows]]) {
        if (!Number.isInteger(value) || value < 1 || value > MAX_DIMENSION) {
            throw coded("invalid-open", `Terminal ${name} must be an integer from 1 to 65535.`);
        }
    }
    return { sessionId, cols, rows };
}

// Pieces of at most ATTACH_SCREEN_CHUNK_BYTES UTF-8 bytes, split on code points.
export function* chunkScreen(text) {
    let piece = "";
    let bytes = 0;
    for (const character of text) {
        const size = Buffer.byteLength(character, "utf8");
        if (bytes && bytes + size > ATTACH_SCREEN_CHUNK_BYTES) {
            yield piece;
            piece = "";
            bytes = 0;
        }
        piece += character;
        bytes += size;
    }
    if (piece) yield piece;
}

export function isDetachReason(reason) {
    return reason?.code === DETACHED_CODE;
}

export function registerResume(registry) {
    persephone.capabilities.handle("terminal", "sessions", (_args, context) => ({
        sessions: context?.ownerKey ? registry.list(context.ownerKey) : [],
    }));
    persephone.service.onOwnerReleased((ownerKey) => registry.releaseOwner(ownerKey));
}

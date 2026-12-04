import { readFile, access } from "node:fs/promises";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import ssh2 from "../lib/ssh2.bundle.cjs";
import * as sftpOps from "./sftp-ops.mjs";
import { createBackend as createExecBackend } from "./exec-ops.mjs";

const { Client, utils } = ssh2;

// Connection and lifetime tuning: leases prevent idle close while operations or watches are active.
export const CONNECT_TIMEOUT_MS = 8_000;
export const IDLE_DISCONNECT_MS = 60_000;
export const KEEPALIVE_INTERVAL_MS = 15_000;
export const KEEPALIVE_COUNT_MAX = 3;
export const MAX_CHUNK_BYTES = 1024 * 1024;
export const OPERATION_TIMEOUT_MS = 7_500;
const sessions = new Map();
const clients = new Set();
let shuttingDown = false;

export function coded(code, message = code) {
    const error = new Error(message);
    error.code = code;
    return error;
}

export function expandHome(path) { return /^~(?=$|[\\/])/.test(path) ? join(homedir(), path.slice(1)) : path; }

export function fingerprintOf(rawKey) {
    const keyBytes = Buffer.isBuffer(rawKey) ? rawKey : Buffer.from(rawKey);
    let algorithm = "unknown";
    try {
        const parsed = utils.parseKey(keyBytes);
        if (!Array.isArray(parsed) && !(parsed instanceof Error) && typeof parsed?.type === "string") algorithm = parsed.type;
        else if (Array.isArray(parsed) && typeof parsed[0]?.type === "string") algorithm = parsed[0].type;
    } catch { /* Keep a stable fingerprint for unfamiliar keys. */ }
    const digest = createHash("sha256").update(keyBytes).digest("base64").replace(/=+$/u, "");
    return { algorithm, sha256: `SHA256:${digest}` };
}

export function agentPath() { return process.platform === "win32" ? "\\\\.\\pipe\\openssh-ssh-agent" : process.env.SSH_AUTH_SOCK || ""; }

export function classifyError(error) {
    const code = String(error?.code || "");
    if (["ETIMEDOUT", "ERR_SOCKET_TIMEOUT", "ERR_CLIENT_HANDSHAKE_TIMEOUT"].includes(code)
        || /timed?\s*out|timeout/iu.test(String(error?.message || ""))) return "timeout";
    if (["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN", "ENOTFOUND"].includes(code)) return "host-unreachable";
    if (code === "client-authentication" || code === "ERR_CLIENT_AUTHENTICATION" || error?.level === "client-authentication") return "auth-failed";
    if (code.startsWith("ERR_CRYPTO") || code === "ERR_OSSL_PEM_NO_START_LINE") return "invalid-key";
    return "auth-failed";
}

async function authFor(record, auth) {
    if (record.authMethod === "agent") {
        const path = agentPath();
        if (!path) throw coded("agent-unavailable", "The SSH agent is unavailable.");
        try { await access(path); } catch { throw coded("agent-unavailable", "The SSH agent is unavailable."); }
        return { agent: path };
    }
    if (record.authMethod === "key") {
        let privateKey;
        try { privateKey = await readFile(expandHome(record.keyPath)); }
        catch { throw coded("invalid-key", "The private key could not be read."); }
        let parsed;
        try { parsed = utils.parseKey(privateKey, auth?.passphrase || undefined); } catch { parsed = new Error("invalid"); }
        if (parsed instanceof Error || (Array.isArray(parsed) && parsed[0] instanceof Error)) throw coded("invalid-key", "The private key could not be parsed.");
        return { privateKey, ...(auth?.passphrase ? { passphrase: auth.passphrase } : {}) };
    }
    if (typeof auth?.password !== "string") throw coded("auth-failed", "The saved password is missing.");
    return { password: auth.password };
}

function sameHostKey(expected, actual) {
    return Boolean(expected && expected.algorithm === actual.algorithm && expected.sha256 === actual.sha256);
}

function hostKeyFailure(record, observed) {
    if (!record.hostKey) return coded("host-key-untrusted", "Open the SSH board to trust this host.");
    if (!sameHostKey(record.hostKey, observed)) return coded("host-key-changed", "Open the SSH board to trust this host.");
    return null;
}

function dispose(entry) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    entry.closed = true;
    entry.transportGeneration += 1;
    sessions.delete(entry.id);
    if (entry.sftp) { try { entry.sftp.end(); } catch { /* best effort */ } entry.sftp = null; }
    entry.backend = null;
    if (entry.client) { clients.delete(entry.client); try { entry.client.end(); } catch { /* best effort */ } entry.client = null; }
}

function resetTransport(entry) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    entry.transportGeneration += 1;
    if (entry.sftp) { try { entry.sftp.end(); } catch { /* best effort */ } }
    entry.sftp = null;
    entry.backend = null;
    if (entry.client) { clients.delete(entry.client); try { entry.client.end(); } catch { /* best effort */ } }
    entry.client = null;
    entry.homePath = null;
    entry.recordIdentity = null;
    entry.requestedIdentity = null;
    entry.connectPromise = null;
    entry.closed = false;
}

async function connect(entry, record, getAuth) {
    const identity = JSON.stringify([record.host, record.port, record.user, record.authMethod, record.keyPath,
        record.hostKey?.algorithm || null, record.hostKey?.sha256 || null]);
    if (entry.connectPromise) {
        if (entry.requestedIdentity !== identity) throw coded("connection-changed", "The saved connection changed during reconnect.");
        return entry.connectPromise;
    }
    entry.requestedIdentity = identity;
    const generation = entry.transportGeneration;
    const hasLease = () => entry.active > 0 || entry.staged > 0 || entry.watches > 0;
    let connectingClient = null;
    entry.connectPromise = (async () => {
        // getAuth supplies the stored secrets; authFor turns them into ssh2 options
        // (reads the key file, checks the agent), the same path the Test op uses.
        const auth = await authFor(record, await getAuth(record));
        if (!hasLease() || entry.transportGeneration !== generation) throw coded("watch-removed", "The SSH session is no longer needed.");
        if (shuttingDown) throw coded("service-unavailable", "The SSH service is shutting down.");
        const client = new Client();
        connectingClient = client;
        entry.client = client;
        clients.add(client);
        client.on("close", () => {
            if (entry.client !== client) return;
            clients.delete(client);
            entry.client = null;
            if (entry.sftp) { try { entry.sftp.end(); } catch { /* best effort */ } }
            entry.sftp = null;
            entry.backend = null;
            entry.homePath = null;
            entry.recordIdentity = null;
            entry.connectPromise = null;
            entry.transportGeneration += 1;
            if (!entry.active && !entry.staged && !entry.watches) sessions.delete(entry.id);
        });
        let observed = null;
        await new Promise((resolve, reject) => {
            let settled = false;
            const finish = (error) => { if (settled) return; settled = true; error ? reject(error) : resolve(); };
            client.on("ready", () => finish());
            client.on("timeout", () => finish(coded("timeout", "The SSH connection timed out.")));
            // A connect timeout or refused connection fails before the server sends its key: no key to judge.
            client.on("error", (error) => finish((observed && hostKeyFailure(record, observed)) || coded(classifyError(error), "The SSH connection failed.")));
            try {
                client.connect({ host: record.host, port: record.port, username: record.user,
                    readyTimeout: CONNECT_TIMEOUT_MS, tryKeyboard: false,
                    keepaliveInterval: KEEPALIVE_INTERVAL_MS, keepaliveCountMax: KEEPALIVE_COUNT_MAX,
                    hostVerifier: (rawKey) => {
                        observed = fingerprintOf(rawKey);
                        return sameHostKey(record.hostKey, observed);
                    }, ...auth });
            } catch (error) { finish(coded(classifyError(error), "The SSH connection failed.")); }
        });
        if (!hasLease() || entry.client !== client || entry.transportGeneration !== generation) {
            throw coded("host-unreachable", "The SSH connection closed during setup.");
        }
        let backend;
        let sftp = null;
        try {
            sftp = await new Promise((resolve, reject) => {
                try {
                    client.sftp((error, channel) => {
                        if (!error) return resolve(channel);
                        const earlyExit = /^Received exit code (\d+) while establishing SFTP session$/u.exec(String(error.message || ""));
                        if (error.message === "Unable to start subsystem: sftp"
                            || (earlyExit && Number.isInteger(error.code) && error.code === Number(earlyExit[1]))) {
                            return resolve({ execFallback: true });
                        }
                        reject(coded(error?.code === "ERR_CLIENT_HANDSHAKE_TIMEOUT" ? "timeout" : "sftp-unavailable",
                            "SFTP is unavailable on this server."));
                    });
                } catch { reject(coded("sftp-unavailable", "SFTP is unavailable on this server.")); }
            });
            if (!hasLease() || entry.client !== client || entry.transportGeneration !== generation) {
                if (sftp && !sftp.execFallback) { try { sftp.end(); } catch { /* best effort */ } }
                throw coded("host-unreachable", "The SSH connection closed during setup.");
            }
            let homePath;
            if (sftp?.execFallback) {
                if (entry.client !== client || client._sock?.destroyed || !client._sock?.writable) throw coded("host-unreachable", "The SSH connection closed during setup.");
                backend = await createExecBackend(client);
                homePath = backend.homePath;
            } else {
                entry.sftp = sftp;
                homePath = await new Promise((resolve, reject) => {
                    sftp.realpath(".", (error, path) => error ? reject(coded("sftp-unavailable", "Could not resolve the remote home folder.")) : resolve(path));
                });
                backend = sftpOps.createBackend(sftp, homePath);
            }
            if (!hasLease() || entry.client !== client || entry.transportGeneration !== generation
                || (sftp && !sftp.execFallback && entry.sftp !== sftp)) {
                if (sftp && !sftp.execFallback) { try { sftp.end(); } catch { /* best effort */ } }
                throw coded("host-unreachable", "The SSH connection closed during setup.");
            }
            if (typeof homePath !== "string" || !homePath.startsWith("/") || homePath.includes("\\")
                || homePath.includes("\0") || (homePath !== "/" && homePath.slice(1).split("/").some((part) => !part || part === "." || part === ".."))) {
                throw coded("invalid-path", "The server returned an invalid remote home path.");
            }
            entry.sftp = sftp?.execFallback ? null : sftp;
            entry.backend = backend;
            entry.homePath = homePath;
        entry.recordIdentity = JSON.stringify([record.host, record.port, record.user, record.authMethod, record.keyPath,
            record.hostKey?.algorithm || null, record.hostKey?.sha256 || null]);
        entry.requestedIdentity = null;
        return entry;
        } catch (error) {
            if (sftp && !sftp.execFallback) { try { sftp.end(); } catch { /* best effort */ } }
            throw error;
        }
    })().catch((error) => {
        if (entry.transportGeneration === generation) {
            if (entry.client === connectingClient && connectingClient) {
                clients.delete(connectingClient);
                try { connectingClient.end(); } catch { /* best effort */ }
                entry.client = null;
                entry.sftp = null;
                entry.backend = null;
                entry.homePath = null;
            }
            if (entry.requestedIdentity === identity) {
                entry.connectPromise = null;
                entry.requestedIdentity = null;
            }
        }
        throw error?.code ? error : coded(classifyError(error), "The SSH connection failed.");
    });
    return entry.connectPromise;
}

export async function acquireSession(record, getAuth, expectedIdentity) {
    if (shuttingDown) throw coded("service-unavailable", "The SSH service is shutting down.");
    if (!record.hostKey) throw hostKeyFailure(record, null);
    let entry = sessions.get(record.id);
    if (entry && expectedIdentity && entry.recordIdentity && entry.recordIdentity !== expectedIdentity) {
        if (entry.active || entry.staged) throw coded("connection-changed", "The saved connection changed during an operation.");
        if (entry.watches) resetTransport(entry);
        else { dispose(entry); entry = null; }
    }
    if (!entry) {
        entry = { id: record.id, active: 0, staged: 0, watches: 0, transportGeneration: 0, idleTimer: null, connectPromise: null,
            client: null, sftp: null, backend: null, homePath: null, closed: false, recordIdentity: null };
        sessions.set(record.id, entry);
    }
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    const identity = JSON.stringify([record.host, record.port, record.user, record.authMethod, record.keyPath,
        record.hostKey?.algorithm || null, record.hostKey?.sha256 || null]);
    if (entry.recordIdentity && entry.recordIdentity !== identity) {
        if (entry.active || entry.staged) throw coded("connection-changed", "The saved connection changed during an operation.");
        resetTransport(entry);
    }
    entry.active += 1;
    try {
        if (!entry.backend) await connect(entry, record, getAuth);
        if (entry.closed) throw coded("service-unavailable", "The SSH session closed.");
    } catch (error) { entry.active -= 1; throw error; }
    let released = false;
    return {
        backend: entry.backend, homePath: entry.homePath, entry,
        release() {
            if (released) return;
            released = true;
            entry.active = Math.max(0, entry.active - 1);
            if (!entry.active && !entry.staged && !entry.watches && !shuttingDown) {
                entry.idleTimer = setTimeout(() => { if (!entry.active && !entry.staged && !entry.watches) dispose(entry); }, IDLE_DISCONNECT_MS);
                entry.idleTimer.unref?.();
            }
        },
    };
}

export function retainStaged(entry) { entry.staged += 1; clearTimeout(entry.idleTimer); entry.idleTimer = null; }
export function releaseStaged(entry) {
    entry.staged = Math.max(0, entry.staged - 1);
    if (!entry.staged && !entry.active && !entry.watches && !shuttingDown) {
        entry.idleTimer = setTimeout(() => { if (!entry.active && !entry.staged && !entry.watches) dispose(entry); }, IDLE_DISCONNECT_MS);
        entry.idleTimer.unref?.();
    }
}

export function retainWatch(connectionId) {
    if (shuttingDown) throw coded("service-unavailable", "The SSH service is shutting down.");
    let entry = sessions.get(connectionId);
    if (!entry) {
        entry = { id: connectionId, active: 0, staged: 0, watches: 0, transportGeneration: 0,
            idleTimer: null, connectPromise: null, client: null, sftp: null, backend: null, homePath: null,
            closed: false, recordIdentity: null };
        sessions.set(connectionId, entry);
    }
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    entry.watches += 1;
    let released = false;
    return {
        entry,
        release() {
            if (released) return;
            released = true;
            entry.watches = Math.max(0, entry.watches - 1);
            if (!entry.watches && !entry.active && !entry.staged && !shuttingDown) {
                entry.idleTimer = setTimeout(() => {
                    if (!entry.watches && !entry.active && !entry.staged) dispose(entry);
                }, IDLE_DISCONNECT_MS);
                entry.idleTimer.unref?.();
            }
        },
    };
}

export async function ensureWatchSession(record, getAuth, expectedIdentity) {
    if (shuttingDown) throw coded("service-unavailable", "The SSH service is shutting down.");
    if (!record.hostKey) throw hostKeyFailure(record, null);
    let entry = sessions.get(record.id);
    if (!entry || !entry.watches) throw coded("watch-removed", "The SSH watch lease ended.");
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    const identity = expectedIdentity || JSON.stringify([record.host, record.port, record.user, record.authMethod, record.keyPath,
        record.hostKey?.algorithm || null, record.hostKey?.sha256 || null]);
    if (entry.recordIdentity && entry.recordIdentity !== identity) {
        if (entry.active || entry.staged) throw coded("connection-changed", "The saved connection changed during an operation.");
        resetTransport(entry);
    }
    if (!entry.backend) await connect(entry, record, getAuth);
    if (entry.closed || !entry.backend) throw coded("host-unreachable", "The SSH session is unavailable.");
    return { entry, backend: entry.backend, homePath: entry.homePath, transportGeneration: entry.transportGeneration };
}

export async function testConnection(connection) {
    if (shuttingDown) return { ok: false, code: "service-unavailable" };
    let auth;
    try { auth = await authFor(connection, connection); }
    catch (error) { return { ok: false, code: error.code || "auth-failed" }; }
    return await new Promise((resolve) => {
        const client = new Client();
        clients.add(client);
        let observedFingerprint = null;
        let banner = null;
        let settled = false;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            clients.delete(client);
            try { client.end(); } catch { /* best effort */ }
            resolve(result);
        };
        client.on("banner", (value) => { if (typeof value === "string") banner = value.slice(0, 512); });
        client.on("ready", () => finish({ ok: true, fingerprint: observedFingerprint, ...(banner ? { banner } : {}) }));
        client.on("timeout", () => finish({ ok: false, code: "timeout", ...(observedFingerprint ? { fingerprint: observedFingerprint } : {}) }));
        client.on("error", (error) => finish({ ok: false,
            code: observedFingerprint ? (hostKeyFailure(connection, observedFingerprint)?.code || classifyError(error)) : classifyError(error),
            ...(observedFingerprint ? { fingerprint: observedFingerprint } : {}) }));
        try {
            client.connect({ host: connection.host, port: connection.port, username: connection.user,
                readyTimeout: CONNECT_TIMEOUT_MS, tryKeyboard: false,
                keepaliveInterval: KEEPALIVE_INTERVAL_MS, keepaliveCountMax: KEEPALIVE_COUNT_MAX,
                hostVerifier: (rawHostKey) => {
                    observedFingerprint = fingerprintOf(rawHostKey);
                    return connection.hostKey ? sameHostKey(connection.hostKey, observedFingerprint) : false;
                }, ...auth });
        } catch (error) { finish({ ok: false, code: classifyError(error) }); }
    });
}

export async function shutdown() {
    shuttingDown = true;
    for (const entry of [...sessions.values()]) dispose(entry);
    for (const client of [...clients]) { try { client.end(); } catch { /* best effort */ } }
    clients.clear();
}

import { readFile, access } from "node:fs/promises";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import ssh2 from "../lib/ssh2.bundle.cjs";

const { Client, utils } = ssh2;
const CONNECT_TIMEOUT_MS = 8_000; // below the 10 s page-to-service request deadline
const clients = new Set();
let shuttingDown = false;

/** Expands a leading `~` (as users type it from ssh config habits) to the OS home folder. */
function expandHome(path) {
    return /^~(?=$|[\\/])/.test(path) ? join(homedir(), path.slice(1)) : path;
}

function coded(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function validateConnection(value) {
    if (!value || typeof value !== "object"
        || typeof value.host !== "string" || !value.host.trim() || value.host.includes("\0")
        || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535
        || typeof value.user !== "string" || !value.user.trim()
        || !["agent", "key", "password"].includes(value.authMethod)) throw coded("invalid-connection");
    if (value.authMethod === "password" && typeof value.password !== "string") throw coded("invalid-connection");
    if (value.authMethod === "key" && (typeof value.keyPath !== "string" || !value.keyPath.trim()
        || (value.passphrase !== undefined && typeof value.passphrase !== "string"))) throw coded("invalid-connection");
    if (value.hostKey !== null && value.hostKey !== undefined
        && (typeof value.hostKey.algorithm !== "string" || typeof value.hostKey.sha256 !== "string")) {
        throw coded("invalid-connection");
    }
}

function fingerprintOf(rawKey) {
    const keyBytes = Buffer.isBuffer(rawKey) ? rawKey : Buffer.from(rawKey);
    let algorithm = "unknown";
    try {
        const parsed = utils.parseKey(keyBytes);
        if (!Array.isArray(parsed) && !(parsed instanceof Error) && typeof parsed?.type === "string") algorithm = parsed.type;
        else if (Array.isArray(parsed) && typeof parsed[0]?.type === "string") algorithm = parsed[0].type;
    } catch { /* A malformed or unfamiliar host key still receives a stable raw-byte fingerprint. */ }
    const digest = createHash("sha256").update(keyBytes).digest("base64").replace(/=+$/u, "");
    return { algorithm, sha256: `SHA256:${digest}` };
}

function agentPath() {
    if (process.platform === "win32") return "\\\\.\\pipe\\openssh-ssh-agent";
    return process.env.SSH_AUTH_SOCK || "";
}

function classifyError(error) {
    const code = String(error?.code || "");
    if (["ETIMEDOUT", "ERR_SOCKET_TIMEOUT", "ERR_CLIENT_HANDSHAKE_TIMEOUT"].includes(code)
        || /timed?\s*out|timeout/iu.test(String(error?.message || ""))) return "timeout";
    if (["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN", "ENOTFOUND"].includes(code)) return "host-unreachable";
    if (code === "client-authentication" || code === "ERR_CLIENT_AUTHENTICATION" || error?.level === "client-authentication") return "auth-failed";
    if (code.startsWith("ERR_CRYPTO") || code === "ERR_OSSL_PEM_NO_START_LINE") return "invalid-key";
    return "auth-failed";
}

async function testConnection(connection) {
    validateConnection(connection);
    if (shuttingDown) return { ok: false, code: "service-unavailable" };

    let auth = {};
    if (connection.authMethod === "agent") {
        const path = agentPath();
        if (!path) return { ok: false, code: "agent-unavailable" };
        try { await access(path); } catch { return { ok: false, code: "agent-unavailable" }; }
        auth = { agent: path };
    } else if (connection.authMethod === "key") {
        let privateKey;
        try { privateKey = await readFile(expandHome(connection.keyPath)); }
        catch { return { ok: false, code: "invalid-key" }; }
        let parsed;
        try { parsed = utils.parseKey(privateKey, connection.passphrase || undefined); }
        catch { return { ok: false, code: "invalid-key" }; }
        if (parsed instanceof Error || (Array.isArray(parsed) && parsed[0] instanceof Error)) return { ok: false, code: "invalid-key" };
        auth = { privateKey, ...(connection.passphrase ? { passphrase: connection.passphrase } : {}) };
    } else {
        auth = { password: connection.password };
    }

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
            try { client.end(); } catch { /* The socket may already have closed. */ }
            resolve(result);
        };

        client.on("banner", (value) => {
            if (typeof value === "string") banner = value.slice(0, 512);
        });
        client.on("ready", () => finish({ ok: true, fingerprint: observedFingerprint, ...(banner ? { banner } : {}) }));
        client.on("timeout", () => finish({ ok: false, code: "timeout", ...(observedFingerprint ? { fingerprint: observedFingerprint } : {}) }));
        client.on("error", (error) => {
            if (observedFingerprint && !connection.hostKey) {
                finish({ ok: false, code: "host-key-untrusted", fingerprint: observedFingerprint });
                return;
            }
            if (observedFingerprint && connection.hostKey
                && (connection.hostKey.sha256 !== observedFingerprint.sha256
                    || connection.hostKey.algorithm !== observedFingerprint.algorithm)) {
                finish({ ok: false, code: "host-key-changed", fingerprint: observedFingerprint });
                return;
            }
            finish({ ok: false, code: classifyError(error), ...(observedFingerprint ? { fingerprint: observedFingerprint } : {}) });
        });

        try {
            client.connect({
                host: connection.host,
                port: connection.port,
                username: connection.user,
                readyTimeout: CONNECT_TIMEOUT_MS,
                tryKeyboard: false,
                hostVerifier: (rawHostKey) => {
                    observedFingerprint = fingerprintOf(rawHostKey);
                    if (!connection.hostKey) return false;
                    return connection.hostKey.algorithm === observedFingerprint.algorithm
                        && connection.hostKey.sha256 === observedFingerprint.sha256;
                },
                ...auth,
            });
        } catch (error) {
            finish({ ok: false, code: classifyError(error) });
        }
    });
}

persephone.service.onRequest(async (message) => {
    if (message?.op !== "test") return { ok: false, code: "invalid-connection" };
    try {
        return await testConnection(message.connection);
    } catch (error) {
        // Never serialize library text: it may contain user or key material.
        return { ok: false, code: error?.code === "invalid-connection" ? "invalid-connection" : "service-error" };
    }
});

persephone.service.onShutdown(async () => {
    shuttingDown = true;
    for (const client of [...clients]) {
        try { client.end(); } catch { /* Shutdown is best effort for sockets already closed. */ }
    }
    clients.clear();
});

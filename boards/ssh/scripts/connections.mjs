import { expandHome, testConnection } from "./sessions.mjs";

const SECRET_PREFIX = "SSH_";
let connectionCache = new Map();

export function coded(code, message = code) {
    const error = new Error(message);
    error.code = code;
    return error;
}

export function validateConnection(value) {
    const uuid = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
    if (!value || typeof value !== "object" || Array.isArray(value)
        || !uuid.test(value.id) || typeof value.name !== "string" || !value.name.trim()
        || typeof value.host !== "string" || !value.host.trim() || value.host.includes("\0")
        || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535
        || typeof value.user !== "string" || !value.user.trim()
        || !["agent", "key", "password"].includes(value.authMethod)
        || typeof value.keyPath !== "string" || typeof value.startFolder !== "string"
        || typeof value.writable !== "boolean"
        || !(value.hostKey === null || (value.hostKey && typeof value.hostKey === "object"
            && typeof value.hostKey.algorithm === "string" && typeof value.hostKey.sha256 === "string"))) {
        throw coded("invalid-connection", "Saved SSH connection data is invalid.");
    }
    if (value.startFolder && !isAbsoluteRemotePath(value.startFolder)) {
        throw coded("invalid-connection", "Saved SSH start folder is invalid.");
    }
    return value;
}

export function isAbsoluteRemotePath(value) {
    return typeof value === "string" && value.startsWith("/") && !value.includes("\\") && !value.includes("\0")
        && (value === "/" || value.slice(1).split("/").every((part) => part && part !== "." && part !== ".."));
}

function secretNames(id) {
    const token = id.toUpperCase().replaceAll("-", "_");
    return { password: `${SECRET_PREFIX}${token}_PASSWORD`, passphrase: `${SECRET_PREFIX}${token}_PASSPHRASE` };
}

export async function readConnections() {
    if (!globalThis.persephone?.var || typeof persephone.var.get !== "function") {
        throw coded("board-vars-unavailable", "SSH connection storage is unavailable.");
    }
    let raw;
    try { raw = await persephone.var.get("SSH_CONNECTIONS"); }
    catch (error) {
        if (error?.code === "board-vars-declined") throw coded("board-vars-declined", "Allow access to SSH connection storage in Persephone.");
        if (error?.code === "window-unavailable") throw coded("window-unavailable", "The Persephone window is unavailable for SSH storage.");
        throw coded("board-vars-unavailable", "SSH connection storage could not be read.");
    }
    if (raw == null || raw === "") { connectionCache = new Map(); return []; }
    let records;
    try { records = JSON.parse(raw); } catch { throw coded("invalid-connection", "Saved SSH connection data is malformed."); }
    if (!Array.isArray(records)) throw coded("invalid-connection", "Saved SSH connection data is malformed.");
    const ids = new Set();
    for (const record of records) {
        validateConnection(record);
        const normalizedId = record.id.toLowerCase();
        if (ids.has(normalizedId)) throw coded("invalid-connection", "Saved SSH connection data contains duplicate IDs.");
        ids.add(normalizedId);
    }
    connectionCache = new Map(records.map((record) => [record.id.toLowerCase(), record]));
    return records;
}

export async function getConnection(id) {
    if (typeof id !== "string") throw coded("unknown-connection", "This SSH connection is no longer saved.");
    await readConnections();
    const record = connectionCache.get(id.toLowerCase());
    if (!record) throw coded("unknown-connection", "This SSH connection is no longer saved.");
    return record;
}

export function identityOf(record) {
    return JSON.stringify([record.host, record.port, record.user, record.authMethod, record.keyPath,
        record.hostKey?.algorithm || null, record.hostKey?.sha256 || null]);
}

export async function loadAuth(record) {
    const names = secretNames(record.id);
    const auth = {};
    const secret = async (name) => {
        try { return await persephone.var.get(name); }
        catch (error) {
            if (error?.code === "board-vars-declined") throw coded("board-vars-declined", "Allow access to SSH credentials in Persephone.");
            if (error?.code === "window-unavailable") throw coded("window-unavailable", "The Persephone window is unavailable for SSH credentials.");
            throw coded("board-vars-unavailable", "SSH credentials could not be read.");
        }
    };
    if (record.authMethod === "password") {
        auth.password = await secret(names.password);
        if (typeof auth.password !== "string") throw coded("auth-failed", "The saved password is missing.");
    } else if (record.authMethod === "key") {
        auth.passphrase = await secret(names.passphrase) || undefined;
    }
    return auth;
}

export { expandHome, testConnection };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const MAX_PATH_LENGTH = 4096;
export const MAX_HREF_LENGTH = 8192;
const genericInvalidCodes = new Set(["invalid-path", "invalid-href", "invalid-range", "invalid-write", "invalid-write-chunk", "file-too-large", "protected-path"]);
const genericFailureCodes = new Set(["unknown-connection", "connection-changed", "service-unavailable", "write-closed", "write-cleanup-failed", "already-exists"]);
export function coded(code, message = code) {
    const mapped = genericInvalidCodes.has(code) ? "provider-invalid-result" : genericFailureCodes.has(code) || code === "aborted" ? "provider-failed" : code;
    const error = new Error(message); error.code = mapped; return error;
}

export function validatePath(value) {
    if (typeof value !== "string" || value.length > MAX_PATH_LENGTH || !value.startsWith("/")
        || /[\0\r\n\\]/u.test(value)) throw coded("invalid-path", "The FTP path is invalid.");
    if (value !== "/" && value.slice(1).split("/").some((part) => !part || part === "." || part === "..")) {
        throw coded("invalid-path", "The FTP path is invalid.");
    }
    if (value !== "/" && value.slice(1).split("/").some((part) => part.length > 255)) throw coded("invalid-path", "The FTP path is too long.");
    return value;
}
export function validateSegment(name) {
    if (typeof name !== "string" || !name || name.length > 255 || name === "." || name === ".."
        || /[\/\\\0\r\n]/u.test(name)) throw coded("invalid-path", "The FTP filename is invalid.");
    return name;
}
export function childPath(parent, name) {
    validatePath(parent); validateSegment(name);
    return validatePath(parent === "/" ? `/${name}` : `${parent}/${name}`);
}
export function basename(path) { validatePath(path); return path === "/" ? "" : path.slice(path.lastIndexOf("/") + 1); }
export function parentPath(path) {
    validatePath(path); if (path === "/") return null;
    const i = path.lastIndexOf("/"); return i <= 0 ? "/" : path.slice(0, i);
}
export function encodeHref(connectionId, path) {
    if (!UUID.test(String(connectionId))) throw coded("unknown-connection", "This FTP connection is no longer saved.");
    validatePath(path);
    const href = `ftp://${connectionId}/${path === "/" ? "" : path.slice(1).split("/").map((part) => encodeURIComponent(part)).join("/")}`;
    if (href.length > MAX_HREF_LENGTH) throw coded("invalid-href", "The FTP link is too long.");
    return href;
}
export function parseHref(value) {
    if (typeof value !== "string" || value.length > MAX_HREF_LENGTH) throw coded("invalid-href", "The FTP link is invalid.");
    // Check the original form before URL normalization can erase dot segments or delimiters.
    const match = /^ftp:\/\/([^/?#@]+)(\/[^?#]*)$/iu.exec(value);
    if (!match || !UUID.test(match[1])) throw coded("invalid-href", "The FTP link is invalid.");
    let url;
    try { url = new URL(value); } catch { throw coded("invalid-href", "The FTP link is invalid."); }
    if (url.protocol !== "ftp:" || url.username || url.password || url.port || url.search || url.hash
        || url.hostname.toLowerCase() !== match[1].toLowerCase()) throw coded("invalid-href", "The FTP link is invalid.");
    const rawSegments = match[2].split("/");
    const decoded = [];
    for (const raw of rawSegments.slice(1)) {
        let part;
        try { part = decodeURIComponent(raw); } catch { throw coded("invalid-href", "The FTP link encoding is invalid."); }
        if (part.includes("/") || part.includes("\\") || /[\0\r\n]/u.test(part) || part === "." || part === ".."
            || (!part && match[2] !== "/")) throw coded("invalid-href", "The FTP link path is invalid.");
        decoded.push(part);
    }
    const path = decoded.length ? `/${decoded.join("/")}` : "/";
    validatePath(path);
    return { connectionId: url.hostname, path };
}
export function assertMutablePath(path, home) {
    validatePath(path);
    if (path === "/" || (home && path === home)) throw coded("protected-path", "The filesystem root and home cannot be changed.");
}

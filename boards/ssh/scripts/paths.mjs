import { coded, isAbsoluteRemotePath } from "./connections.mjs";

const UUID = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
export const MAX_PATH_LENGTH = 4096;
export const MAX_HREF_LENGTH = 8192;

export function validatePath(value) {
    if (!isAbsoluteRemotePath(value) || value.length > MAX_PATH_LENGTH) {
        throw coded("invalid-path", "The remote path is invalid.");
    }
    return value;
}

export function encodeHref(connectionId, path) {
    validatePath(path);
    if (!UUID.test(connectionId)) throw coded("unknown-connection", "This SSH connection is no longer saved.");
    const encoded = path.split("/").map((part) => encodeURIComponent(part)).join("/");
    const href = `ssh://${connectionId}${encoded}`;
    if (href.length > MAX_HREF_LENGTH) throw coded("invalid-path", "The remote link is too long.");
    return href;
}

export function parseHref(value) {
    if (typeof value !== "string" || value.length > MAX_HREF_LENGTH) throw coded("invalid-href", "The SSH link is invalid.");
    let url;
    try { url = new URL(value); } catch { throw coded("invalid-href", "The SSH link is invalid."); }
    if (url.protocol !== "ssh:" || !url.hostname || url.username || url.password || url.port
        || url.search || url.hash || url.hostname.includes("%") || !UUID.test(url.hostname)) {
        throw coded("invalid-href", "The SSH link is invalid.");
    }
    let path;
    try {
        const encodedSegments = url.pathname.split("/");
        path = encodedSegments.map((segment) => decodeURIComponent(segment)).join("/");
    } catch { throw coded("invalid-href", "The SSH link contains invalid encoding."); }
    // URL normalizes dot segments, so inspect the original path before trusting the parsed URL.
    const match = /^ssh:\/\/([^/?#]+)(\/[^?#]*)$/i.exec(value);
    if (!match || match[1].toLowerCase() !== url.hostname.toLowerCase()) throw coded("invalid-href", "The SSH link is invalid.");
    const rawSegments = match[2].split("/");
    for (const raw of rawSegments.slice(1)) {
        if (raw === "" && match[2] === "/") continue;
        let segment;
        try { segment = decodeURIComponent(raw); } catch { throw coded("invalid-href", "The SSH link contains invalid encoding."); }
        if (!segment || segment === "." || segment === ".." || segment.includes("/") || segment.includes("\\") || segment.includes("\0")) {
            throw coded("invalid-href", "The SSH link contains an invalid path segment.");
        }
    }
    validatePath(path);
    return { connectionId: url.hostname, path };
}

export function childPath(parent, name) {
    validatePath(parent);
    if (typeof name !== "string" || !name || name.length > 255 || name === "." || name === ".."
        || /[\\/\0]/.test(name)) throw coded("invalid-path", "The remote filename is invalid.");
    const path = parent === "/" ? `/${name}` : `${parent}/${name}`;
    return validatePath(path);
}

export function basename(path) { validatePath(path); return path.slice(path.lastIndexOf("/") + 1); }
export function parentPath(path) {
    validatePath(path);
    if (path === "/") return null;
    const parent = path.slice(0, path.lastIndexOf("/"));
    return parent || "/";
}

export function assertMutablePath(path, homePath) {
    validatePath(path);
    if (path === "/" || (homePath && path === homePath)) {
        throw coded("protected-path", "The filesystem root and remote home cannot be changed.");
    }
}

const coded = (code, message) => Object.assign(new Error(message), { code });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const MAX_PATH = 8192;
const MAX_HREF = 16384;

export function validateSegment(value) {
    if (typeof value !== "string" || !value || value === "." || value === ".." || value.includes("/") || value.includes("\\") || CONTROL.test(value)) {
        throw coded("invalid-path", "The Kudu path is invalid.");
    }
    return value;
}
export function validatePath(value) {
    if (typeof value !== "string" || value.length > MAX_PATH || !value.startsWith("/") || CONTROL.test(value) || value.includes("\\")) {
        throw coded("invalid-path", "The Kudu path is invalid.");
    }
    if (value === "/") return value;
    const parts = value.slice(1).split("/");
    if (parts.some((part) => !part || part === "." || part === "..")) throw coded("invalid-path", "The Kudu path is invalid.");
    for (const part of parts) validateSegment(part);
    return value;
}
export function childPath(parent, name) {
    validatePath(parent); validateSegment(name);
    const result = parent === "/" ? `/${name}` : `${parent}/${name}`;
    return validatePath(result);
}
export function parentPath(value) {
    validatePath(value);
    if (value === "/") return null;
    const index = value.lastIndexOf("/");
    return index === 0 ? "/" : value.slice(0, index);
}
export function basename(value) { validatePath(value); return value === "/" ? "/" : value.slice(value.lastIndexOf("/") + 1); }
export function encodeHref(connectionId, value) {
    if (typeof connectionId !== "string" || !UUID.test(connectionId)) throw coded("invalid-href", "The Kudu link is invalid.");
    validatePath(value);
    const parts = value === "/" ? [] : value.slice(1).split("/");
    const href = `kudu://${connectionId.toLowerCase()}/${parts.map(encodeURIComponent).join("/")}`;
    if (href.length > MAX_HREF) throw coded("invalid-href", "The Kudu link is too long.");
    return href;
}
export function parseHref(value) {
    if (typeof value !== "string" || value.length > MAX_HREF || CONTROL.test(value)) throw coded("invalid-href", "The Kudu link is invalid.");
    // Check raw segments before URL parsing; URL normalizes dot segments.
    const match = /^kudu:\/\/([^/?#]+)(\/[^?#]*)?$/iu.exec(value);
    if (!match || match[1].includes("@") || match[1].includes(":")) throw coded("invalid-href", "The Kudu link is invalid.");
    const connectionId = match[1];
    if (!UUID.test(connectionId)) throw coded("invalid-href", "The Kudu link is invalid.");
    const rawPath = match[2] || "/";
    const rawSegments = rawPath === "/" ? [] : rawPath.slice(1).split("/");
    if (rawSegments.some((part) => !part)) throw coded("invalid-href", "The Kudu link is invalid.");
    const decoded = rawSegments.map((part) => {
        if (/%(?:2f|5c)/iu.test(part)) throw coded("invalid-href", "The Kudu link is invalid.");
        try { return decodeURIComponent(part); } catch { throw coded("invalid-href", "The Kudu link is invalid."); }
    });
    const path = decoded.length ? `/${decoded.map((part) => { validateSegment(part); return part; }).join("/")}` : "/";
    return { connectionId: connectionId.toLowerCase(), path: validatePath(path) };
}
export function encodeVfsPath(value, { directory = false } = {}) {
    validatePath(value);
    const parts = value === "/" ? [] : value.slice(1).split("/");
    const encoded = parts.map(encodeURIComponent).join("/");
    return `/api/vfs/${encoded}${directory && encoded ? "/" : ""}`;
}
export function assertMutablePath(value) {
    validatePath(value);
    if (value === "/") throw coded("invalid-path", "The Kudu home folder cannot be changed.");
    return value;
}

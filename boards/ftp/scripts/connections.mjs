export const STORAGE_KEY = "FTP_CONNECTIONS";
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const protocols = new Set(["ftp", "ftps-explicit", "ftps-implicit"]);

export function secretName(id) { return `FTP_${String(id).toUpperCase().replaceAll("-", "_")}_PASSWORD`; }
export function validStartFolder(value) {
    if (value === "") return true;
    if (!value.startsWith("/") || value.includes("\\") || /[\0\r\n]/u.test(value)) return false;
    return value === "/" || value.slice(1).split("/").every((part) => part && part !== "." && part !== "..");
}
export function validateDraft(draft) {
    if (!draft || typeof draft !== "object" || typeof draft.name !== "string" || !draft.name.trim()
        || typeof draft.host !== "string" || !draft.host.trim() || /[\u0000-\u0020\u007f]/u.test(draft.host.trim())
        || !Number.isInteger(Number(draft.port)) || Number(draft.port) < 1 || Number(draft.port) > 65535
        || !protocols.has(draft.protocol) || typeof draft.user !== "string" || /[\u0000-\u001f\u007f]/u.test(draft.user)
        || typeof draft.password !== "string" || /[\u0000-\u001f\u007f]/u.test(draft.password)
        || typeof draft.startFolder !== "string" || !validStartFolder(draft.startFolder)
        || typeof draft.writable !== "boolean") return "invalid-connection";
    return null;
}
async function fingerprint(pem) {
    const body = pem.replace(/-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----|\s/gu, "");
    if (!body || !/^[A-Za-z0-9+/]+={0,2}$/u.test(body)) return null;
    const bytes = Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return [...digest].map((n) => n.toString(16).padStart(2, "0").toUpperCase()).join(":");
}
export async function validRecord(row) {
    const keys = ["id", "name", "host", "port", "protocol", "user", "startFolder", "writable", "certificate"];
    if (!row || typeof row !== "object" || !idPattern.test(row.id) || typeof row.name !== "string" || !row.name.trim()
        || Object.keys(row).some((key) => !keys.includes(key)) || typeof row.host !== "string" || !row.host.trim() || /[\u0000-\u0020\u007f]/u.test(row.host) || !Number.isInteger(row.port) || row.port < 1 || row.port > 65535
        || !protocols.has(row.protocol) || typeof row.user !== "string" || typeof row.startFolder !== "string"
        || !validStartFolder(row.startFolder) || typeof row.writable !== "boolean") return false;
    if (row.certificate === null) return true;
    if (!row.certificate || typeof row.certificate.sha256 !== "string" || typeof row.certificate.pem !== "string") return false;
    try { return await fingerprint(row.certificate.pem) === row.certificate.sha256; } catch { return false; }
}
export async function loadConnections() {
    const raw = await persephone.var.get(STORAGE_KEY);
    if (raw === undefined || raw === null || raw === "") return [];
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows)) throw new Error("malformed");
    const ids = new Set();
    for (const row of rows) {
        if (!(await validRecord(row)) || ids.has(row.id)) throw new Error("malformed");
        ids.add(row.id);
    }
    return rows;
}
export async function loadSavedConnection(connectionId) {
    if (typeof connectionId !== "string" || !idPattern.test(connectionId)) {
        const error = new Error("The FTP connection is no longer saved."); error.code = "unknown-connection"; throw error;
    }
    const rows = await loadConnections();
    const record = rows.find((row) => row.id.toLowerCase() === connectionId.toLowerCase());
    if (!record) { const error = new Error("The FTP connection is no longer saved."); error.code = "unknown-connection"; throw error; }
    const savedPassword = await persephone.var.get(secretName(record.id));
    const password = savedPassword == null ? "" : savedPassword;
    if (typeof password !== "string") { const error = new Error("The saved FTP password is unavailable."); error.code = "auth-failed"; throw error; }
    return { record, password };
}
export async function persistConnections(rows) { await persephone.var.set(STORAGE_KEY, JSON.stringify(rows)); }

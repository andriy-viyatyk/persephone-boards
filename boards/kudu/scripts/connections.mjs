export const STORAGE_KEY = "KUDU_CONNECTIONS";

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const recordKeys = ["id", "name", "scmUrl", "authMethod", "tenant", "user", "startFolder", "writable"];
const controlCharacters = /[\u0000-\u001f\u007f]/u;
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu;

export function secretName(id) {
    return `KUDU_${String(id).toUpperCase().replaceAll("-", "_")}_PASSWORD`;
}

export function validTenant(value) {
    if (typeof value !== "string" || value === "") return value === "";
    if (value.length > 253 || controlCharacters.test(value) || /\s|^-/u.test(value)) return false;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value)) return true;
    const labels = value.split(".");
    return labels.every((label) => dnsLabel.test(label) && !label.startsWith("-"));
}

export function validStartFolder(value) {
    if (typeof value !== "string" || controlCharacters.test(value) || value.includes("\\") || value.startsWith("/")) return false;
    if (value === "") return true;
    return value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

export function normalizeScmUrl(value) {
    if (typeof value !== "string") return null;
    const input = value.trim();
    if (!input || controlCharacters.test(input) || input.includes("\\")) return null;
    let candidate = input;
    if (!candidate.includes("://")) {
        if (!dnsLabel.test(candidate)) return null;
        candidate = `https://${candidate}.scm.azurewebsites.net`;
    }
    if (!/^https?:\/\/[^/?#]+\/?$/iu.test(candidate)) return null;
    let url;
    try { url = new URL(candidate); } catch { return null; }
    if (!new Set(["http:", "https:"]).has(url.protocol) || !url.hostname || url.username || url.password
        || (url.pathname !== "" && url.pathname !== "/") || url.search || url.hash) return null;
    return url.origin.replace(/\/$/u, "");
}

function validDnsHost(hostname) {
    if (!hostname || hostname.length > 253 || hostname.endsWith(".")) return false;
    const labels = hostname.split(".");
    return labels.length > 1 && labels.every((label) => dnsLabel.test(label));
}

export function allowBearerHost(value) {
    let url;
    try { url = new URL(value); } catch { return false; }
    if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || !validDnsHost(url.hostname)) return false;
    const labels = url.hostname.toLowerCase().split(".");
    const label = (part) => dnsLabel.test(part);
    const is = (...pattern) => pattern.length === labels.length && pattern.every((part, index) => part === "*" ? label(labels[index]) : part === labels[index]);
    return is("*", "scm", "azurewebsites", "net")
        || is("*", "scm", "*", "azurewebsites", "net")
        || is("*", "scm", "*", "p", "azurewebsites", "net")
        || is("*", "scm", "azurewebsites", "us")
        || is("*", "scm", "*", "azurewebsites", "us")
        || is("*", "scm", "chinacloudsites", "cn")
        || is("*", "scm", "*", "chinacloudsites", "cn")
        || is("*", "scm", "*", "appserviceenvironment", "net");
}

export function validateDraft(draft, { requirePassword = false } = {}) {
    if (!draft || typeof draft !== "object" || typeof draft.name !== "string" || !draft.name.trim()
        || controlCharacters.test(draft.name)
        || typeof draft.scmUrl !== "string" || !normalizeScmUrl(draft.scmUrl)
        || !["azure-cli", "publishing"].includes(draft.authMethod)
        || typeof draft.tenant !== "string" || !validTenant(draft.tenant)
        || typeof draft.user !== "string" || controlCharacters.test(draft.user)
        || typeof draft.password !== "string" || controlCharacters.test(draft.password)
        || typeof draft.startFolder !== "string" || !validStartFolder(draft.startFolder)
        || typeof draft.writable !== "boolean") return "invalid-connection";
    const scmUrl = normalizeScmUrl(draft.scmUrl);
    if (draft.authMethod === "azure-cli") {
        if (new URL(scmUrl).protocol !== "https:" || !allowBearerHost(scmUrl)) return "token-host";
        if (draft.user || draft.password) return "invalid-connection";
    } else if (!draft.user.trim() || ((requirePassword || draft.password !== "") && !draft.password)) {
        return "invalid-connection";
    }
    return null;
}

export function validRecord(row) {
    if (!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).some((key) => !recordKeys.includes(key))
        || !idPattern.test(row.id) || typeof row.name !== "string" || !row.name.trim() || controlCharacters.test(row.name)
        || typeof row.scmUrl !== "string" || normalizeScmUrl(row.scmUrl) !== row.scmUrl
        || !["azure-cli", "publishing"].includes(row.authMethod)
        || typeof row.tenant !== "string" || !validTenant(row.tenant)
        || typeof row.user !== "string" || controlCharacters.test(row.user)
        || typeof row.startFolder !== "string" || !validStartFolder(row.startFolder)
        || typeof row.writable !== "boolean") return false;
    if (row.authMethod === "azure-cli") return row.user === "" && allowBearerHost(row.scmUrl);
    return row.tenant === "" && row.user.trim().length > 0;
}

export async function loadConnections() {
    const raw = await persephone.var.get(STORAGE_KEY);
    if (raw === undefined || raw === null || raw === "") return [];
    let rows;
    try { rows = JSON.parse(raw); } catch { throw new Error("malformed"); }
    if (!Array.isArray(rows)) throw new Error("malformed");
    const ids = new Set();
    for (const row of rows) {
        if (!validRecord(row) || ids.has(row.id.toLowerCase())) throw new Error("malformed");
        ids.add(row.id.toLowerCase());
    }
    return rows;
}

export async function loadSavedConnection(connectionId) {
    if (typeof connectionId !== "string" || !idPattern.test(connectionId)) {
        const error = new Error("Unknown Kudu connection."); error.code = "invalid-connection"; throw error;
    }
    const rows = await loadConnections();
    const record = rows.find((row) => row.id.toLowerCase() === connectionId.toLowerCase());
    if (!record) { const error = new Error("Unknown Kudu connection."); error.code = "invalid-connection"; throw error; }
    const savedPassword = record.authMethod === "publishing" ? await persephone.var.get(secretName(record.id)) : "";
    const password = savedPassword == null ? "" : savedPassword;
    if (typeof password !== "string") { const error = new Error("Saved Kudu credentials are unavailable."); error.code = "auth-failed"; throw error; }
    return { record, password };
}

export async function persistConnections(rows) {
    await persephone.var.set(STORAGE_KEY, JSON.stringify(rows));
}

import { validateDraft, allowBearerHost, loadSavedConnection } from "./connections.mjs";
import { getToken, invalidateToken, clearAuth } from "./auth.mjs";
import { encodeVfsPath } from "./paths.mjs";

const MAX_ACTIVE = 4;
const queues = new Map();
const activeControllers = new Set();
let shuttingDown = false;
const coded = (code, message) => Object.assign(new Error(message), { code });

export function mapError(error, connectionId = "") {
    if (error?.code && /^[a-z0-9-]{1,48}$/u.test(error.code)) return error;
    const code = String(error?.code || "").toUpperCase();
    if (error?.name === "AbortError" || code === "ABORT_ERR") return coded("aborted", "The Kudu request was cancelled.");
    if (code === "ETIMEDOUT" || error?.name === "TimeoutError") return coded("timeout", "The Kudu request timed out.");
    return coded("host-unreachable", `Kudu connection ${connectionId}: the server could not be reached.`);
}
function statusError(status, connectionId) {
    const entries = {
        401: ["auth-failed", "Authentication failed."], 403: ["permission-denied", "The server denied this operation."],
        404: ["file-not-found", "The requested path was not found."], 409: ["conflict", "The server reported a conflict."],
        412: ["precondition", "The file changed before this operation completed."], 413: ["too-large", "The upload exceeds the server's size limit."],
    };
    const [code, message] = entries[status] || (status >= 500 ? ["server-error", "The Kudu server failed this request."] : ["service-error", "The Kudu server rejected this request."]);
    return coded(code, `Kudu connection ${connectionId}: ${message}`);
}
function connectionQueue(id) {
    let queue = queues.get(id);
    if (!queue) { queue = { active: 0, waiters: [] }; queues.set(id, queue); }
    return queue;
}
async function takeSlot(id, signal) {
    if (shuttingDown) throw coded("service-unavailable", "The Kudu service is shutting down.");
    if (signal?.aborted) throw coded("aborted", "The Kudu request was cancelled.");
    const queue = connectionQueue(id);
    if (queue.active < MAX_ACTIVE && queue.waiters.length === 0) { queue.active++; return () => release(queue); }
    return await new Promise((resolve, reject) => {
        const waiter = { resolve, reject, signal, abort: null };
        waiter.abort = () => { const i = queue.waiters.indexOf(waiter); if (i >= 0) queue.waiters.splice(i, 1); reject(coded("aborted", "The Kudu request was cancelled.")); };
        signal?.addEventListener("abort", waiter.abort, { once: true });
        queue.waiters.push(waiter);
        if (signal?.aborted) waiter.abort();
    });
}
function release(queue) {
    while (queue.waiters.length) {
        const waiter = queue.waiters.shift();
        waiter.signal?.removeEventListener("abort", waiter.abort);
        if (waiter.signal?.aborted) { waiter.reject(coded("aborted", "The Kudu request was cancelled.")); continue; }
        waiter.resolve(() => release(queue)); return;
    }
    queue.active = Math.max(0, queue.active - 1);
}
function requestUrl(record, path, directory, query) {
    const canonical = new URL(record.scmUrl);
    if (canonical.username || canonical.password || canonical.pathname !== "/" || canonical.search || canonical.hash
        || !["https:", "http:"].includes(canonical.protocol)) throw coded("invalid-connection", "The saved Kudu URL is invalid.");
    if (record.authMethod === "azure-cli" && !allowBearerHost(canonical.href)) throw coded("token-host", "Azure sign-in is limited to HTTPS App Service SCM hosts.");
    const url = new URL(encodeVfsPath(path, { directory }), canonical.origin);
    if (query) url.search = new URLSearchParams(query).toString();
    return url;
}
function authHeader(record, password, token) {
    if (record.authMethod === "azure-cli") return `Bearer ${token}`;
    return `Basic ${Buffer.from(`${record.user}:${password}`, "utf8").toString("base64")}`;
}
function combineSignals(signal) {
    if (!signal) return shutdownSignal.signal;
    return AbortSignal.any([signal, shutdownSignal.signal]);
}
const shutdownSignal = new AbortController();

export async function requestVfs(connectionId, record, password, path, options = {}) {
    const { method = "GET", directory = false, query = null, headers = {}, bodyFactory = null, signal, protectPut = false, acceptStatuses = [] } = options;
    const id = String(connectionId || record?.id || "unknown");
    const release = await takeSlot(id, signal);
    let currentSignal = protectPut && method === "PUT" ? shutdownSignal.signal : combineSignals(signal);
    try {
        const url = requestUrl(record, path, directory, query);
        let retried = false;
        while (true) {
            if (signal?.aborted && !(protectPut && retried)) throw coded("aborted", "The Kudu request was cancelled.");
            let token = "";
            if (record.authMethod === "azure-cli") token = await getToken(record.tenant || "");
            if (signal?.aborted && !(protectPut && retried)) throw coded("aborted", "The Kudu request was cancelled.");
            const requestHeaders = new Headers(headers);
            requestHeaders.set("Authorization", authHeader(record, password, token));
            let body = bodyFactory ? bodyFactory() : undefined;
            const init = { method, headers: requestHeaders, body, redirect: "manual", signal: currentSignal };
            if (body && typeof body.pipe === "function") init.duplex = "half";
            let response, controller;
            try {
                controller = new AbortController(); activeControllers.add(controller);
                const composed = AbortSignal.any([currentSignal, controller.signal]);
                response = await fetch(url, { ...init, signal: composed });
            } catch (e) {
                if (shuttingDown) throw coded("service-unavailable", "The Kudu service is shutting down.");
                throw mapError(e, id);
            } finally { if (controller) activeControllers.delete(controller); }
            if (response.status >= 300 && response.status < 400) { await response.body?.cancel().catch(() => {}); throw coded("service-error", `Kudu connection ${id}: redirects are not allowed.`); }
            if (response.status === 401 && record.authMethod === "azure-cli" && !retried) {
                await response.body?.cancel().catch(() => {}); invalidateToken(record.tenant || ""); retried = true;
                await getToken(record.tenant || "", true); continue;
            }
            if (response.status === 403 && record.authMethod === "azure-cli") invalidateToken(record.tenant || "");
            if (!response.ok && !acceptStatuses.includes(response.status)) { await response.body?.cancel().catch(() => {}); throw statusError(response.status, id); }
            return response;
        }
    } catch (e) {
        const safe = mapError(e, id);
        if (!safe.message.startsWith(`Kudu connection ${id}:`)) throw coded(safe.code || "service-error", `Kudu connection ${id}: ${safe.message}`);
        throw safe;
    }
    finally { release(); }
}

export async function testDraft(draft) {
    const invalid = validateDraft(draft, { requirePassword: draft?.authMethod === "publishing" });
    if (invalid) return { ok: false, code: invalid };
    try {
        const record = { ...draft, id: "00000000-0000-4000-8000-000000000001" };
        const response = await requestVfs(record.id, record, draft.password, `/${draft.startFolder.split("/").filter(Boolean).join("/")}` || "/", { directory: true });
        await response.body?.cancel().catch(() => {});
        return { ok: true, method: draft.authMethod };
    } catch (e) { return { ok: false, code: mapError(e).code || "service-error" }; }
}

export async function loadAuthorized(connectionId) {
    const saved = await loadSavedConnection(connectionId);
    return { ...saved };
}
export async function shutdownHttp() {
    if (shuttingDown) return;
    shuttingDown = true; shutdownSignal.abort();
    clearAuth();
    for (const controller of activeControllers) controller.abort();
    activeControllers.clear();
    for (const queue of queues.values()) for (const waiter of queue.waiters.splice(0)) {
        waiter.signal?.removeEventListener("abort", waiter.abort);
        waiter.reject(coded("service-unavailable", "The Kudu service is shutting down."));
    }
    queues.clear();
}
export { allowBearerHost };

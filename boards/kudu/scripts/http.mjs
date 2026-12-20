import { validateDraft, allowBearerHost, loadSavedConnection } from "./connections.mjs";
import { getToken, invalidateToken, clearAuth } from "./auth.mjs";
import { encodeVfsPath } from "./paths.mjs";

const MAX_ACTIVE = 4;
const MAX_TERMINAL_GETS = 8;
const MAX_TERMINAL_POSTS = 8;
const queues = new Map();
const activeControllers = new Set();
const terminalControllers = new Set();
const terminalSlots = { get: { active: 0, waiters: [] }, post: { active: 0, waiters: [] } };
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

async function takeTerminalSlot(kind, signal) {
    const slots = terminalSlots[kind];
    const limit = kind === "get" ? MAX_TERMINAL_GETS : MAX_TERMINAL_POSTS;
    if (shuttingDown || signal?.aborted) throw coded("aborted", "The terminal request was cancelled.");
    if (slots.active < limit && !slots.waiters.length) { slots.active++; return () => release(slots); }
    return await new Promise((resolve, reject) => {
        const waiter = { signal, abort: null, resolve, reject };
        waiter.abort = () => {
            const index = slots.waiters.indexOf(waiter);
            if (index >= 0) slots.waiters.splice(index, 1);
            reject(coded("aborted", "The terminal request was cancelled."));
        };
        signal?.addEventListener("abort", waiter.abort, { once: true });
        slots.waiters.push(waiter);
        if (signal?.aborted) waiter.abort();
    });
}

function webSshUrl(record, endpoint, query = {}) {
    const canonical = new URL(record.scmUrl);
    if (canonical.username || canonical.password || canonical.pathname !== "/" || canonical.search || canonical.hash
        || !["https:", "http:"].includes(canonical.protocol)) throw coded("invalid-connection", "The saved Kudu URL is invalid.");
    if (record.authMethod === "azure-cli" && !allowBearerHost(canonical.href)) throw coded("token-host", "Azure sign-in is limited to HTTPS App Service SCM hosts.");
    const path = endpoint === "host" ? "/webssh/host" : endpoint === "polling" ? "/webssh/socket.io/" : null;
    if (!path) throw coded("invalid-request", "The terminal request path is invalid.");
    const url = new URL(path, canonical.origin);
    if (endpoint === "polling") {
        const allowed = new Set(["EIO", "transport", "sid"]);
        if (Object.keys(query).some((key) => !allowed.has(key)) || query.EIO !== "4" || query.transport !== "polling"
            || (query.sid !== undefined && (typeof query.sid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(query.sid)))) {
            throw coded("invalid-request", "The terminal request options are invalid.");
        }
        url.search = new URLSearchParams(query).toString();
    }
    return url;
}

async function requestAuthenticated(record, password, url, options, id) {
    const { method = "GET", headers = {}, bodyFactory = null, signal, acceptStatuses = [] } = options;
    let retried = false;
    while (true) {
        if (signal?.aborted) throw coded("aborted", "The terminal request was cancelled.");
        let token = "";
        if (record.authMethod === "azure-cli") token = await getToken(record.tenant || "");
        if (signal?.aborted) throw coded("aborted", "The terminal request was cancelled.");
        const requestHeaders = new Headers(headers);
        requestHeaders.set("Authorization", authHeader(record, password, token));
        const body = bodyFactory ? bodyFactory() : undefined;
        const controller = new AbortController();
        const controllers = options.terminal ? terminalControllers : activeControllers;
        controllers.add(controller);
        let response;
        try {
            const composed = AbortSignal.any([signal || shutdownSignal.signal, shutdownSignal.signal, controller.signal]);
            const init = { method, headers: requestHeaders, body, redirect: "manual", signal: composed };
            if (body && typeof body.pipe === "function") init.duplex = "half";
            response = await fetch(url, init);
        } catch (error) {
            if (shuttingDown) throw coded("service-unavailable", "The Kudu service is shutting down.");
            throw mapError(error, id);
        } finally { controllers.delete(controller); }
        if (response.status >= 300 && response.status < 400) {
            await response.body?.cancel().catch(() => {});
            throw coded("service-error", `Kudu connection ${id}: redirects are not allowed.`);
        }
        if (response.status === 401 && record.authMethod === "azure-cli" && !retried) {
            await response.body?.cancel().catch(() => {});
            invalidateToken(record.tenant || "");
            retried = true;
            await getToken(record.tenant || "", true);
            continue;
        }
        if (response.status === 403 && record.authMethod === "azure-cli") invalidateToken(record.tenant || "");
        if (!response.ok && !acceptStatuses.includes(response.status)) {
            await response.body?.cancel().catch(() => {});
            throw statusError(response.status, id);
        }
        return response;
    }
}

async function boundedText(response, limit, signal) {
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    const abort = () => { void reader.cancel().catch(() => {}); };
    signal?.addEventListener("abort", abort, { once: true });
    try {
        while (true) {
            if (signal?.aborted) throw coded("aborted", "The terminal request was cancelled.");
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > limit) {
                await reader.cancel().catch(() => {});
                throw coded("response-too-large", "The terminal server response exceeded its limit.");
            }
            chunks.push(Buffer.from(value));
        }
        return Buffer.concat(chunks).toString("utf8");
    } finally {
        signal?.removeEventListener("abort", abort);
        try { reader.releaseLock(); } catch { /* response is already closed */ }
    }
}

/** Authenticated, origin-bound requests for the verified WebSSH endpoints only. */
export async function requestWebSsh(connectionId, record, password, endpoint, options = {}) {
    const { method = endpoint === "polling" && options.bodyFactory ? "POST" : "GET", signal, acceptStatuses = [], maxBodyBytes = 1024 * 1024 } = options;
    if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 0 || maxBodyBytes > 1024 * 1024) throw coded("invalid-request", "The terminal response limit is invalid.");
    const id = String(connectionId || record?.id || "unknown");
    const kind = method === "GET" ? "get" : method === "POST" ? "post" : null;
    if (!kind) throw coded("invalid-request", "The terminal HTTP method is invalid.");
    const releaseSlot = await takeTerminalSlot(kind, signal);
    const controller = new AbortController();
    terminalControllers.add(controller);
    const requestSignal = AbortSignal.any([signal || shutdownSignal.signal, shutdownSignal.signal, controller.signal]);
    const timer = options.timeoutMs ? setTimeout(() => controller.abort(), options.timeoutMs) : null;
    timer?.unref?.();
    try {
        const url = webSshUrl(record, endpoint, options.query || {});
        const bodyFactory = options.bodyFactory ? () => {
            const body = options.bodyFactory();
            if (typeof body !== "string") throw coded("invalid-request", "Terminal POST bodies must be strings.");
            return body;
        } : null;
        const response = await requestAuthenticated(record, password, url, { ...options, method, bodyFactory, signal: requestSignal, acceptStatuses, terminal: true }, id);
        const body = await boundedText(response, maxBodyBytes, requestSignal);
        let setCookies = [];
        try { setCookies = response.headers.getSetCookie?.() || []; } catch { /* unsupported runtime */ }
        return { status: response.status, headers: response.headers, setCookies, body };
    } catch (error) {
        const safe = mapError(error, id);
        if (safe.message.startsWith(`Kudu connection ${id}:`)) throw safe;
        throw coded(safe.code || "service-error", `Kudu connection ${id}: ${safe.message}`);
    } finally {
        if (timer) clearTimeout(timer);
        terminalControllers.delete(controller);
        releaseSlot();
    }
}

export async function requestVfs(connectionId, record, password, path, options = {}) {
    const { method = "GET", directory = false, query = null, headers = {}, bodyFactory = null, signal, protectPut = false, acceptStatuses = [] } = options;
    const id = String(connectionId || record?.id || "unknown");
    const release = await takeSlot(id, signal);
    let currentSignal = protectPut && method === "PUT" ? shutdownSignal.signal : combineSignals(signal);
    try {
        const url = requestUrl(record, path, directory, query);
        if (signal?.aborted && !(protectPut && method === "PUT")) throw coded("aborted", "The Kudu request was cancelled.");
        return await requestAuthenticated(record, password, url, { method, headers, bodyFactory, signal: currentSignal, acceptStatuses }, id);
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

import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadConnections, loadSavedConnection } from "./connections.mjs";
import { requestWebSsh } from "./http.mjs";
import {
    DETACHED_CODE, OWNER_RELEASED_CODE, ScreenMirror, SessionRegistry,
    chunkScreen, isDetachReason, parseAttach, registerResume,
} from "./terminal-resume.mjs";

const MAX_DIMENSION = 65535;
const MAX_BUFFER_BYTES = 1024 * 1024;
const OUTPUT_BATCH_BYTES = 4096;
const OUTPUT_BATCH_MS = 8;
const STARTUP_TIMEOUT_MS = 15000;
const PRE_SETUP_IDLE_MS = 300;
const PRE_SETUP_MAX_MS = 4000;
const INTEGRATION_TIMEOUT_MS = 5000;
const MARKER_A = "\u001b]133;A\u0007";
const INTEGRATION_PATH = "./terminal-integration/bash.sh";
const sessions = new Set();
// Sessions opened by a board page (with an owner key); they survive a detach of their channel.
const registry = new SessionRegistry();
const integrationScript = readFileSync(new URL(INTEGRATION_PATH, import.meta.url), "utf8");
const coded = (code, message) => Object.assign(new Error(message), { code });

function localized(key, fallback) {
    const locale = String(process.env.PERSEPHONE_LOCALE || "en");
    if (!/^[a-zd-]+$/i.test(locale)) return fallback;
    try {
        const path = new URL(`../lang/${locale}.json`, import.meta.url);
        return JSON.parse(readFileSync(path, "utf8")).messages?.[key] || fallback;
    } catch { return fallback; }
}

function validateOpen(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw coded("invalid-open", "The terminal options are invalid.");
    const allowed = new Set(["shell", "args", "cwd", "env", "cols", "rows", "shellIntegration", "connection"]);
    if (Object.keys(value).some((key) => !allowed.has(key))) throw coded("invalid-open", "The terminal options contain an unsupported field.");
    if (typeof value.connection !== "string" || !value.connection.trim()) throw coded("invalid-open", "Pass a saved connection ID.");
    if (value.shell !== undefined && value.shell !== "default") throw coded("invalid-open", "Only the default shell is available.");
    if (value.cwd !== undefined && (typeof value.cwd !== "string" || value.cwd.includes("\0"))) throw coded("invalid-open", "cwd must be a NUL-free string.");
    if (value.cwd) throw coded("invalid-open", "A remote working directory is not supported by this terminal.");
    if (value.args !== undefined && (!Array.isArray(value.args) || value.args.some((arg) => typeof arg !== "string" || arg.includes("\0")))) {
        throw coded("invalid-open", "args must be an array of NUL-free strings.");
    }
    if (value.args?.length) throw coded("invalid-open", "Shell arguments are not supported by this terminal.");
    if (value.env !== undefined && (!value.env || typeof value.env !== "object" || Array.isArray(value.env))) throw coded("invalid-open", "env must be an object.");
    if (value.env && Object.values(value.env).some((entry) => typeof entry !== "string" || entry.includes("\0"))) throw coded("invalid-open", "Environment values must be NUL-free strings.");
    if (Object.keys(value.env || {}).length) throw coded("invalid-open", "Environment overrides are not supported by this terminal.");
    for (const field of ["cols", "rows"]) {
        if (!Number.isInteger(value[field]) || value[field] < 1 || value[field] > MAX_DIMENSION) throw coded("invalid-open", `Terminal ${field} must be an integer from 1 to 65535.`);
    }
    if (value.shellIntegration !== undefined && typeof value.shellIntegration !== "boolean") throw coded("invalid-open", "shellIntegration must be a boolean.");
    return value;
}

function identity(record, password) {
    const secret = createHash("sha256").update(password || "").digest("hex");
    return JSON.stringify([record.id.toLowerCase(), record.name, record.scmUrl, record.authMethod, record.tenant, record.user, record.startFolder, record.writable, secret]);
}

function withAbort(promise, signal) {
    if (signal?.aborted) return Promise.reject(coded("cancelled", "The terminal request was cancelled."));
    return new Promise((resolve, reject) => {
        const abort = () => reject(coded("cancelled", "The terminal request was cancelled."));
        signal?.addEventListener("abort", abort, { once: true });
        Promise.resolve(promise).then(resolve, reject).finally(() => signal?.removeEventListener("abort", abort));
    });
}

async function resolveConnection(id) {
    try {
        const saved = await loadSavedConnection(id);
        if (saved.record.authMethod === "publishing" && !saved.password) throw coded("auth-failed", "Saved publishing credentials are missing.");
        return saved;
    }
    catch (error) {
        if (error?.message === "malformed") throw coded("malformed", "Saved connections are malformed.");
        if (error?.code === "invalid-connection") throw coded("deleted", "This connection is no longer saved.");
        if (["board-vars-declined", "board-vars-unavailable", "window-unavailable"].includes(error?.code)) throw coded("storage", "Connection storage is unavailable.");
        throw error;
    }
}

async function connectionList(_args, { signal } = {}) {
    if (signal?.aborted) throw coded("cancelled", "The request was cancelled.");
    try {
        const rows = await loadConnections();
        if (signal?.aborted) throw coded("cancelled", "The request was cancelled.");
        return { connections: rows.map(({ id, name }) => ({ id, label: name })) };
    } catch (error) {
        if (error?.code === "cancelled") throw error;
        const code = error?.message === "malformed" ? "terminalMalformed" : "terminalStorage";
        throw coded("rejected", localized(`errors.${code}`, code === "terminalMalformed"
            ? "Saved connections are malformed. Review them on the Kudu board."
            : "Connection storage is unavailable. Allow access, then retry."));
    }
}

async function shellList(_args, { signal } = {}) {
    if (signal?.aborted) throw coded("cancelled", "The request was cancelled.");
    return { shells: [{ id: "default", label: "shell" }], defaultId: "default" };
}

function terminalError(channel, code, message) {
    try { channel.send({ type: "error", code, message }); } catch { /* channel may already be closed */ }
    try { channel.close({ code: "rejected", message }); } catch { /* idempotent close */ }
}

function openTerminal(channel, openMessage, info) {
    const isAttach = openMessage?.type === "attach";
    if (info?.interface?.id !== "terminal" || info.interface.version !== 1 || (openMessage?.type !== "open" && !isAttach)) {
        terminalError(channel, "invalid-open", "The terminal channel request is not supported.");
        return;
    }
    const ownerKey = typeof info.ownerKey === "string" && info.ownerKey ? info.ownerKey : undefined;
    const { type: _type, ...raw } = openMessage;
    if (isAttach) { void attachTerminal(channel, raw, ownerKey); return; }
    let options;
    try { options = validateOpen(raw); }
    catch (error) { terminalError(channel, error.code || "invalid-open", error.message); return; }
    const session = makeSession(channel, options, ownerKey);
    // The slot is reserved before any async work, so detached sessions never need eviction.
    if (ownerKey && registry.add(session) === "busy") {
        terminalError(channel, "busy", "Too many terminal sessions are open. Close one and retry.");
        return;
    }
    sessions.add(session);
    session.startPromise = session.start();
    void session.startPromise.catch((error) => session.fail(error)).finally(() => {
        session.startSettled = true;
        if (session.closed) { session.clearSecrets(); sessions.delete(session); }
    });
}

async function attachTerminal(channel, raw, ownerKey) {
    const noSession = () => terminalError(channel, "no-session", "This terminal session is no longer available.");
    if (!ownerKey) { noSession(); return; }
    let request;
    try { request = parseAttach(raw); }
    catch (error) { terminalError(channel, error.code || "invalid-open", error.message); return; }
    const session = registry.find(ownerKey, request.sessionId);
    if (!session || session.closed || session.closing || !session.opened) { noSession(); return; }
    // The channel may close while the saved connection is re-read.
    let channelGone = false;
    const stopWatching = channel.onClose(() => { channelGone = true; });
    let unchanged = true;
    try { await session.assertUnchanged(new AbortController().signal); }
    catch { unchanged = false; }
    stopWatching?.();
    if (channelGone) return;
    if (!unchanged) {
        // A deleted or changed saved connection ends the session.
        await session.close(false);
        noSession();
        return;
    }
    if (session.closed || session.closing || registry.find(ownerKey, request.sessionId) !== session) { noSession(); return; }
    await session.attach(channel, request);
}

function makeSession(channel, options, ownerKey) {
    const session = {
        ownerKey, sessionId: randomUUID(), resumable: Boolean(ownerKey), mirror: null,
        cols: options.cols, rows: options.rows, holdOutput: false, exited: null, openedMessage: null,
        channelDisposers: [],
        channel, options, closed: false, opened: false, ended: false, exitSent: false, startSettled: false,
        consumerPaused: false, outputQueue: [], outputBytes: 0, outputTimer: null,
        deferredPosts: [], deferredBytes: 0, postQueue: [], postBytes: 0, postRunning: false,
        flushDeferredRunning: false,
        cookies: new Map(), sid: "", maxPayload: 0, pingInterval: 25000, pingTimeout: 20000,
        abortController: new AbortController(), disposers: [], waitingWritable: false,
        integration: Boolean(options.shellIntegration), namespaceReady: false,
        preSetup: "", suppressOutput: false, suppressed: "",
        setupTimer: null, setupIdleTimer: null, setupHardTimer: null,
        closePacketQueued: false, sendChain: Promise.resolve(),
        // Listeners belong to one channel; a re-attached page gets a new channel and new listeners.
        bind(newChannel) {
            this.channel = newChannel;
            this.sendChain = Promise.resolve();
            this.channelDisposers.push(newChannel.onMessage((message) => this.onMessage(message)));
            this.channelDisposers.push(newChannel.onClose((reason) => this.onChannelClose(reason)));
        },
        unbind() {
            for (const dispose of this.channelDisposers) { try { dispose?.(); } catch { /* best effort */ } }
            this.channelDisposers.length = 0;
            clearTimeout(this.outputTimer);
            this.outputTimer = null;
            this.outputQueue.length = 0;
            this.outputBytes = 0;
            this.consumerPaused = false;
            this.waitingWritable = false;
            this.holdOutput = false;
            this.channel = null;
            // A detached session keeps polling: wake a loop that was waiting for the consumer.
            if (this.wakeFlow) { const wake = this.wakeFlow; this.wakeFlow = null; wake(); }
        },
        onChannelClose(reason) {
            if (this.closed || this.closing) return;
            if (this.resumable && this.opened && isDetachReason(reason)) this.unbind();
            else void this.close(false);
        },
        async start() {
            this.bind(channel);
            this.startupTimer = setTimeout(() => this.fail(coded("spawn-failed", "The terminal startup timed out.")), STARTUP_TIMEOUT_MS);
            this.startupTimer.unref?.();
            const saved = await withAbort(resolveConnection(options.connection), this.abortController.signal);
            if (this.closed) return;
            this.record = saved.record;
            this.password = saved.password;
            this.connectionIdentity = identity(saved.record, saved.password);
            const host = await this.request("host", { acceptStatuses: [404], maxBodyBytes: 128 * 1024 });
            this.updateCookies(host.setCookies);
            if (host.status === 404) throw coded("linux-only", "This connection does not provide a Linux terminal.");
            if (this.closed) return;
            const handshake = await this.request("polling", { query: { EIO: "4", transport: "polling" }, timeoutMs: 10000, maxBodyBytes: 4096 });
            this.updateCookies(handshake.setCookies);
            const packet = handshake.body.split("\x1e")[0];
            if (!packet?.startsWith("0")) throw coded("spawn-failed", "The terminal server returned an invalid handshake.");
            let details;
            try { details = JSON.parse(packet.slice(1)); } catch { throw coded("spawn-failed", "The terminal server returned an invalid handshake."); }
            if (typeof details.sid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(details.sid)
                || !Number.isInteger(details.pingInterval) || details.pingInterval < 1000 || details.pingInterval > 120000
                || !Number.isInteger(details.pingTimeout) || details.pingTimeout < 1000 || details.pingTimeout > 120000
                || !Number.isInteger(details.maxPayload) || details.maxPayload < 64 || details.maxPayload > MAX_BUFFER_BYTES) {
                throw coded("spawn-failed", "The terminal server returned an invalid handshake.");
            }
            this.sid = details.sid;
            this.pingInterval = details.pingInterval;
            this.pingTimeout = details.pingTimeout;
            this.maxPayload = details.maxPayload;
            if (this.closed || this.closing) { await this.sendClosePacket(); return; }
            // Created before the first output can arrive; fed from queueOutput like the consumer's stream.
            if (this.resumable) this.mirror = new ScreenMirror(options.cols, options.rows);
            await this.enqueuePost("40");
            const openedAt = Date.now();
            while (!this.closed && !this.namespaceReady) {
                const response = await this.poll();
                this.updateCookies(response.setCookies);
                this.processPackets(response.body);
                if (this.ended) throw coded("spawn-failed", "The remote shell ended during startup.");
                if (Date.now() - openedAt > STARTUP_TIMEOUT_MS) throw coded("spawn-failed", "The terminal startup timed out.");
            }
            if (this.closed) return;
            clearTimeout(this.startupTimer);
            this.startupTimer = null;
            await this.enqueuePost(`42["geometry",${options.cols},${options.rows}]`);
            if (!this.integration) { await this.assertUnchanged(); await this.publishOpened(false); }
            else {
                this.setupHardTimer = setTimeout(() => this.beginSetup(), PRE_SETUP_MAX_MS);
                this.setupHardTimer.unref?.();
            }
            void this.pollLoop();
        },
        async request(endpoint, extra = {}) {
            if (!this.record || this.closed) throw coded("cancelled", "The terminal was closed.");
            const query = endpoint === "polling" ? { EIO: "4", transport: "polling", ...(this.sid ? { sid: this.sid } : {}) } : undefined;
            const headers = { ...(extra.headers || {}) };
            const cookie = this.cookieHeader();
            if (cookie) headers.Cookie = cookie;
            return await requestWebSsh(this.record.id, this.record, this.password, endpoint, {
                ...extra, query, headers, signal: extra.signal || this.abortController.signal,
            });
        },
        updateCookies(values) {
            for (const line of values || []) {
                const pair = String(line).split(";", 1)[0];
                const index = pair.indexOf("=");
                if (index <= 0) continue;
                const name = pair.slice(0, index).trim();
                const value = pair.slice(index + 1).trim();
                if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/u.test(name) || /[\r\n;]/u.test(value)) continue;
                if (value) this.cookies.set(name, value);
                else this.cookies.delete(name);
            }
        },
        cookieHeader() { return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "); },
        async assertUnchanged(signal = this.abortController.signal) {
            let current;
            try { current = await withAbort(resolveConnection(this.options.connection), signal); }
            catch (error) {
                if (error?.code === "deleted" || error?.code === "malformed") throw error;
                throw coded("changed", "The saved connection changed during terminal startup. Retry the connection.");
            }
            if (identity(current.record, current.password) !== this.connectionIdentity) throw coded("changed", "The saved connection changed during terminal startup. Retry the connection.");
        },
        async poll() {
            const timeoutMs = this.pingInterval + this.pingTimeout + 5000;
            return await this.request("polling", { timeoutMs, maxBodyBytes: Math.min(MAX_BUFFER_BYTES, this.maxPayload || MAX_BUFFER_BYTES) });
        },
        async pollLoop() {
            while (!this.closed && !this.ended) {
                if (this.channel && !this.holdOutput && !this.consumerPaused && this.channel.writable && this.outputQueue.length) await this.flushOutput();
                // With no channel (detached) the session keeps polling and nothing waits for a consumer.
                if (this.flowBlocked()) {
                    await this.waitForFlow();
                    if (this.closed || this.ended) break;
                }
                try {
                    const response = await this.poll();
                    this.updateCookies(response.setCookies);
                    this.processPackets(response.body);
                } catch (error) {
                    if (this.closed) return;
                    if (!this.opened) { await this.fail(error); return; }
                    this.ended = true;
                    break;
                }
                if (this.ended) break;
            }
            if (this.ended) {
                if (!this.opened) { await this.fail(coded("spawn-failed", "The remote shell ended during startup.")); return; }
                this.scheduleOutput(); await this.drainAndExit();
            }
        },
        processPackets(body) {
            if (Buffer.byteLength(body, "utf8") > MAX_BUFFER_BYTES) { void this.fail(coded("channel-backpressure", "The terminal response exceeded its limit.")); return; }
            for (const packet of body.split("\x1e")) {
                if (!packet || this.closed) continue;
                if (packet === "2") { void this.enqueuePost("3"); continue; }
                if (packet.startsWith("40")) { this.namespaceReady = true; continue; }
                if (packet === "41" || packet === "1") { this.ended = true; continue; }
                if (!packet.startsWith("42")) continue;
                let event;
                try { event = JSON.parse(packet.slice(2)); } catch { void this.fail(coded("spawn-failed", "The terminal server sent an invalid event.")); return; }
                if (!Array.isArray(event) || typeof event[0] !== "string") { void this.fail(coded("spawn-failed", "The terminal server sent an invalid event.")); return; }
                if (event[0] === "data") {
                    if (typeof event[1] !== "string") { void this.fail(coded("spawn-failed", "The terminal server sent invalid output.")); return; }
                    this.onOutput(event[1]);
                } else if (event[0] === "ssherror") {
                    if (typeof event[1] !== "string") { void this.fail(coded("spawn-failed", "The terminal server sent an invalid end event.")); return; }
                    this.ended = true;
                }
                else if (["menu", "allowreauth", "setTerminalOpts", "title", "headerBackground", "footer", "status", "statusBackground", "allowreplay"].includes(event[0])) continue;
            }
        },
        onOutput(text) {
            if (this.closed || !text) return;
            if (this.integration && !this.setupStarted) {
                this.preSetup += text;
                if (Buffer.byteLength(this.preSetup, "utf8") > MAX_BUFFER_BYTES) { void this.fail(coded("channel-backpressure", "Terminal startup output exceeded its limit.")); return; }
                clearTimeout(this.setupIdleTimer);
                this.setupIdleTimer = setTimeout(() => this.beginSetup(), PRE_SETUP_IDLE_MS);
                this.setupIdleTimer.unref?.();
                return;
            }
            if (this.integrationResolving) {
                this.integrationTrailing = (this.integrationTrailing || "") + text;
                if (Buffer.byteLength(this.integrationTrailing, "utf8") > MAX_BUFFER_BYTES) { void this.fail(coded("channel-backpressure", "Terminal integration output exceeded its limit.")); }
                return;
            }
            if (this.suppressOutput) {
                this.suppressed += text;
                if (Buffer.byteLength(this.suppressed, "utf8") > MAX_BUFFER_BYTES) { void this.fail(coded("channel-backpressure", "Terminal integration output exceeded its limit.")); return; }
                const markerAt = this.suppressed.indexOf(MARKER_A);
                if (markerAt >= 0) {
                    const before = this.suppressed.slice(0, markerAt);
                    const after = this.suppressed.slice(markerAt);
                    this.suppressed = before;
                    void this.finishIntegration(true, after);
                }
                return;
            }
            this.queueOutput(text);
        },
        async beginSetup() {
            if (this.closed || this.setupStarted || !this.namespaceReady) return;
            this.setupStarted = true;
            clearTimeout(this.setupIdleTimer); clearTimeout(this.setupHardTimer);
            this.suppressOutput = true;
            const script = integrationScript.replaceAll("'", "'\\''");
            const line = `TERM=xterm-256color COLORTERM=truecolor exec bash --rcfile <(printf '%s' '${script}') -i\r`;
            this.setupTimer = setTimeout(() => { void this.finishIntegration(false, ""); }, INTEGRATION_TIMEOUT_MS);
            this.setupTimer.unref?.();
            try { await this.enqueuePost(`42["data",${JSON.stringify(line)}]`); }
            catch (error) { await this.fail(error); }
        },
        async finishIntegration(found, afterMarker) {
            if (this.integrationFinished || this.closed) return;
            this.integrationFinished = true;
            this.integrationResolving = true;
            clearTimeout(this.setupTimer); this.setupTimer = null;
            try { await this.assertUnchanged(); }
            catch (error) { await this.fail(error); return; }
            this.integrationResolving = false;
            this.suppressOutput = false;
            await this.publishOpened(found);
            const before = this.preSetup;
            this.preSetup = "";
            if (before) this.queueOutput(before);
            if (found) {
                this.queueOutput("\r\x1b[2K");
                this.queueOutput(afterMarker);
                if (this.integrationTrailing) this.queueOutput(this.integrationTrailing);
            } else {
                const unchanged = this.suppressed + (this.integrationTrailing || "");
                this.suppressed = "";
                if (unchanged) this.queueOutput(unchanged);
            }
            this.suppressed = ""; this.integrationTrailing = "";
        },
        async publishOpened(shellIntegration) {
            if (this.opened || this.closed) return;
            this.opened = true;
            this.openedMessage = { type: "opened", shellId: "default", label: "bash", dialect: "posix", shellIntegration };
            await this.send(this.resumable ? { ...this.openedMessage, sessionId: this.sessionId } : this.openedMessage);
            void this.flushOutput();
            void this.flushDeferred();
        },
        queueOutput(text) {
            if (!text || this.closed) return;
            // The mirror sees exactly what the consumer would see (after the shell-integration handling).
            this.mirror?.write(text);
            if (!this.channel) return;
            this.outputBytes += Buffer.byteLength(text, "utf8");
            if (this.outputBytes > MAX_BUFFER_BYTES) { void this.fail(coded("channel-backpressure", "The terminal output buffer exceeded its limit.")); return; }
            let batch = "", bytes = 0;
            for (const character of text) {
                const length = Buffer.byteLength(character, "utf8");
                if (bytes && bytes + length > OUTPUT_BATCH_BYTES) { this.outputQueue.push(batch); batch = ""; bytes = 0; }
                batch += character; bytes += length;
            }
            if (batch) this.outputQueue.push(batch);
            this.scheduleOutput();
        },
        scheduleOutput() {
            if (this.outputTimer || this.closed || !this.channel) return;
            this.outputTimer = setTimeout(() => { this.outputTimer = null; void this.flushOutput(); }, this.outputBytes >= OUTPUT_BATCH_BYTES ? 0 : OUTPUT_BATCH_MS);
            this.outputTimer.unref?.();
        },
        async flushOutput() {
            const channel = this.channel;
            if (!channel || this.holdOutput) return;
            if (this.consumerPaused && !this.draining) return;
            while (!this.closed && this.opened && this.outputQueue.length && this.channel === channel && !this.holdOutput) {
                if (!channel.writable) { this.watchWritable(); return; }
                const data = this.outputQueue.shift();
                this.outputBytes -= Buffer.byteLength(data, "utf8");
                try { await this.send({ type: "output", data }); }
                catch { if (this.channel === channel) await this.close(false); return; }
            }
            this.signalFlowIfReady();
        },
        // Resolves quietly when the channel was replaced or dropped meanwhile (a detach is not an error).
        send(message) {
            const channel = this.channel;
            const sending = this.sendChain.then(async () => {
                try {
                    while (!this.closed && channel && this.channel === channel) {
                        if (!channel.writable) await channel.whenWritable();
                        if (this.closed || this.channel !== channel) return;
                        try { channel.send(message); return; }
                        catch (error) {
                            if (error?.code !== "channel-backpressure") throw error;
                            this.watchWritable();
                            await channel.whenWritable();
                        }
                    }
                } catch (error) {
                    if (this.channel !== channel) return;
                    throw error;
                }
            });
            this.sendChain = sending.catch(() => {});
            return sending;
        },
        clearSecrets() { this.password = ""; this.cookies.clear(); },
        watchWritable() {
            const channel = this.channel;
            if (!channel || this.waitingWritable || this.closed) return;
            this.waitingWritable = true;
            void channel.whenWritable().then(() => {
                if (this.channel !== channel) return;
                this.waitingWritable = false;
                if (!this.closed) { void this.flushOutput(); this.signalFlowIfReady(); }
            }).catch(() => { if (this.channel !== channel) return; this.waitingWritable = false; void this.close(false); });
        },
        // True while a bound consumer cannot take more output; never true without a channel.
        flowBlocked() {
            const channel = this.channel;
            return Boolean(channel) && (this.consumerPaused || !channel.writable || this.outputQueue.length > 0 || this.outputBytes >= MAX_BUFFER_BYTES);
        },
        waitForFlow() {
            if (this.closed) return Promise.resolve();
            return new Promise((resolve) => {
                this.wakeFlow = resolve;
                if (!this.flowBlocked()) { this.wakeFlow = null; resolve(); }
                else this.watchWritable();
            });
        },
        signalFlowIfReady() {
            if (!this.wakeFlow || this.flowBlocked() || this.holdOutput) return;
            const wake = this.wakeFlow;
            this.wakeFlow = null;
            wake();
        },
        onMessage(message) {
            if (!message || typeof message !== "object" || Array.isArray(message)) { void this.fail(coded("invalid-message", "The terminal received an invalid message.")); return; }
            if (message.type === "pause" && Object.keys(message).length === 1) { this.consumerPaused = true; return; }
            if (message.type === "resume" && Object.keys(message).length === 1) {
                this.consumerPaused = false;
                this.signalFlowIfReady();
                void this.flushOutput();
                return;
            }
            if (message.type === "resize" && Object.keys(message).length === 3 && Number.isInteger(message.cols) && message.cols >= 1 && message.cols <= MAX_DIMENSION && Number.isInteger(message.rows) && message.rows >= 1 && message.rows <= MAX_DIMENSION) {
                this.cols = message.cols; this.rows = message.rows;
                this.mirror?.resize(message.cols, message.rows);
                this.queueConsumerPacket(`42["resize",${JSON.stringify({ cols: message.cols, rows: message.rows })}]`);
                return;
            }
            if (message.type === "input" && Object.keys(message).length === 2 && typeof message.data === "string") {
                const text = `42["data",${JSON.stringify(message.data)}]`;
                this.queueConsumerPacket(text); return;
            }
            void this.fail(coded("invalid-message", "The terminal received an unsupported message."));
        },
        queueConsumerPacket(packet) {
            const bytes = Buffer.byteLength(packet, "utf8");
            if (this.deferredBytes + bytes > MAX_BUFFER_BYTES) { void this.fail(coded("channel-backpressure", "The terminal input queue exceeded its limit.")); return; }
            this.deferredPosts.push({ packet, bytes }); this.deferredBytes += bytes;
            if (this.opened) void this.flushDeferred();
        },
        async flushDeferred() {
            if (this.flushDeferredRunning) return;
            this.flushDeferredRunning = true;
            try {
                while (!this.closed && this.deferredPosts.length) {
                    const item = this.deferredPosts.shift();
                    this.deferredBytes -= item.bytes;
                    try { await this.enqueuePost(item.packet); }
                    catch (error) { await this.fail(error); return; }
                }
            } finally {
                this.flushDeferredRunning = false;
                if (!this.closed && this.opened && this.deferredPosts.length) void this.flushDeferred();
            }
        },
        enqueuePost(packet) {
            if ((this.closed || this.closing) && packet !== "41\x1e1") return Promise.reject(coded("cancelled", "The terminal is closed."));
            const bytes = Buffer.byteLength(packet, "utf8");
            if (bytes > this.maxPayload && this.maxPayload) return Promise.reject(coded("channel-backpressure", "A terminal message exceeds the server payload limit."));
            if (this.postBytes + bytes > MAX_BUFFER_BYTES) return Promise.reject(coded("channel-backpressure", "The terminal request queue exceeded its limit."));
            return new Promise((resolve, reject) => {
                this.postQueue.push({ packet, bytes, resolve, reject });
                this.postBytes += bytes;
                void this.runPosts();
            });
        },
        async runPosts() {
            if (this.postRunning) return;
            this.postRunning = true;
            this.postIdle = new Promise((resolve) => { this.postIdleResolve = resolve; });
            try {
                while (this.postQueue.length && !this.closed) {
                    const batch = [this.postQueue.shift()];
                    let bytes = batch[0].bytes;
                    while (this.postQueue.length && batch[batch.length - 1].packet.startsWith("42[\"data\"") && this.postQueue[0].packet.startsWith("42[\"data\"")
                        && bytes + 1 + this.postQueue[0].bytes <= this.maxPayload) {
                        const next = this.postQueue.shift(); batch.push(next); bytes += 1 + next.bytes;
                    }
                    const body = batch.map((item) => item.packet).join("\x1e");
                    this.postBytes -= batch.reduce((sum, item) => sum + item.bytes, 0);
                    try {
                        const response = await this.request("polling", {
                            method: "POST", query: { EIO: "4", transport: "polling" },
                            headers: { "Content-Type": "text/plain;charset=UTF-8" }, bodyFactory: () => body,
                            maxBodyBytes: 64 * 1024, timeoutMs: 15000,
                        });
                        this.updateCookies(response.setCookies);
                        for (const item of batch) item.resolve();
                    } catch (error) {
                        for (const item of batch) item.reject(error);
                        if (!this.closed) {
                            if (this.opened) { this.ended = true; this.abortController.abort(); this.scheduleOutput(); void this.drainAndExit(); }
                            else void this.fail(error);
                            return;
                        }
                    }
                }
            } finally {
                this.postRunning = false;
                this.postIdleResolve?.(); this.postIdleResolve = null;
            }
        },
        async drainAndExit() {
            if (this.closed || this.exitSent) return;
            // Attach resumes the drain once the screen is delivered.
            if (this.holdOutput) return;
            this.draining = true;
            while (this.outputQueue.length && !this.closed && this.channel && !this.holdOutput) {
                const channel = this.channel;
                if (!channel.writable) { this.watchWritable(); await channel.whenWritable().catch(() => {}); }
                await this.flushOutput();
            }
            if (!this.opened || this.closed || this.exitSent || this.holdOutput) return;
            if (!this.channel) {
                // Ended while the page was away: keep the session (and its final screen) listed until the next
                // attach delivers it. The remote session is gone, so release what it held.
                if (this.resumable) this.markExited();
                return;
            }
            this.exitSent = true;
            await this.send({ type: "exit", exitCode: null, signal: null }).catch(() => {});
            await this.close(true);
        },
        markExited() {
            if (this.exited) return;
            this.exited = { exitCode: null, signal: null };
            this.sid = ""; // nothing left to close on the server; a later close sends no request
            this.clearSecrets();
        },
        async attach(newChannel, request) {
            if (this.closed || this.closing) {
                terminalError(newChannel, "no-session", "This terminal session is no longer available.");
                return;
            }
            // Take-over: a still-bound old channel is told it was superseded; its late disposal must not end us.
            if (this.channel) {
                const old = this.channel;
                this.unbind();
                try { old.close({ code: DETACHED_CODE, message: "Another page took over this terminal." }); }
                catch { /* already closed */ }
            }
            // No await between binding, the hold and the snapshot: nothing is lost or duplicated.
            this.bind(newChannel);
            this.holdOutput = true;
            if (!this.exited && (request.cols !== this.cols || request.rows !== this.rows)) {
                this.cols = request.cols;
                this.rows = request.rows;
                this.mirror?.resize(request.cols, request.rows);
                this.queueConsumerPacket(`42["resize",${JSON.stringify({ cols: request.cols, rows: request.rows })}]`);
            }
            const snapshot = this.mirror ? this.mirror.snapshot() : Promise.resolve("");
            try {
                const screen = await snapshot;
                if (this.channel !== newChannel || this.closed || this.closing) return;
                await this.send({ ...this.openedMessage, sessionId: this.sessionId, resumed: true });
                for (const data of chunkScreen(screen)) {
                    if (this.channel !== newChannel || this.closed || this.closing) return;
                    await this.send({ type: "output", data });
                }
                if (this.channel !== newChannel || this.closed || this.closing) return;
                if (this.exited) {
                    await this.send({ type: "exit", exitCode: this.exited.exitCode, signal: this.exited.signal });
                    try { newChannel.close(); } catch { /* already closed */ }
                    await this.close(true);
                    return;
                }
                this.holdOutput = false;
                void this.flushOutput();
                this.signalFlowIfReady();
                if (this.ended) void this.drainAndExit();
            } catch {
                if (this.channel === newChannel) await this.close(false);
            }
        },
        summary() {
            return {
                id: this.sessionId, label: "bash", shellId: "default", cols: this.cols, rows: this.rows,
                attached: Boolean(this.channel), exited: this.exited,
            };
        },
        endForOwnerRelease() {
            const old = this.channel;
            void this.close(false).catch(() => {});
            if (old) { try { old.close({ code: OWNER_RELEASED_CODE }); } catch { /* already closed */ } }
        },
        async sendClosePacket() {
            if (!this.sid || this.closePacketQueued) return this.closePacketPromise;
            this.closePacketQueued = true;
            this.abortController.abort();
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 1500);
            this.closePacketPromise = (async () => {
                try {
                    const body = "41\x1e1";
                    await requestWebSsh(this.record.id, this.record, this.password, "polling", {
                        method: "POST", query: { EIO: "4", transport: "polling", sid: this.sid },
                        headers: { "Content-Type": "text/plain;charset=UTF-8", ...(this.cookieHeader() ? { Cookie: this.cookieHeader() } : {}) },
                        bodyFactory: () => body, signal: controller.signal, maxBodyBytes: 16 * 1024,
                    });
                } catch { /* server ping timeout cleans up if best-effort close cannot be sent */ }
                finally { clearTimeout(timer); }
            })();
            return this.closePacketPromise;
        },
        async fail(error) {
            if (this.closed || this.closing) return;
            const code = ["invalid-message", "invalid-open", "spawn-failed", "channel-backpressure"].includes(error?.code) ? error.code : "spawn-failed";
            let message = localized("errors.terminalOpen", "Could not establish the terminal connection. Retry from the Kudu board.");
            if (error?.code === "linux-only") message = localized("errors.terminalLinuxOnly", "Terminal needs a Linux App Service.");
            else if (error?.code === "deleted") message = localized("errors.terminalDeleted", "This connection is no longer saved.");
            else if (error?.code === "changed") message = localized("errors.terminalChanged", "The saved connection changed during startup. Retry.");
            else if (error?.code === "malformed") message = localized("errors.terminalMalformed", "Saved connections are malformed. Review them on the Kudu board.");
            else if (error?.code === "storage") message = localized("errors.terminalStorage", "Connection storage is unavailable. Allow access, then retry.");
            else if (error?.code === "invalid-open" || error?.code === "invalid-message") message = error.message;
            else if (error?.code === "auth-failed" || error?.code === "permission-denied") message = "Authentication or server permission was denied. Check the saved connection credentials and access.";
            else if (error?.code === "timeout") message = "The terminal server timed out. Retry the connection.";
            else if (error?.code === "host-unreachable") message = "The terminal server could not be reached. Check the saved address and network, then retry.";
            else if (error?.code === "server-error") message = "The terminal server failed the request. Retry later or check server availability.";
            else if (error?.code === "service-error") message = "The terminal server rejected the request. Check its service settings and retry.";
            else if (error?.code === "file-not-found") message = "The terminal polling endpoint is no longer available. Check the Linux WebSSH service and retry.";
            else if (error?.code === "token-host") message = "CLI authentication is not allowed for this connection address.";
            const target = this.channel;
            if (!target) { /* detached: nobody to tell */ }
            else if (code === "channel-backpressure") { try { target.close({ code, message }); } catch { /* closed */ } }
            else terminalError(target, code, message);
            await this.close(false);
        },
        async close(fromExit) {
            if (this.closing || this.closed) return this.closePromise;
            this.closing = true;
            registry.remove(this);
            this.closePromise = (async () => {
                clearTimeout(this.startupTimer); clearTimeout(this.outputTimer); clearTimeout(this.setupTimer);
                clearTimeout(this.setupIdleTimer); clearTimeout(this.setupHardTimer);
                if (this.sid && !fromExit) {
                    this.abortController.abort();
                    if (this.postRunning) await this.postIdle;
                    await this.sendClosePacket();
                }
                this.closed = true;
                this.abortController.abort();
                for (const dispose of this.disposers) { try { dispose?.(); } catch { /* best effort */ } }
                this.disposers.length = 0;
                for (const dispose of this.channelDisposers) { try { dispose?.(); } catch { /* best effort */ } }
                this.channelDisposers.length = 0;
                this.mirror?.dispose();
                this.mirror = null;
                for (const item of this.postQueue.splice(0)) item.reject(coded("cancelled", "The terminal is closed."));
                this.outputQueue.length = 0; this.outputBytes = 0; this.deferredPosts.length = 0; this.deferredBytes = 0;
                if (this.startSettled) { this.clearSecrets(); sessions.delete(this); }
                if (this.wakeFlow) { const wake = this.wakeFlow; this.wakeFlow = null; wake(); }
            })();
            return this.closePromise;
        },
    };
    return session;
}

export function registerTerminalProvider() {
    persephone.capabilities.handle("terminal", "shells", shellList);
    persephone.capabilities.handle("terminal", "connections", connectionList);
    persephone.service.onChannel(openTerminal);
    registerResume(registry);
}

export async function closeTerminals() {
    await Promise.allSettled([...sessions].map(async (session) => {
        await session.close(false);
        await session.startPromise?.catch(() => {});
    }));
    registry.closeAll();
}

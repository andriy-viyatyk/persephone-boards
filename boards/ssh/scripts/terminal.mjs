import { StringDecoder } from "node:string_decoder";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { coded, getConnection, identityOf, loadAuth, readConnections } from "./connections.mjs";
import { acquireSession } from "./sessions.mjs";
import {
    DETACHED_CODE, OWNER_RELEASED_CODE, ScreenMirror, SessionRegistry,
    chunkScreen, isDetachReason, parseAttach, registerResume,
} from "./terminal-resume.mjs";

const MAX_DIMENSION = 65535;
// While a screen is being handed to a re-attached page, live output is held; pause the stream before the held
// bytes get near MAX_OUTPUT_BUFFER.
const HOLD_PAUSE_BYTES = 256 * 1024;
const MAX_OUTPUT_BUFFER = 1024 * 1024;
const MAX_INPUT_BUFFER = 1024 * 1024;
const OUTPUT_BATCH_BYTES = 4096;
const OUTPUT_BATCH_MS = 8;
const INTEGRATION_TIMEOUT_MS = 5000;
const MARKER_A = "\u001b]133;A\u0007";
const INTEGRATION_PATH = "./terminal-integration/bash.sh";
const sessions = new Set();
// Sessions opened by a board page (with an owner key); they survive a detach of their channel.
const registry = new SessionRegistry();
const integrationScript = readFileSync(new URL(INTEGRATION_PATH, import.meta.url), "utf8");

function localized(key, fallback) {
    const locale = String(process.env.PERSEPHONE_LOCALE || "en");
    if (!/^[a-zd-]+$/i.test(locale)) return fallback;
    try {
        const path = new URL(`../lang/${locale}.json`, import.meta.url);
        const pack = JSON.parse(readFileSync(path, "utf8"));
        return pack.messages?.[key] || fallback;
    } catch { return fallback; }
}

function safeError(error, fallback) {
    if (error?.code === "cancelled") {
        return coded("cancelled", "The SSH terminal request was cancelled.");
    }
    if (error?.code === "board-vars-declined") {
        return coded("rejected", localized(
            "errors.terminalStorage",
            "Allow the SSH board to read saved connections, then retry.",
        ));
    }
    if (error?.code === "window-unavailable" || error?.code === "board-vars-unavailable") {
        return coded("rejected", localized(
            "errors.terminalStorage",
            "SSH connection storage is unavailable. Retry when Persephone is ready.",
        ));
    }
    if (error?.code === "invalid-connection") {
        return coded("rejected", localized(
            "errors.terminalMalformed",
            "Saved SSH connections are malformed. Review them on the SSH board.",
        ));
    }
    if (error?.code === "unknown-connection") {
        return coded("rejected", localized(
            "errors.terminalDeleted",
            "This SSH connection is no longer saved.",
        ));
    }
    if (error?.code === "host-key-untrusted" || error?.code === "host-key-changed") {
        return coded("rejected", localized(
            "errors.terminalTrust",
            "Open SSH, test the connection, verify and trust its fingerprint, then retry.",
        ));
    }
    return coded("rejected", fallback);
}

function checkAbort(signal) {
    if (signal?.aborted) throw coded("cancelled", "The SSH terminal request was cancelled.");
}

function validText(value, name) {
    if (typeof value !== "string" || value.includes("\0")) {
        throw coded("invalid-open", `${name} must be a NUL-free string.`);
    }
    return value;
}

function validateOpen(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw coded("invalid-open", "The SSH terminal options are invalid.");
    }
    const allowed = new Set(["shell", "args", "cwd", "env", "cols", "rows", "shellIntegration", "connection"]);
    if (Object.keys(value).some((key) => !allowed.has(key))) {
        throw coded("invalid-open", "The SSH terminal options contain an unsupported field.");
    }
    if (value.shell !== undefined && value.shell !== "default") {
        throw coded("invalid-open", "Shell selection is not supported by the SSH provider.");
    }
    if (value.args !== undefined) {
        throw coded("invalid-open", "Shell arguments are not supported by the SSH provider.");
    }
    if (typeof value.connection !== "string" || !value.connection) {
        throw coded("invalid-open", "Pass a saved SSH connection ID.");
    }
    for (const field of ["cols", "rows"]) {
        if (!Number.isInteger(value[field]) || value[field] < 1 || value[field] > MAX_DIMENSION) {
            throw coded("invalid-open", `Terminal ${field} must be an integer from 1 to 65535.`);
        }
    }
    if (value.shellIntegration !== undefined && typeof value.shellIntegration !== "boolean") {
        throw coded("invalid-open", "shellIntegration must be a boolean.");
    }
    if (value.cwd !== undefined) validText(value.cwd, "cwd");
    if (value.env !== undefined) {
        if (!value.env || typeof value.env !== "object" || Array.isArray(value.env)) {
            throw coded("invalid-open", "env must contain TERM and COLORTERM strings only.");
        }
        for (const [key, item] of Object.entries(value.env)) {
            if (key !== "TERM" && key !== "COLORTERM") {
                throw coded("invalid-open", "Only TERM and COLORTERM environment overrides are supported.");
            }
            validText(item, `env.${key}`);
        }
    }
    return value;
}

function quote(value) {
    return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function envAssignments(env) {
    return Object.entries(env).map(([key, value]) => `${key}=${quote(value)} `).join("");
}

function integrationCommand(options) {
    const script = integrationScript.replaceAll("'", "'\\''");
    const prefix = options.cwd === undefined ? "" : `cd -- ${quote(options.cwd)} && `;
    const env = { TERM: "xterm-256color", COLORTERM: "truecolor", ...options.env };
    return `${prefix}${envAssignments(env)}PERSEPHONE_SHELL_LOGIN=1 exec bash --rcfile <(printf '%s' '${script}') -i`;
}

function commandFor(options, shell, integration) {
    if (integration) return integrationCommand(options);
    const prefix = [];
    if (options.cwd !== undefined) prefix.push(`cd -- ${quote(options.cwd)} &&`);
    const env = { TERM: "xterm-256color", COLORTERM: "truecolor", ...options.env };
    prefix.push(envAssignments(env).trimEnd());
    prefix.push(`exec ${quote(shell)} -i`);
    return prefix.join(" ");
}

function shellProbe(client, signal) {
    checkAbort(signal);
    return new Promise((resolve, reject) => {
        let settled = false;
        let output = "";
        let stream;
        const timer = setTimeout(() => finish(new Error("probe-timeout")), 5000);
        timer.unref?.();
        const abort = () => finish(coded("cancelled", "The SSH terminal request was cancelled."));
        const finish = (error, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
            try { stream?.close(); } catch { /* best effort */ }
            if (error) reject(error);
            else resolve(value);
        };
        signal?.addEventListener("abort", abort, { once: true });
        try {
            client.exec("printf '%s' \"$SHELL\"", (error, result) => {
                if (settled) {
                    try { result?.close(); } catch { /* best effort */ }
                    return;
                }
                if (error) return finish(error);
                stream = result;
                result.on("data", (chunk) => { output += chunk.toString("utf8").slice(0, 512); });
                result.on("close", () => finish(null, output.trim()));
                result.on("error", finish);
            });
        } catch (error) { finish(error); }
    });
}

function checkRemoteCwd(client, cwd, signal) {
    if (cwd === undefined) return Promise.resolve();
    checkAbort(signal);
    return new Promise((resolve, reject) => {
        let settled = false;
        let stream;
        let exitCode = null;
        const timer = setTimeout(() => finish(coded(
            "spawn-failed",
            "The requested remote folder could not be opened.",
        )), 5000);
        timer.unref?.();
        const abort = () => finish(coded("cancelled", "The SSH terminal request was cancelled."));
        const finish = (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
            try { stream?.close(); } catch { /* best effort */ }
            if (error) reject(error);
            else if (exitCode === 0) resolve();
            else reject(coded("spawn-failed", "The requested remote folder could not be opened."));
        };
        signal?.addEventListener("abort", abort, { once: true });
        try {
            client.exec(`cd -- ${quote(cwd)} >/dev/null 2>&1`, (error, result) => {
                if (settled) {
                    try { result?.close(); } catch { /* best effort */ }
                    return;
                }
                if (error) return finish(coded("spawn-failed", "The requested remote folder could not be opened."));
                stream = result;
                result.on("exit", (code) => { exitCode = code; });
                result.on("close", () => finish());
                result.on("error", () => finish(coded(
                    "spawn-failed",
                    "The requested remote folder could not be opened.",
                )));
            });
        } catch { finish(coded("spawn-failed", "The requested remote folder could not be opened.")); }
    });
}

function dialectOf(shell) {
    const name = shell.split("/").pop().toLowerCase();
    return ["bash", "sh", "dash", "zsh", "ksh", "ash"].includes(name) ? "posix" : undefined;
}

function actionableConnectionError(error) {
    if (["host-key-untrusted", "host-key-changed"].includes(error?.code)) {
        return localized(
            "errors.terminalTrust",
            "Open the SSH board, test the connection, verify and trust its fingerprint, then retry.",
        );
    }
    if (error?.code === "unknown-connection") {
        return localized(
            "errors.terminalDeleted",
            "This SSH connection was deleted.",
        );
    }
    if (error?.code === "connection-changed") {
        return "The saved SSH connection changed. Close other SSH work and retry.";
    }
    if (["board-vars-declined", "board-vars-unavailable", "window-unavailable"].includes(error?.code)) {
        return localized(
            "errors.terminalStorage",
            "SSH connection storage is unavailable. Allow access or retry when Persephone is ready.",
        );
    }
    return localized(
        "errors.terminalOpen",
        "Could not establish the SSH terminal. Check the SSH board connection and retry.",
    );
}

async function connectWithLease(connectionId, signal) {
    checkAbort(signal);
    let record;
    try { record = await getConnection(connectionId); }
    catch (error) { throw safeError(error, actionableConnectionError(error)); }
    checkAbort(signal);
    let pending;
    try { pending = acquireSession(record, loadAuth, identityOf(record)); }
    catch (error) { throw safeError(error, actionableConnectionError(error)); }
    const leasePromise = Promise.resolve(pending);
    leasePromise.then((lease) => { if (signal?.aborted) lease.release(); }, () => {});
    try {
        const lease = await leasePromise;
        checkAbort(signal);
        return { record, lease };
    } catch (error) { throw safeError(error, actionableConnectionError(error)); }
}

async function connectionList(_args, { signal } = {}) {
    checkAbort(signal);
    try {
        const records = await readConnections();
        checkAbort(signal);
        return { connections: records.map(({ id, name }) => ({ id, label: name })) };
    } catch (error) {
        throw safeError(error, localized(
            "errors.terminalStorage",
            "SSH connection storage could not be read. Open the SSH board and retry.",
        ));
    }
}

async function shellList(_args, { signal } = {}) {
    checkAbort(signal);
    return { shells: [{ id: "default", label: "shell" }], defaultId: "default" };
}

function terminalError(channel, code, message) {
    try { channel.send({ type: "error", code, message }); } catch { /* channel may already be closed */ }
    try { channel.close({ code: "rejected", message }); } catch { /* idempotent close */ }
}

function openTerminal(channel, openMessage, info) {
    const isAttach = openMessage?.type === "attach";
    if (info?.interface?.id !== "terminal" || info.interface.version !== 1
        || (openMessage?.type !== "open" && !isAttach)) {
        terminalError(channel, "invalid-open", "The SSH terminal channel request is not supported.");
        return;
    }
    const ownerKey = typeof info.ownerKey === "string" && info.ownerKey ? info.ownerKey : undefined;
    const { type: _type, ...rawOptions } = openMessage;
    if (isAttach) {
        void attachTerminal(channel, rawOptions, ownerKey);
        return;
    }
    let options;
    try { options = validateOpen(rawOptions); }
    catch (error) {
        terminalError(channel, error.code || "invalid-open", error.message);
        return;
    }
    const session = makeSession(channel, options, ownerKey);
    // The slot is reserved before any async work, so detached sessions never need eviction.
    if (ownerKey && registry.add(session) === "busy") {
        terminalError(channel, "busy", "Too many terminal sessions are open. Close one and retry.");
        return;
    }
    sessions.add(session);
    void session.start().catch((error) => session.fail(error));
}

async function attachTerminal(channel, rawOptions, ownerKey) {
    const noSession = () => terminalError(channel, "no-session", "This terminal session is no longer available.");
    if (!ownerKey) { noSession(); return; }
    let request;
    try { request = parseAttach(rawOptions); }
    catch (error) {
        terminalError(channel, error.code || "invalid-open", error.message);
        return;
    }
    const session = registry.find(ownerKey, request.sessionId);
    if (!session || session.closed || !session.opened) { noSession(); return; }
    // The channel may close while the saved connection is re-read.
    let channelGone = false;
    const stopWatching = channel.onClose(() => { channelGone = true; });
    let unchanged = false;
    try {
        const record = await getConnection(session.options.connection);
        unchanged = identityOf(record) === session.connectionIdentity;
    } catch { unchanged = false; }
    stopWatching?.();
    if (channelGone) return;
    if (!unchanged) {
        // A deleted or changed saved connection ends the session.
        session.close(false);
        noSession();
        return;
    }
    if (session.closed || registry.find(ownerKey, request.sessionId) !== session) { noSession(); return; }
    await session.attach(channel, request);
}

function makeSession(channel, options, ownerKey) {
    const decoder = new StringDecoder("utf8");
    const session = {
        channel,
        options,
        ownerKey,
        sessionId: randomUUID(),
        resumable: Boolean(ownerKey),
        mirror: null,
        cols: options.cols,
        rows: options.rows,
        holdOutput: false,
        exited: null,
        connectionIdentity: "",
        channelDisposers: [],
        decoder,
        stream: null,
        lease: null,
        closed: false,
        ended: false,
        consumerPaused: false,
        transportPaused: false,
        inputQueue: [],
        inputBytes: 0,
        inputBlocked: false,
        outputQueue: [],
        outputBytes: 0,
        outputTimer: null,
        integrationTimer: null,
        integrationPending: Boolean(options.shellIntegration),
        markerBuffer: "",
        integrationReady: !options.shellIntegration,
        opened: false,
        waitingWritable: false,
        exitInfo: null,
        exitSent: false,
        sendChain: Promise.resolve(),
        disposers: [],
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
            this.inputQueue.length = 0;
            this.inputBytes = 0;
            this.consumerPaused = false;
            this.waitingWritable = false;
            this.holdOutput = false;
            this.channel = null;
            // A detached session keeps its shell running and never pauses the stream.
            if (this.transportPaused && this.stream) {
                this.transportPaused = false;
                try { this.stream.resume(); } catch { /* best effort */ }
            }
        },
        onChannelClose(reason) {
            if (this.closed) return;
            if (this.resumable && this.opened && isDetachReason(reason)) this.unbind();
            else this.close(false);
        },
        async start() {
            this.bind(channel);
            const { record, lease } = await connectWithLease(options.connection, this.abortController?.signal);
            if (this.closed) {
                lease.release();
                return;
            }
            this.connectionIdentity = identityOf(record);
            this.lease = lease;
            const shell = await shellProbe(lease.entry.client, this.abortController?.signal);
            if (this.closed) return;
            await checkRemoteCwd(lease.entry.client, options.cwd, this.abortController?.signal);
            if (this.closed) return;
            const label = shell ? shell.split("/").pop() || "shell" : "shell";
            const dialect = dialectOf(shell);
            const useIntegration = Boolean(options.shellIntegration && dialect === "posix"
                && label.toLowerCase() === "bash");
            const needsExec = useIntegration || options.cwd !== undefined || options.env !== undefined;
            if (useIntegration) this.integrationPending = true;
            else {
                this.integrationPending = false;
                this.integrationReady = true;
            }
            this.stream = await new Promise((resolve, reject) => {
                const callback = (error, result) => error ? reject(error) : resolve(result);
                try {
                    if (!needsExec && typeof lease.entry.client.shell === "function") {
                        lease.entry.client.shell({
                            term: "xterm-256color",
                            cols: options.cols,
                            rows: options.rows,
                        }, { env: { COLORTERM: "truecolor" } }, callback);
                    } else {
                        lease.entry.client.exec(commandFor(options, shell || "sh", useIntegration), {
                            pty: {
                                term: options.env?.TERM ?? "xterm-256color",
                                cols: options.cols,
                                rows: options.rows,
                            },
                        }, callback);
                    }
                } catch (error) { reject(error); }
            });
            if (this.closed) {
                this.stream.close();
                return;
            }
            if (this.resumable) this.mirror = new ScreenMirror(options.cols, options.rows);
            this.attachStream();
            this.openedMessage = {
                type: "opened",
                shellId: "default",
                label,
                shellIntegration: useIntegration,
                ...(dialect ? { dialect } : {}),
            };
            if (useIntegration) {
                this.integrationTimer = setTimeout(() => this.finishIntegration(false), INTEGRATION_TIMEOUT_MS);
                this.integrationTimer.unref?.();
                this.processOutput("");
            } else {
                this.publishOpened();
            }
        },
        abortController: new AbortController(),
        attachStream() {
            const stream = this.stream;
            stream.on("data", (chunk) => this.onData(chunk));
            stream.on("exit", (code, signal) => { this.exitInfo = { code, signal }; });
            stream.on("close", () => this.onExit());
            stream.on("error", () => this.fail(coded("spawn-failed", "The remote SSH shell failed.")));
            stream.on("drain", () => {
                this.inputBlocked = false;
                this.flushInput();
            });
        },
        onData(chunk) {
            if (this.closed) return;
            const text = this.decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            this.processOutput(text);
        },
        processOutput(text) {
            if (this.integrationPending && !this.integrationReady) {
                this.markerBuffer += text;
                const markerAt = this.markerBuffer.indexOf(MARKER_A);
                if (markerAt >= 0) this.finishIntegration(true);
                else if (Buffer.byteLength(this.markerBuffer, "utf8") > MAX_OUTPUT_BUFFER) {
                    this.fail(coded("channel-backpressure", "The SSH shell produced too much output before startup."));
                    return;
                }
                if (!this.integrationReady) return;
                text = this.markerBuffer;
                this.markerBuffer = "";
            }
            if (text) this.queueOutput(text);
        },
        finishIntegration(found) {
            if (this.integrationReady) return;
            clearTimeout(this.integrationTimer);
            this.integrationTimer = null;
            this.integrationReady = true;
            this.integrationPending = false;
            if (!found) this.openedMessage.shellIntegration = false;
            this.publishOpened();
            const buffered = this.markerBuffer;
            this.markerBuffer = "";
            if (buffered) this.queueOutput(buffered);
            this.applyFlow();
        },
        publishOpened() {
            if (this.opened || this.closed) return;
            this.opened = true;
            const message = this.resumable ? { ...this.openedMessage, sessionId: this.sessionId } : this.openedMessage;
            void this.send(message).then(() => {
                void this.flushOutput();
                this.flushInput();
            }).catch(() => this.close(false));
        },
        queueOutput(text) {
            // The mirror sees exactly what the consumer would see (after the shell-integration handling).
            this.mirror?.write(text);
            if (!this.channel) return;
            this.outputBytes += Buffer.byteLength(text, "utf8");
            if (this.outputBytes > MAX_OUTPUT_BUFFER) {
                this.fail(coded("channel-backpressure", "The SSH terminal output buffer exceeded its limit."));
                return;
            }
            let batch = "";
            let batchBytes = 0;
            for (const character of text) {
                const bytes = Buffer.byteLength(character, "utf8");
                if (batchBytes && batchBytes + bytes > OUTPUT_BATCH_BYTES) {
                    this.outputQueue.push(batch);
                    batch = "";
                    batchBytes = 0;
                }
                batch += character;
                batchBytes += bytes;
            }
            if (batch) this.outputQueue.push(batch);
            this.scheduleOutput();
            if (this.holdOutput) this.applyFlow();
        },
        scheduleOutput() {
            if (this.outputTimer || this.closed || !this.channel) return;
            this.outputTimer = setTimeout(() => {
                this.outputTimer = null;
                void this.flushOutput();
            }, this.outputBytes >= OUTPUT_BATCH_BYTES ? 0 : OUTPUT_BATCH_MS);
            this.outputTimer.unref?.();
        },
        async flushOutput() {
            const channel = this.channel;
            if (this.closed || !this.integrationReady || !channel) return;
            if (this.holdOutput) {
                this.applyFlow();
                return;
            }
            while (this.outputQueue.length && !this.closed && this.channel === channel) {
                if (!channel.writable) {
                    this.applyFlow();
                    return;
                }
                const data = this.outputQueue.shift();
                this.outputBytes -= Buffer.byteLength(data, "utf8");
                try { await this.send({ type: "output", data }); }
                catch {
                    if (this.channel === channel) this.close(false);
                    return;
                }
            }
            if (this.channel !== channel || this.holdOutput) return;
            this.applyFlow();
            if (this.ended && !this.outputQueue.length) this.completeExit();
        },
        // Resolves quietly when the channel was replaced or dropped meanwhile (a detach is not an error).
        send(message) {
            const channel = this.channel;
            const sending = this.sendChain.then(async () => {
                try {
                    while (!this.closed && channel && this.channel === channel) {
                        if (!channel.writable) await channel.whenWritable();
                        if (this.closed || this.channel !== channel) return;
                        try {
                            channel.send(message);
                            return;
                        } catch (error) {
                            if (error?.code !== "channel-backpressure") throw error;
                            this.applyFlow();
                            await channel.whenWritable();
                        }
                    }
                } catch (error) {
                    if (this.channel !== channel) return;
                    throw error;
                }
            });
            this.sendChain = sending.catch(() => { if (this.channel === channel) this.close(false); });
            return sending;
        },
        applyFlow() {
            if (!this.stream || this.closed) return;
            const channel = this.channel;
            // Unbound: the shell keeps running and nothing is queued, so the stream is never paused.
            const shouldPause = Boolean(channel) && (this.consumerPaused || !channel.writable
                || this.outputBytes >= MAX_OUTPUT_BUFFER || this.inputBytes >= MAX_INPUT_BUFFER
                || (this.holdOutput && this.outputBytes >= HOLD_PAUSE_BYTES));
            if (shouldPause && !this.transportPaused) {
                this.transportPaused = true;
                this.stream.pause();
            } else if (!shouldPause && this.transportPaused) {
                this.transportPaused = false;
                this.stream.resume();
            }
            if (channel && !channel.writable && !this.waitingWritable) {
                this.waitingWritable = true;
                void channel.whenWritable().then(() => {
                    if (this.channel !== channel) return;
                    this.waitingWritable = false;
                    if (!this.closed) {
                        void this.flushOutput();
                        this.applyFlow();
                    }
                }).catch(() => { if (this.channel === channel) this.close(false); });
            }
        },
        onMessage(message) {
            if (!message || typeof message !== "object" || Array.isArray(message)) {
                this.fail(coded("invalid-message", "The SSH terminal received an invalid message."));
                return;
            }
            if (message.type === "pause" && Object.keys(message).length === 1) {
                this.consumerPaused = true;
                this.applyFlow();
                return;
            }
            if (message.type === "resume" && Object.keys(message).length === 1) {
                this.consumerPaused = false;
                this.flushInput();
                void this.flushOutput();
                this.applyFlow();
                return;
            }
            if (message.type === "resize" && Object.keys(message).length === 3
                && Number.isInteger(message.cols) && message.cols >= 1 && message.cols <= MAX_DIMENSION
                && Number.isInteger(message.rows) && message.rows >= 1 && message.rows <= MAX_DIMENSION) {
                try { this.stream?.setWindow(message.rows, message.cols, 0, 0); }
                catch { this.fail(coded("spawn-failed", "The remote terminal could not be resized.")); return; }
                this.cols = message.cols;
                this.rows = message.rows;
                this.mirror?.resize(message.cols, message.rows);
                return;
            }
            if (message.type === "input" && Object.keys(message).length === 2 && typeof message.data === "string"
            ) {
                const bytes = Buffer.byteLength(message.data, "utf8");
                if (this.inputBytes + bytes > MAX_INPUT_BUFFER) {
                    this.fail(coded("channel-backpressure", "The SSH terminal input buffer exceeded its limit."));
                    return;
                }
                this.inputQueue.push(message.data);
                this.inputBytes += bytes;
                this.flushInput();
                return;
            }
            this.fail(coded("invalid-message", "The SSH terminal received an unsupported message."));
        },
        flushInput() {
            if (!this.stream || this.closed || !this.opened || this.inputBlocked) return;
            while (this.inputQueue.length) {
                const data = this.inputQueue.shift();
                const bytes = Buffer.byteLength(data, "utf8");
                this.inputBytes -= bytes;
                let writable;
                try { writable = this.stream.write(data, "utf8"); }
                catch {
                    this.fail(coded("spawn-failed", "Input could not be sent to the remote shell."));
                    return;
                }
                if (!writable) {
                    this.inputBlocked = true;
                    break;
                }
            }
            this.applyFlow();
        },
        onExit() {
            if (this.closed) return;
            this.ended = true;
            const tail = this.decoder.end();
            if (tail) this.processOutput(tail);
            if (this.integrationPending && !this.integrationReady) this.finishIntegration(false);
            if (!this.channel && this.resumable && this.opened) {
                // Exited while the page was away: keep the session (and its final screen) listed until the
                // next attach delivers it; release what the shell held.
                const code = this.exitInfo?.code;
                this.exited = { exitCode: Number.isInteger(code) ? code : null, signal: null };
                this.lease?.release();
                this.lease = null;
                return;
            }
            this.scheduleOutput();
            if (!this.outputQueue.length && !this.holdOutput) this.completeExit();
        },
        async attach(newChannel, request) {
            if (this.closed) {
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
                try { this.stream?.setWindow(request.rows, request.cols, 0, 0); } catch { /* best effort */ }
                this.cols = request.cols;
                this.rows = request.rows;
                this.mirror?.resize(request.cols, request.rows);
            }
            const snapshot = this.mirror ? this.mirror.snapshot() : Promise.resolve("");
            try {
                const screen = await snapshot;
                if (this.channel !== newChannel || this.closed) return;
                await this.send({ ...this.openedMessage, sessionId: this.sessionId, resumed: true });
                for (const data of chunkScreen(screen)) {
                    if (this.channel !== newChannel || this.closed) return;
                    await this.send({ type: "output", data });
                }
                if (this.channel !== newChannel || this.closed) return;
                if (this.exited) {
                    await this.send({ type: "exit", exitCode: this.exited.exitCode, signal: this.exited.signal });
                    try { newChannel.close(); } catch { /* already closed */ }
                    this.close(true);
                    return;
                }
                this.holdOutput = false;
                void this.flushOutput();
                this.applyFlow();
            } catch {
                if (this.channel === newChannel) this.close(false);
            }
        },
        summary() {
            return {
                id: this.sessionId,
                label: this.openedMessage?.label ?? "shell",
                shellId: "default",
                cols: this.cols,
                rows: this.rows,
                attached: Boolean(this.channel),
                exited: this.exited,
            };
        },
        endForOwnerRelease() {
            const old = this.channel;
            this.close(false);
            if (old) { try { old.close({ code: OWNER_RELEASED_CODE }); } catch { /* already closed */ } }
        },
        async completeExit() {
            if (this.closed || this.exitSent || !this.channel) return;
            this.exitSent = true;
            const code = this.exitInfo?.code;
            try {
                await this.send({
                    type: "exit",
                    exitCode: Number.isInteger(code) ? code : null,
                    signal: null,
                });
            } catch {
                this.close(false);
                return;
            }
            this.close(true);
        },
        async fail(error) {
            if (this.closed) return;
            const allowed = ["invalid-message", "invalid-open", "no-shell", "spawn-failed", "channel-backpressure"];
            const code = allowed.includes(error?.code) ? error.code : "spawn-failed";
            let message = localized(
                "errors.terminalOpen",
                "Could not establish the SSH terminal. Check the SSH board connection and retry.",
            );
            if (error?.message === "probe-timeout") message = "The remote login shell could not be identified.";
            else if (error?.code === "invalid-open" || error?.code === "rejected") message = error.message;
            else if (error?.code === "invalid-message") message = "The SSH terminal received an unsupported message.";
            else if (error?.code === "host-key-untrusted" || error?.code === "host-key-changed") {
                message = actionableConnectionError(error);
            }
            const target = this.channel;
            if (!target) {
                // Detached: nobody to tell.
            } else if (code === "channel-backpressure") {
                try { target.close({ code, message }); } catch { /* channel may already be closed */ }
            } else {
                terminalError(target, code, message);
            }
            this.close(false);
        },
        close(fromExit) {
            if (this.closed) return;
            this.closed = true;
            this.abortController.abort();
            clearTimeout(this.integrationTimer);
            clearTimeout(this.outputTimer);
            for (const dispose of this.disposers) { try { dispose?.(); } catch { /* best effort */ } }
            this.disposers.length = 0;
            for (const dispose of this.channelDisposers) { try { dispose?.(); } catch { /* best effort */ } }
            this.channelDisposers.length = 0;
            registry.remove(this);
            this.mirror?.dispose();
            this.mirror = null;
            this.outputQueue.length = 0;
            this.outputBytes = 0;
            this.inputQueue.length = 0;
            this.inputBytes = 0;
            sessions.delete(this);
            if (this.stream && !fromExit) {
                try { this.stream.close(); } catch { /* best effort */ }
                try { this.stream.end(); } catch { /* best effort */ }
            }
            this.lease?.release();
            this.lease = null;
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

export function closeTerminals() {
    for (const session of [...sessions]) session.close(false);
    registry.closeAll();
}

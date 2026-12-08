import { StringDecoder } from "node:string_decoder";
import { readFileSync } from "node:fs";
import { coded, getConnection, identityOf, loadAuth, readConnections } from "./connections.mjs";
import { acquireSession } from "./sessions.mjs";

const MAX_DIMENSION = 65535;
const MAX_OUTPUT_BUFFER = 1024 * 1024;
const MAX_INPUT_BUFFER = 1024 * 1024;
const OUTPUT_BATCH_BYTES = 4096;
const OUTPUT_BATCH_MS = 8;
const INTEGRATION_TIMEOUT_MS = 5000;
const MARKER_A = "\u001b]133;A\u0007";
const INTEGRATION_PATH = "./terminal-integration/bash.sh";
const sessions = new Set();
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
    if (info?.interface?.id !== "terminal" || info.interface.version !== 1 || openMessage?.type !== "open") {
        terminalError(channel, "invalid-open", "The SSH terminal channel request is not supported.");
        return;
    }
    let options;
    const { type: _type, ...rawOptions } = openMessage;
    try { options = validateOpen(rawOptions); }
    catch (error) {
        terminalError(channel, error.code || "invalid-open", error.message);
        return;
    }
    const session = makeSession(channel, options);
    sessions.add(session);
    void session.start().catch((error) => session.fail(error));
}

function makeSession(channel, options) {
    const decoder = new StringDecoder("utf8");
    const session = {
        channel,
        options,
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
        async start() {
            this.disposers.push(channel.onMessage((message) => this.onMessage(message)));
            this.disposers.push(channel.onClose(() => this.close(false)));
            const { lease } = await connectWithLease(options.connection, this.abortController?.signal);
            if (this.closed) {
                lease.release();
                return;
            }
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
            void this.send(this.openedMessage).then(() => {
                void this.flushOutput();
                this.flushInput();
            }).catch(() => this.close(false));
        },
        queueOutput(text) {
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
        },
        scheduleOutput() {
            if (this.outputTimer || this.closed) return;
            this.outputTimer = setTimeout(() => {
                this.outputTimer = null;
                void this.flushOutput();
            }, this.outputBytes >= OUTPUT_BATCH_BYTES ? 0 : OUTPUT_BATCH_MS);
            this.outputTimer.unref?.();
        },
        async flushOutput() {
            if (this.closed || !this.integrationReady) return;
            while (this.outputQueue.length && !this.closed) {
                if (!this.channel.writable) {
                    this.applyFlow();
                    return;
                }
                const data = this.outputQueue.shift();
                this.outputBytes -= Buffer.byteLength(data, "utf8");
                try { await this.send({ type: "output", data }); }
                catch {
                    this.close(false);
                    return;
                }
            }
            this.applyFlow();
            if (this.ended && !this.outputQueue.length) this.completeExit();
        },
        send(message) {
            const sending = this.sendChain.then(async () => {
                while (!this.closed) {
                    if (!this.channel.writable) await this.channel.whenWritable();
                    if (this.closed) return;
                    try {
                        this.channel.send(message);
                        return;
                    } catch (error) {
                        if (error?.code !== "channel-backpressure") throw error;
                        this.applyFlow();
                        await this.channel.whenWritable();
                    }
                }
            });
            this.sendChain = sending.catch(() => this.close(false));
            return sending;
        },
        applyFlow() {
            if (!this.stream || this.closed) return;
            const shouldPause = this.consumerPaused || !this.channel.writable
                || this.outputBytes >= MAX_OUTPUT_BUFFER || this.inputBytes >= MAX_INPUT_BUFFER;
            if (shouldPause && !this.transportPaused) {
                this.transportPaused = true;
                this.stream.pause();
            } else if (!shouldPause && this.transportPaused) {
                this.transportPaused = false;
                this.stream.resume();
            }
            if (!this.channel.writable && !this.waitingWritable) {
                this.waitingWritable = true;
                void this.channel.whenWritable().then(() => {
                    this.waitingWritable = false;
                    if (!this.closed) {
                        void this.flushOutput();
                        this.applyFlow();
                    }
                }).catch(() => this.close(false));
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
                catch { this.fail(coded("spawn-failed", "The remote terminal could not be resized.")); }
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
            this.scheduleOutput();
            if (!this.outputQueue.length) this.completeExit();
        },
        async completeExit() {
            if (this.closed || this.exitSent) return;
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
            if (code === "channel-backpressure") {
                try { channel.close({ code, message }); } catch { /* channel may already be closed */ }
            } else {
                terminalError(channel, code, message);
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
}

export function closeTerminals() {
    for (const session of [...sessions]) session.close(false);
}

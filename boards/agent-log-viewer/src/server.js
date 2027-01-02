// The process that reads the logs, scripts/log-server.mjs: one JSON object in each line, in both directions.
// A log of 400 MB stays there; the page asks for the index of a session and for the few turns that it shows.

const persephone = window.persephone;

let process = null;
let lastId = 0;
/** Requests without an answer yet, by their id. */
const pending = new Map();
let listener = () => {};

/** Called with what the server says by itself: a log that is open has grown. */
export const onServerEvent = (callback) => (listener = callback);

/** Resolves when the server is ready. `onStopped(message)` is called when it ends later. */
export function startServer(onStopped) {
    return new Promise((resolve, reject) => {
        const started = persephone.executeNode("scripts/log-server.mjs", [], { name: "agent-log" });
        process = started;
        const decoder = new TextDecoder();
        const textOf = (chunk) => (typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true }));
        let rest = "";
        let isReady = false;
        started.on("stdout", (chunk) => {
            const lines = (rest + textOf(chunk)).split("\n");
            rest = lines.pop();
            for (const line of lines) {
                let message;
                try {
                    message = JSON.parse(line);
                } catch {
                    continue; // an empty line, or something that isn't for us
                }
                if (message.ready) {
                    isReady = true;
                    resolve();
                } else receive(message);
            }
        });
        started.on("stderr", (chunk) => console.warn("[log-server] " + (typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk))));
        const stop = (message) => {
            if (process !== started) return;
            process = null;
            for (const request of pending.values()) request.reject(new Error(message));
            pending.clear();
            if (isReady) onStopped(message);
            else reject(new Error(message));
        };
        started.on("exit", () => stop("exited"));
        started.on("error", (error) => stop(error?.message || "failed to start"));
    });
}

function receive(message) {
    const request = pending.get(message.id);
    if (message.ev) {
        if (request) request.onEvent?.(message);
        else if (message.id === undefined) listener(message);
        return;
    }
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error));
    else request.resolve(message);
}

/** `onEvent` gets what comes before the answer: progress, and the sessions of a folder one after the other. */
export function request(op, args = {}, onEvent) {
    if (!process) return Promise.reject(new Error("log server is not running"));
    const id = ++lastId;
    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject, onEvent });
        process.write(JSON.stringify({ id, op, ...args }) + "\n");
    });
}

// The open database: a process that has the file open and answers one question after the other, scripts/db-server.mjs.

const P = window.persephone;

/** What a question is refused with when the process was ended on purpose: by `stop`, or because another file is opened. */
export class Stopped extends Error {}

export class Database {
    #path = "";
    #isOpen = false;
    /** The process; null after it has ended. The next question starts another one. */
    #server = null;
    #ready;
    /** Who waits for an answer, by the number of the question. 0 is the start of the process. */
    #waiting = new Map();
    #lastId = 0;

    /** Whether the file could be read. That a process is running isn't said by it. */
    get isOpen() {
        return this.#isOpen;
    }

    /** Opens a file in place of the one before, or the same one again. An error comes with the first question. */
    open(path) {
        this.stop();
        this.#path = path;
        this.#isOpen = false;
    }

    /** SQLite can't be told from outside to stop, so its process is ended. */
    stop() {
        const server = this.#server;
        this.#end(server, new Stopped("Stopped."));
        server?.kill();
    }

    async ask(op, params) {
        if (!this.#server) this.#start();
        await this.#ready;
        const id = ++this.#lastId;
        const answer = this.#waitFor(id);
        this.#server.write(JSON.stringify({ id, op, ...params }) + "\n");
        return answer;
    }

    #start() {
        const server = P.executeNode("scripts/db-server.mjs", [this.#path], { name: "db" });
        this.#server = server;
        this.#ready = this.#waitFor(0);

        const decoder = new TextDecoder();
        let rest = "";
        server.on("stdout", (bytes) => {
            if (server !== this.#server) return;
            const lines = (rest + decoder.decode(bytes, { stream: true })).split("\n");
            rest = lines.pop();
            for (const line of lines) if (line.trim()) this.#take(JSON.parse(line));
        });
        const errors = new TextDecoder();
        server.on("stderr", (bytes) => console.warn("[db-server]", errors.decode(bytes, { stream: true })));
        server.on("exit", () => this.#end(server, new Error("The process that reads the database has ended unexpectedly.")));
        server.on("error", (error) => this.#end(server, error instanceof Error ? error : new Error(String(error?.message ?? error))));
    }

    #waitFor(id) {
        return new Promise((resolve, reject) => this.#waiting.set(id, { resolve, reject }));
    }

    #take({ id = 0, error, ...answer }) {
        const question = this.#waiting.get(id);
        this.#waiting.delete(id);
        if (id === 0) this.#isOpen = !error;
        if (error) question?.reject(new Error(error));
        else question?.resolve(answer);
    }

    #end(server, reason) {
        if (!server || server !== this.#server) return;
        this.#server = null;
        for (const { reject } of this.#waiting.values()) reject(reason);
        this.#waiting.clear();
    }
}

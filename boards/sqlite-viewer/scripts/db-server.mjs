// Has one SQLite database open and answers questions about it, for src/database.js.
//
// persephone.executeNode() runs it on the Node of Persephone, which has SQLite in it, so nothing has to be installed. It runs as long as the
// database is open: each query costs only the time of SQLite, and its cache stays warm.
//
// One JSON document per line, in both directions:
//   at the start                 { ready: true } or { ready: false, error }
//   { id, op: "schema" }         { id, tables: [{ name, type, rows, columns }] }   rows and columns are null when they can't be read
//   { id, op: "query", sql }     { id, columns: [name], rows: [[value]], rowCount, truncated, ms }
//   when it fails                { id, error }
//
// The file is opened read-only: SQLite itself refuses every statement that would change it.

import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

/** So many rows at most: a page with all rows of a large table would only be slow. */
const MAX_ROWS = 20000;

const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const errorText = (error) => error?.message || String(error);
const quoted = (name) => `"${name.replaceAll('"', '""')}"`;

let db;
try {
    const file = process.argv[2];
    if (!file) throw new Error("No database given.");
    db = new DatabaseSync(file, { readOnly: true, allowExtension: true });
    loadVectors();
    db.prepare("SELECT count(*) FROM sqlite_master").get(); // the file is only looked at now, and may be something else
    send({ ready: true });
} catch (error) {
    send({ ready: false, error: errorText(error) });
    process.exit(1);
}

const lines = readline.createInterface({ input: process.stdin, terminal: false });
lines.on("close", () => process.exit(0));
lines.on("line", (line) => {
    if (!line.trim()) return;
    const { id, op, sql } = JSON.parse(line);
    try {
        if (op === "schema") send({ id, tables: schema() });
        else if (op === "query") send({ id, ...query(sql) });
        else throw new Error(`Unknown request: ${op}`);
    } catch (error) {
        send({ id, error: errorText(error) });
    }
});

/** With sqlite-vec, tables of the kind vec0 can be read. Without it, as on another system than Windows, only these fail. */
function loadVectors() {
    try {
        if (process.platform === "win32") db.loadExtension(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "vec0.dll"));
    } catch {
        // everything else works
    } finally {
        db.enableLoadExtension(false); // so a query can't load one
    }
}

function schema() {
    const items = db.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type, name").all();
    return items.map(({ name, type }) => ({
        name,
        type,
        rows: orNull(() => db.prepare(`SELECT count(*) AS count FROM ${quoted(name)}`).get().count),
        columns: orNull(() => db.prepare(`PRAGMA table_info(${quoted(name)})`).all().map((column) => column.name)),
    }));
}

/** A table of an extension that isn't here, or a view of a table that is gone, must not hide the others. */
function orNull(read) {
    try {
        return read();
    } catch {
        return null;
    }
}

function query(sql) {
    const start = performance.now();
    const statement = db.prepare(sql);
    statement.setReturnArrays(true); // two columns may have the same name, and an object would keep only one of them
    statement.setReadBigInts(true); // a number that JavaScript can't hold would be an error for the whole query
    const columns = statement.columns().map((column) => column.name);
    const rows = [];
    let truncated = false;
    for (const row of statement.iterate()) {
        truncated = rows.length === MAX_ROWS;
        if (truncated) break;
        rows.push(row.map(jsonValue));
    }
    return { columns, rows, rowCount: rows.length, truncated, ms: Math.round(performance.now() - start) };
}

/** A text for what JSON has no value for: large whole numbers, infinite ones, and bytes, which are only counted. */
function jsonValue(value) {
    if (typeof value === "bigint") return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
    if (typeof value === "number" && !Number.isFinite(value)) return String(value);
    if (value instanceof Uint8Array) return `[BLOB ${value.length} bytes]`;
    return value;
}

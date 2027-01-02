// Opens the database and runs queries in it: for the user, for the list of the tables in the sidebar, and for agents.

import { fillIcons, Splitter, startClearButtons, startTooltips } from "../lib/ui-kit/core.js";
import { createAgentModel } from "./agent.js";
import { Database, Stopped } from "./database.js";
import { byId, errorText, fileNameOf } from "./elements.js";
import { t } from "./i18n.js";
import { clearResult, hideMessage, searchText, setSearchText, showCount, showMessage, shownGrid, shownResult, showResult, showStatus } from "./result.js";
import { SqlBox } from "./sql-box.js";

const P = window.persephone;
const QUERY_HEIGHT = 170;
const HEIGHT_KEY = "query-height";
const SLOW_MS = 300; // a query that is ready sooner shows nothing of its running, or the page would flicker with each one

fillIcons();
startTooltips();
startClearButtons();

const database = new Database();
const sqlBox = new SqlBox({ label: t("query.label"), placeholder: t("query.placeholder"), fill: true });
byId("sql").append(sqlBox.mount());

let path = "";
/** What the database has: [{ name, type, rows, columns }]. */
let tables = [];
/** The promise of the query that is running, or null. */
let running = null;
let lastOpening = 0;
let lastTable = 0;

// It gets functions and no values, because all of them change.
const agent = createAgentModel({
    getGrid: shownGrid,
    getResult: shownResult,
    getTables: () => tables,
    getFilePath: () => path || undefined,
    getFileName: () => (path ? fileNameOf(path) : undefined),
    isOpen: () => database.isOpen,
    isRunning: () => Boolean(running),
    ask: (sql) => database.ask("query", { sql }),
    run: async (sql) => {
        sqlBox.update({ value: sql });
        await run();
    },
    openTable,
    stop,
    reload: () => open(path, { isAgain: true }),
    getSql: () => sqlBox.value,
    setSql: (value) => sqlBox.update({ value }),
    getSearchText: searchText,
    setSearchText,
    getError: () => byId("error").textContent,
});

export async function startViewer() {
    byId("run").title = t("query.shortcut");
    byId("run").addEventListener("click", () => run());
    byId("stop").addEventListener("click", stop);
    byId("open").addEventListener("click", chooseFile);
    byId("message-open").addEventListener("click", chooseFile);
    byId("reload").addEventListener("click", () => open(path, { isAgain: true }));
    document.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        run();
    });
    void P.storage.get(HEIGHT_KEY).catch(() => 0).then(startSplitter);

    await listenToTables();
    agent.register(); // before the database is open, so that an agent sees the model at once
    const file = await P.getFilePath();
    if (file) await open(file);
    else {
        P.state.merge({ db: null });
        showMessage(t("tables.empty"), { canOpen: true });
    }
}

function startSplitter(height) {
    const splitter = new Splitter({
        label: t("kit.resize"),
        size: height || QUERY_HEIGHT,
        defaultSize: QUERY_HEIGHT,
        min: 100,
        minOther: 160,
        onChange: (size) => P.storage.set(HEIGHT_KEY, size).catch(() => {}),
    });
    byId("query").after(splitter.mount());
}

// ---- the database ----

async function chooseFile() {
    const [file] =
        (await P.openFileDialog({
            title: t("action.open.title"),
            filters: [
                { name: t("dialog.databases"), extensions: ["db", "sqlite", "sqlite3", "db3"] },
                { name: t("dialog.allFiles"), extensions: ["*"] },
            ],
        })) ?? [];
    if (file) await open(file);
}

/** `isAgain`: reads the same file again. The query and its result stay, and nothing is run. */
async function open(file, { isAgain = false } = {}) {
    const turn = ++lastOpening;
    path = file;
    byId("query").hidden = false;
    byId("name").textContent = fileNameOf(file);
    byId("reload").disabled = true;
    showError("");
    if (!isAgain) {
        tables = [];
        sqlBox.update({ value: "" });
        clearResult();
        P.state.merge({ db: { name: fileNameOf(file), tables: null }, selected: null });
    }
    if (!shownResult()) showMessage(t("state.opening"), { isBusy: true });
    try {
        database.open(file);
        const schema = await database.ask("schema");
        if (turn !== lastOpening) return;
        tables = schema.tables;
        P.state.merge({ db: { name: fileNameOf(file), tables } });
        agent.databaseChanged();
        if (shownResult()) return;
        if (tables.length === 0) showMessage(t("state.noTables"));
        else await openTable((tables.find(({ type }) => type === "table") ?? tables[0]).name);
    } catch (error) {
        if (turn !== lastOpening || error instanceof Stopped) return;
        tables = [];
        clearResult();
        P.state.merge({ db: null, selected: null });
        agent.databaseChanged();
        showMessage(t("state.openError"), { text: errorText(error), tone: "danger" });
    } finally {
        if (turn === lastOpening) byId("reload").disabled = false;
    }
}

// ---- queries ----

/** Runs what is in the box. `table`: it is the query of this table, which is then selected in the list. */
function run(table = null) {
    const sql = sqlBox.value.trim();
    if (!sql || !path || running) return running;
    running = runQuery(sql, table).finally(() => (running = null));
    return running;
}

async function runQuery(sql, table) {
    const file = path;
    const slow = setTimeout(() => showRunning(true), SLOW_MS);
    showError("");
    P.state.merge({ selected: table });
    try {
        const reply = await database.ask("query", { sql });
        showResult({ sql, table, ...reply });
        agent.resultChanged();
    } catch (error) {
        if (file !== path) return; // another file is being opened
        // The result before stays: a mistake in a query must not take away what the user is looking at.
        if (error instanceof Stopped) showStatus(t("status.cancelled"));
        else {
            showCount();
            showError(errorText(error));
        }
        P.state.merge({ selected: shownResult()?.table ?? null });
        if (!shownResult()) showMessage(t("state.noResult"));
    } finally {
        clearTimeout(slow);
        showRunning(false);
    }
}

async function stop() {
    if (!running) return;
    database.stop();
    await running;
}

async function openTable(name) {
    const turn = ++lastTable;
    while (running) await stop(); // another table has been chosen meanwhile
    if (turn !== lastTable) return;
    sqlBox.update({ value: `SELECT * FROM "${name.replaceAll('"', '""')}" LIMIT 1000` });
    await run(name);
}

function showRunning(isRunning) {
    byId("stop").hidden = !isRunning;
    byId("run").disabled = isRunning;
    byId("busy").hidden = !isRunning;
    if (isRunning) showStatus(t("status.running"));
}

function showError(text) {
    byId("error").textContent = text;
    byId("error").hidden = !text;
}

// ---- the list of the tables, in the sidebar ----

/** Both frames share persephone.state: this one writes `db` and `selected`, the list writes `run`. */
async function listenToTables() {
    P.state.init({ selected: null, run: null });
    let done = (await P.state.get()).run?.seq; // one from before a reload of the page
    P.state.onChange(({ run: wanted }) => {
        if (!wanted || wanted.seq === done) return;
        done = wanted.seq;
        void openTable(wanted.name);
    });
}

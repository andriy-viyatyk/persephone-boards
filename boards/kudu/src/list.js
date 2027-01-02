// The saved connections in a grid, and what one does with them.

import { AVGrid } from "../lib/ui-kit/av-grid.js";
import { ask, icon, Menu, notify } from "../lib/ui-kit/core.js";
import { editConnection } from "./editor.js";
import { byId, element, widthFor } from "./elements.js";
import { errorText } from "./errors.js";
import { t } from "./i18n.js";
import { kind } from "./kind.js";
import * as store from "./store.js";

const persephone = window.persephone;
const TERMINAL = "terminal.session";
/** Order and widths of the columns, and the sorting. In the storage of the board, because a page has none that stays. */
const LAYOUT_KEY = "grid-layout";
const LAYOUT_SAVE_DELAY = 300;

const search = byId("search");

let records = [];
let grid;
/** Connections whose tree or terminal is being opened. */
const opening = new Set();

// ---- what the page shows ----

/** In place of the grid. Without a title: it is still loading. */
function showMessage(title = "", text = "", { canAdd = false, canRetry = false } = {}) {
    byId("connections").hidden = true;
    byId("message").hidden = false;
    byId("message-busy").hidden = Boolean(title);
    byId("message-title").textContent = title;
    byId("message-text").textContent = text;
    byId("message-add").hidden = !canAdd;
    byId("message-retry").hidden = !canRetry;
}

function show(next) {
    records = next;
    if (records.length === 0) return showMessage(t("connections.empty"), t("app.intro"), { canAdd: true });
    byId("message").hidden = true;
    byId("connections").hidden = false;
    grid.setRows(records);
    showNothingFound();
}

const showNothingFound = () => (byId("nothing").hidden = grid.getVisibleRows().length > 0);

async function load() {
    showMessage();
    try {
        show(await store.load());
    } catch (error) {
        showMessage(errorText(error), "", { canRetry: true });
    }
}

// ---- the grid ----

const ACTIONS = [
    { name: "open", icon: "folder-open", label: t("actions.open"), run: openTree },
    ...(kind.hasTerminal ? [{ name: "terminal", icon: "terminal", label: t("actions.openTerminal"), run: openTerminal }] : []),
    { name: "edit", icon: "edit", label: t("actions.edit"), run: (record) => edit(record) },
    { name: "more", icon: "more-horiz", label: t("kit.more"), run: (record, button) => new Menu({ label: record.name, items: menuItems([record]), within: grid.root }).open(button) },
];

const columns = () => [
    { key: "name", name: t("columns.name"), width: 170, hideable: false, cellClass: "cn-name" },
    ...kind.columns(),
    {
        key: "writable", name: t("columns.access"), dataType: "string", align: "left",
        width: widthFor(["columns.access", "states.writable", "states.readOnly"].map((key) => t(key))),
        formatValue: (column, record) => t(record.writable ? "states.writable" : "states.readOnly"),
        cellClass: ({ row }) => (row.writable ? undefined : "cn-muted"),
    },
    { key: "actions", name: "", width: ACTIONS.length * 27 + 11, pinned: "right", resizable: false, hideable: false, filterType: null, render: ({ row }) => actionButtons(row), copyValue: () => "" },
];

function actionButtons(record) {
    const buttons = ACTIONS.map(({ name, icon: iconName, label }) => {
        const isBusy = opening.has(`${name} ${record.id}`);
        const button = element("button", "pk-icon-button", isBusy ? element("span", "pk-spinner") : icon(iconName));
        button.type = "button";
        button.tabIndex = -1; // the keys of the grid do the same: see onKey
        button.disabled = isBusy;
        button.dataset.name = name;
        button.title = label;
        button.setAttribute("aria-label", `${label}: ${record.name}`);
        return button;
    });
    return element("span", "cn-actions", ...buttons);
}

async function makeGrid() {
    const layout = await loadLayout();
    grid = AVGrid.create("#grid", {
        name: "connections",
        rows: [],
        columns: columns(),
        sort: layout.sort,
        rowHeight: 30,
        filterBar: true,
        onVisibleRowsChange: () => showNothingFound(),
        onCellClick: ({ row }, event) => {
            const button = event.target.closest("button");
            if (button) ACTIONS.find(({ name }) => name === button.dataset.name)?.run(row, button);
        },
        onCellDoubleClick: ({ row, column }) => column.key !== "actions" && openTree(row),
        onGridContextMenu: (event, items) => {
            if (event.target !== "cell" || !event.row) return;
            const copy = items.filter(({ id }) => id === "pk-grid-copy" || id === "pk-grid-copy-as");
            new Menu({ label: event.row.name, items: menuItems(selectedRecords(event.row), copy), within: grid.root }).open(event.event);
        },
        onColumnResizeEnd: saveLayout,
        onColumnsReorder: saveLayout,
        onColumnsChange: saveLayout,
        onSortChange: saveLayout,
    });
    if (layout.columns.length) grid.applyColumnState(layout.columns);
    AVGrid.createColumnsButton("#columns", { grid });
    grid.root.addEventListener("keydown", onKey);
}

/** Those that are selected, when the given one is among them, otherwise only that one. */
function selectedRecords(record) {
    const selected = [...(grid.getSelection()?.rows ?? [])];
    return selected.some(({ id }) => id === record.id) ? selected : [record];
}

function onKey(event) {
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !event.target.closest(".pk-grid")) return;
    const key = grid.getFocus()?.rowKey;
    const record = records.find(({ id }) => id === key);
    if (!record) return;
    if (event.key === "Enter") openTree(record);
    else if (event.key === "F2") edit(record);
    else if (event.key === "Delete") remove(selectedRecords(record));
    else return;
    event.preventDefault();
}

function menuItems(chosen, copyItems = []) {
    const [record] = chosen;
    const isOne = chosen.length === 1;
    const copy = copyItems.map((item, index) => ({ ...item, startGroup: index === 0 }));
    const remover = { name: "delete", label: t("actions.delete"), icon: "delete", hotKey: "Del", danger: true, startGroup: true, onClick: () => remove(chosen) };
    if (!isOne) return [...copy, remover];
    return [
        { name: "open", label: t("actions.open"), icon: "folder-open", hotKey: "Enter", onClick: () => openTree(record) },
        ...(kind.hasTerminal ? [{ name: "terminal", label: t("actions.openTerminal"), icon: "terminal", onClick: () => openTerminal(record) }] : []),
        { name: "edit", label: t("actions.edit"), icon: "edit", hotKey: "F2", startGroup: true, onClick: () => edit(record) },
        { name: "test", label: t("actions.test"), onClick: () => edit(record, { runsTest: true }) },
        { name: "writable", label: t("fields.writable"), selected: record.writable, onClick: () => setWritable(record) },
        ...copy,
        remover,
    ];
}

// ---- the layout ----

async function loadLayout() {
    try {
        const saved = await persephone.storage.get(LAYOUT_KEY);
        if (Array.isArray(saved?.columns)) return saved;
        // Until version 1 of the board: { order: [key], widths: { key: number } }
        if (Array.isArray(saved?.order)) {
            const keys = [...new Set([...saved.order, ...columns().map(({ key }) => key)])].filter((key) => key !== "actions");
            return { columns: [...keys, "actions"].map((key) => ({ key, ...(saved.widths?.[key] > 0 && { width: saved.widths[key] }) })) };
        }
    } catch {
        // without the storage it is as we have written it
    }
    return { columns: [] };
}

let layoutTimer;
function saveLayout() {
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => {
        // Only the widths that the user has changed: the others go with the language.
        const own = new Map(columns().map(({ key, width }) => [key, width]));
        const state = grid.getColumnState().map(({ key, width, hidden }) => ({ key, hidden, ...(width !== own.get(key) && { width }) }));
        persephone.storage.set(LAYOUT_KEY, { columns: state, sort: grid.getSort() }).catch(() => {});
    }, LAYOUT_SAVE_DELAY);
}

// ---- what one does with a connection ----

/** Runs it while the button in the row shows that something is going on. A failure is told with the name of the connection. */
async function whileOpening(action, record, run) {
    const key = `${action} ${record.id}`;
    if (opening.has(key)) return;
    opening.add(key);
    grid.refresh();
    try {
        await run();
    } catch (error) {
        // Another key or certificate than the trusted one: the test shows both, and there it can be replaced.
        if (kind.trust?.codes.includes(error?.code)) edit(record, { runsTest: true });
        else notify(`${record.name}: ${error.text ?? errorText(error)}`, { tone: "danger" });
    } finally {
        opening.delete(key);
        grid.refresh();
    }
}

/** A connection whose server isn't trusted yet can't be opened: then the test, in which it can be trusted. */
const needsTrust = (record) => Boolean(kind.trust?.isNeeded(record));

function openTree(record) {
    if (needsTrust(record)) return edit(record, { runsTest: true });
    return whileOpening("open", record, async () => {
        const rootPath = kind.rootPath(record) || (await persephone.service.request({ op: "home", connectionId: record.id })).path;
        await persephone.openTree({ type: kind.treeType, config: { connectionId: record.id }, rootPath, title: record.name });
    });
}

/** The Terminal board finds the provider of this board by the id of the connection alone. */
function openTerminal(record) {
    if (needsTrust(record)) return edit(record, { runsTest: true });
    return whileOpening("terminal", record, async () => {
        let failure;
        try {
            failure = (await persephone.capabilities.invoke(TERMINAL, { connection: record.id }, { version: 1 }))?.result?.error;
        } catch (error) {
            failure = error;
        }
        if (!failure) return;
        throw { text: failure.code === "no-handler" ? t("errors.terminalMissing") : t("errors.openTerminal", { detail: failure.message || failure.code || "" }) };
    });
}

async function edit(record, options) {
    const result = await editConnection(record, options);
    if (!result) return;
    show(result.records);
    grid.focusCellByKey(result.record.id, "name");
    grid.focus();
    grid.scrollToRowAfterPaint(grid.getVisibleRows().findIndex(({ id }) => id === result.record.id));
    if (result.left.length) tellNotDeleted(() => store.forget(result.left));
    if (record) refreshTrees(result.record);
}

async function setWritable(record) {
    try {
        show(await store.setWritable(record.id, !record.writable));
    } catch (error) {
        notify(`${record.name}: ${errorText(error)}`, { tone: "danger" });
        return;
    }
    refreshTrees(record);
}

/** Trees that are open show the change at once. */
async function refreshTrees(record) {
    try {
        await persephone.refreshTree({ type: kind.treeType, config: { connectionId: record.id } });
    } catch {
        notify(`${record.name}: ${t("errors.refreshFailed")}`, { tone: "danger", action: { label: t("actions.retry"), name: "retry", onClick: () => refreshTrees(record) } });
    }
}

async function remove(chosen) {
    const isSure = await ask({
        title: t("confirm.deleteTitle"),
        text: chosen.length === 1 ? t("confirm.deleteMessage", { name: chosen[0].name }) : t("confirm.deleteManyMessage", { count: chosen.length }),
        action: t("actions.delete"),
        danger: true,
    });
    if (isSure) removeNow(chosen.map(({ id }) => id));
}

async function removeNow(ids) {
    try {
        const { records: next, left } = await store.remove(ids);
        show(next);
        if (left.length) notify(t("errors.secretNotDeleted"), { tone: "danger", action: { label: t("actions.retry"), name: "retry", onClick: () => removeNow(left) } });
    } catch (error) {
        notify(errorText(error), { tone: "danger" });
    }
}

/** `again` deletes the passwords once more, and returns those that are still there. */
function tellNotDeleted(again) {
    const onClick = async () => (await again()).length && tellNotDeleted(again);
    notify(t("errors.secretNotDeleted"), { tone: "danger", action: { label: t("actions.retry"), name: "retry", onClick } });
}

// ---- start ----

export async function start() {
    byId("add").addEventListener("click", () => edit());
    byId("message-add").addEventListener("click", () => edit());
    byId("message-retry").addEventListener("click", load);
    search.addEventListener("input", () => grid.update({ searchString: search.value }));
    document.addEventListener("keydown", (event) => {
        if (!event.ctrlKey || event.shiftKey || event.altKey || event.code !== "KeyF" || byId("connections").hidden || document.querySelector("dialog[open]")) return;
        event.preventDefault();
        search.select();
    });
    showMessage();
    await makeGrid();
    await load();
}

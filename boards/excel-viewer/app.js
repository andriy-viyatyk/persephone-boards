// Excel Viewer: shows the workbook that Persephone opens with this board. It only reads, and never writes the file.
//
//   workbook.js       the file, and a sheet as columns and rows
//   summary.js        rows, or count and sum of the selection, at the bottom right
//   xlsx-aivision.js  the model for agents
//   i18n.js           texts
//
// CLAUDE.md says why things are as they are.

import { TabBar } from "./lib/ui-kit/advanced.js";
import { AVGrid } from "./lib/ui-kit/av-grid.js";
import { fillIcons, showProgress, startClearButtons, startTooltips } from "./lib/ui-kit/core.js";
import { t, translatePage } from "./i18n.js";
import { Summary } from "./summary.js";
import { sheetToGrid, Workbook } from "./workbook.js";
import { createAiVisionModel } from "./xlsx-aivision.js";

const persephone = window.persephone;

// From this size on, reading takes long enough to be noticed.
const SLOW_MIN_BYTES = 1024 * 1024;

translatePage();
fillIcons();
startTooltips();
startClearButtons();

const byName = (name) => document.querySelector(`[data-name="${name}"]`);
const fileNameElement = byName("file-name");
const search = byName("search");
const reloadButton = byName("reload");
const content = document.querySelector(".xl-content");
const message = byName("message");
const columnsPlace = document.querySelector(".xl-columns");
const bottom = document.querySelector(".xl-bottom");

let path = "";
/** @type {Workbook | null} */
let workbook = null;
/** @type {string | null} */
let activeSheet = null;
/** A new one for each sheet; null for an empty sheet and without a file. Don't keep it anywhere else. */
let grid = null;

const tabs = new TabBar({ label: t("sheets.label"), edge: "bottom", onChange: openSheet });
bottom.prepend(tabs.mount());
const summary = new Summary(byName("summary"));

// It gets functions and no values, because all of them change.
const model = createAiVisionModel({
    getGrid: () => grid,
    getWorkbook: () => workbook?.book ?? null,
    getActiveSheet: () => activeSheet,
    getFilePath: () => path || undefined,
    getFileName: () => (path ? fileNameOf(path) : undefined),
    ensureSheetParsed: (name) => workbook.sheet(name),
    showSheet,
    getSearchText: () => search.value,
    setSearchText: (text) => {
        search.value = text;
        grid?.setSearchString(text);
    },
    reload: load,
});

// ---- the sheet ----

// The numbers at the left. A status column is never focused, selected, copied, sorted or filtered.
const ROW_NUMBERS = {
    key: "__row",
    name: "",
    width: 64,
    align: "right",
    isStatusColumn: true,
    resizable: false,
    hideable: false,
    filterType: null,
    cellClass: "xl-row-number",
    render: (cell) => String(cell.row.__row),
};

/** The names of the sheets below the grid. One sheet needs no tab. */
function showTabs() {
    const items = workbook.names.map((name) => ({ value: name, label: name, name: `sheet-${name}` }));
    tabs.update({ items, value: activeSheet });
    tabs.root.hidden = items.length < 2;
}

/** The user has chosen a sheet; its tab is selected already. */
async function openSheet(name) {
    const opened = workbook;
    if (!opened.isRead(name)) {
        await whileCovered(async () => opened.sheet(name));
        if (workbook !== opened) return; // the file was read again meanwhile
    }
    showSheet(name);
}

/** Shows a sheet. The sort, the filters, the search and the selection belonged to the sheet before, so the grid is a new one. */
function showSheet(name) {
    removeGrid();
    activeSheet = name;
    showTabs();

    const { columns, rows } = sheetToGrid(workbook.sheet(name));
    search.disabled = rows.length === 0;
    if (rows.length === 0) {
        showMessage(t("state.sheetEmpty"));
    } else {
        hideMessage();
        grid = AVGrid.create(".xl-grid", {
            name: "excel-sheet",
            rows,
            columns: [ROW_NUMBERS, ...columns],
            getRowKey: (row) => String(row.__row),
            filterBar: true,
            onFocusChange: () => summary.update(grid),
            onVisibleRowsChange: () => summary.update(grid),
        });
        AVGrid.createColumnsButton(columnsPlace, { grid, name: "columns" });
    }
    summary.update(grid);
    model.sheetChanged();
}

function removeGrid() {
    grid?.dispose();
    grid = null;
    columnsPlace.replaceChildren();
    search.value = "";
    search.disabled = true;
    summary.update(null);
}

// ---- the file ----

async function load() {
    removeGrid();
    hideMessage();
    workbook = null;
    activeSheet = null;
    reloadButton.disabled = true;
    bottom.hidden = true;
    model.workbookChanged();

    try {
        path = (await persephone.getFilePath()) ?? "";
        if (!path) {
            fileNameElement.textContent = t("document.title");
            showMessage(t("state.noFile"), t("state.supportedTypes"));
            return;
        }
        fileNameElement.textContent = fileNameElement.title = fileNameOf(path);
        workbook = await readWorkbook();
        if (workbook.names.length === 0) {
            showMessage(t("state.noSheets"));
            return;
        }
        bottom.hidden = false;
        showSheet(workbook.names[0]);
        model.workbookChanged();
    } catch (error) {
        workbook = null;
        showMessage(t("state.openError"), error?.message ?? String(error), "danger");
    } finally {
        reloadButton.disabled = !path;
    }
}

async function readWorkbook() {
    const bytes = await persephone.readFile(path, { encoding: "binary" });
    const read = async () => new Workbook(bytes);
    return bytes.length < SLOW_MIN_BYTES ? read() : whileCovered(read);
}

const fileNameOf = (filePath) => filePath.split(/[\\/]/).pop() || filePath;

// ---- what stands in place of the grid ----

function showMessage(title, text, tone) {
    const strong = document.createElement("strong");
    strong.textContent = title;
    message.replaceChildren(strong, text ?? "");
    message.dataset.tone = tone ?? "";
    message.hidden = false;
}

function hideMessage() {
    message.hidden = true;
}

/** SheetJS stops the whole page while it reads, so the sheet is covered and painted before. */
function whileCovered(read) {
    const work = async () => {
        await new Promise((painted) => setTimeout(painted, 50));
        return read();
    };
    return showProgress(work, { text: t("state.loading"), over: content, delay: 0 });
}

// ---- start ----

search.addEventListener("input", () => grid?.setSearchString(search.value));
reloadButton.addEventListener("click", load);

// Before the first load, so that an agent sees the model also while the file is read.
model.register();
load();

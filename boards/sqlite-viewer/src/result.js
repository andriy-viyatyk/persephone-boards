// The result of a query in the grid, with what is said about it above, or a message in place of both.

import { AVGrid } from "../lib/ui-kit/av-grid.js";
import { byId } from "./elements.js";
import { formatNumber, t } from "./i18n.js";

/** The text that a value has on the screen. Search and filters go by it too. */
export const shownText = (value) => (value === null ? "NULL" : String(value));

// The place of a row in the result. It stays with the row when the user sorts, and a status column is never focused, copied, sorted or filtered.
const ROW_NUMBERS = {
    key: "__row",
    name: "",
    width: 64,
    align: "right",
    isStatusColumn: true,
    resizable: false,
    hideable: false,
    filterType: null,
    cellClass: "sv-row-number",
    render: (cell) => String(cell.row.__row),
};

let result = null;
/** A new one for each result; null without one, and for a statement that has no columns. Don't keep it anywhere else. */
let grid = null;

const search = byId("search");
search.addEventListener("input", () => grid?.setSearchString(search.value));

/** What is on the screen: { sql, table, columns, rows, rowCount, truncated, ms }, or null. */
export const shownResult = () => result;
export const shownGrid = () => grid;
export const searchText = () => search.value;

export function setSearchText(text) {
    search.value = text;
    grid?.setSearchString(text);
}

/** The sort, the filters, the search and the selection belonged to the result before, so the grid is a new one. */
export function showResult(newResult) {
    clearResult();
    result = newResult;
    hideMessage();
    byId("result-bar").hidden = false;
    search.parentElement.hidden = result.columns.length === 0;
    search.disabled = result.rows.length === 0;
    byId("cut").hidden = !result.truncated;
    byId("cut").title = byId("cut").lastElementChild.textContent = t("status.truncated", { count: formatNumber(result.rowCount) });
    if (result.columns.length === 0) {
        showMessage(t("state.noColumns"));
    } else {
        grid = AVGrid.create("#grid", {
            name: "sqlite-result",
            rows: result.rows.map((values, index) => Object.fromEntries([["__row", index + 1], ...values.map((value, at) => [`c${at}`, value])])),
            columns: [ROW_NUMBERS, ...result.columns.map(gridColumn)],
            getRowKey: (row) => String(row.__row),
            filterBar: true,
            onVisibleRowsChange: () => showCount(),
        });
        AVGrid.createColumnsButton("#columns", { grid, name: "columns" });
    }
    showCount();
}

export function clearResult() {
    grid?.dispose();
    grid = null;
    result = null;
    search.value = "";
    byId("columns").replaceChildren();
    byId("result-bar").hidden = true;
    byId("cut").hidden = true;
    search.parentElement.hidden = true;
}

/** The key is the place in the result, and the name only what is shown: `SELECT a.x, b.x` has two columns “x”. */
function gridColumn(name, index) {
    const key = `c${index}`;
    const isNumber = result.rows.every((values) => values[index] === null || typeof values[index] === "number") && result.rows.some((values) => values[index] !== null);
    return {
        key,
        name,
        dataType: isNumber ? "number" : undefined,
        align: isNumber ? "right" : "left",
        formatValue: (column, row) => shownText(row[key]),
        copyValue: (cell) => cell.value ?? "", // in a spreadsheet the word NULL would be a text
        cellClass: (cell) => (cell.value === null ? "sv-null" : undefined),
    };
}

export function showCount() {
    if (!result) {
        byId("result-bar").hidden = true;
        return;
    }
    const shown = grid?.getState().rowCount ?? result.rowCount;
    const count = formatNumber(result.rowCount);
    showStatus(t("status.rows", { count: result.rowCount, countLabel: shown === result.rowCount ? count : `${formatNumber(shown)} / ${count}`, msLabel: formatNumber(result.ms) }));
}

export function showStatus(text) {
    byId("result-bar").hidden = false;
    byId("status").textContent = byId("status").title = text;
}

/** In place of the grid. */
export function showMessage(title, { text = "", tone = "", isBusy = false, canOpen = false } = {}) {
    byId("message").hidden = false;
    byId("message").dataset.tone = tone;
    byId("message-busy").hidden = !isBusy;
    byId("message-title").textContent = title;
    byId("message-text").textContent = text;
    byId("message-open").hidden = !canOpen;
}

export function hideMessage() {
    byId("message").hidden = true;
}

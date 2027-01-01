// The text at the right of the bottom bar: how many rows are shown, or what is in the selected cells.

import { locale, t } from "./i18n.js";

const WAIT_MS = 80; // not on every step while the user drags a selection

export class Summary {
    constructor(element) {
        this.element = element;
        this.timer = 0;
    }

    /** Shows it for this grid soon, or nothing when there is none. */
    update(grid) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            const text = grid && !grid.isDisposed ? (textOfSelection(grid) ?? textOfRows(grid)) : "";
            this.element.textContent = text;
            this.element.title = text;
        }, WAIT_MS);
    }
}

function textOfRows(grid) {
    const { rowCount, sourceRowCount } = grid.getState();
    const all = format(sourceRowCount);
    return rowCount === sourceRowCount ? t("summary.rows", { count: all }) : t("summary.rowsOf", { shown: format(rowCount), count: all });
}

/** Count, sum and average as in Excel; undefined for a single cell. */
function textOfSelection(grid) {
    const selection = grid.getSelection();
    if (!selection) return undefined;
    const keys = selection.columns.filter((column) => !column.isStatusColumn).map((column) => column.key);
    if (keys.length * selection.rows.length < 2) return undefined;

    let count = 0;
    let numbers = 0;
    let sum = 0;
    for (const row of selection.rows) {
        for (const key of keys) {
            const value = row[key];
            if (value == null) continue;
            count++;
            if (typeof value !== "number") continue;
            numbers++;
            sum += value;
        }
    }
    const parts = [t("summary.count", { count: format(count) })];
    if (numbers) parts.push(t("summary.sum", { sum: format(sum) }), t("summary.average", { average: format(sum / numbers) }));
    return parts.join("   ");
}

function format(number) {
    const isSmall = Math.abs(number) < 1;
    return number.toLocaleString(locale, isSmall ? { maximumSignificantDigits: 4 } : { maximumFractionDigits: 4 });
}

// The workbook: reads the bytes with SheetJS, and turns a worksheet into the columns and rows of the grid.

/* global XLSX */

// Measured on a workbook of 20.5 MB with 124,000 rows and 27 columns; see "Load performance" in CLAUDE.md.
//   dense        cells are in ws["!data"][row][column]: 1.6 s faster to read, and far faster to walk through.
//   cellFormula  off: nothing here shows a formula, and reading them costs 0.75 s.
//   cellDates    on: a date is a real Date, so a column of dates sorts by day and not by its text.
//   cellText     stays on, which is the default: it makes cell.w, Excel's own text, which the board shows.
const READ_OPTIONS = { type: "array", cellDates: true, cellFormula: false, dense: true };

// From this size on, a sheet is read when it is first needed. Every read pays again for unzipping the whole file, about
// 1 s for 20 MB and 10 ms for a small one: good for a large file, of which one rarely opens every sheet, and bad for a small one.
const LAZY_MIN_BYTES = 4 * 1024 * 1024;

export class Workbook {
    /** @param {Uint8Array} bytes */
    constructor(bytes) {
        const isLazy = bytes.length >= LAZY_MIN_BYTES;
        /** The workbook of SheetJS. `Sheets[name]` is missing while a sheet isn't read yet. */
        this.book = XLSX.read(bytes, isLazy ? { ...READ_OPTIONS, sheets: 0 } : READ_OPTIONS);
        this.bytes = isLazy ? bytes : null;
    }

    get names() {
        return this.book.SheetNames ?? [];
    }

    isRead(name) {
        return Boolean(this.book.Sheets[name]) || !this.bytes;
    }

    /** The worksheet, read now when it wasn't before. */
    sheet(name) {
        const index = this.names.indexOf(name);
        if (!this.isRead(name) && index >= 0) {
            this.book.Sheets[name] = XLSX.read(this.bytes, { ...READ_OPTIONS, sheets: index }).Sheets[name];
        }
        return this.book.Sheets[name];
    }
}

/**
 * Columns and rows of the used range of a worksheet, as Excel shows them: the letters are the names of the columns, and row 1 is a
 * row like all others, because nobody knows whether a sheet has a header.
 *
 * Each cell is stored twice: its value, such as 19.5 or a Date, under the key of the column ("c3"), and Excel's text, such as
 * "$19.50", under "d3". `formatValue` gives the text, so one sees, searches, filters and copies what Excel shows, while the grid
 * sorts by the value.
 */
export function sheetToGrid(ws) {
    const ref = ws?.["!ref"];
    if (!ref) return { columns: [], rows: [] };

    const range = XLSX.utils.decode_range(ref);
    const columns = [];
    const dates = []; // of each column: how many of its cells are dates, and how many are numbers
    const numbers = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
        const textKey = "d" + c;
        columns.push({ key: "c" + c, name: XLSX.utils.encode_col(c), formatValue: (column, row) => row[textKey] ?? "" });
        dates.push(0);
        numbers.push(0);
    }

    const data = ws["!data"] ?? [];
    const rows = [];
    for (let r = range.s.r; r <= range.e.r; r++) {
        const row = { __row: r + 1 };
        rows.push(row);
        const cells = data[r];
        if (!cells) continue;
        for (let c = range.s.c; c <= range.e.c; c++) {
            const cell = cells[c];
            if (cell?.v == null) continue;
            const isDate = cell.v instanceof Date;
            row["c" + c] = isDate ? asLocalTime(cell.v) : cell.v;
            row["d" + c] = cell.w ?? String(cell.v);
            if (isDate) dates[c - range.s.c]++;
            else if (typeof cell.v === "number") numbers[c - range.s.c]++;
        }
    }

    // So that the filter of a column offers a range. That of a column of dates opens with a calendar; the list is one click away.
    columns.forEach((column, i) => {
        if (numbers[i] > dates[i]) column.dataType = "number";
        else if (dates[i]) column.filterType = "date";
    });
    return { columns, rows };
}

/**
 * The same day and time in the time zone of the user. A date in Excel has no time zone, and SheetJS gives it in UTC. The filter of the
 * grid asks for the local day, which west of Greenwich would be the day before.
 */
function asLocalTime(date) {
    return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), date.getUTCMilliseconds());
}

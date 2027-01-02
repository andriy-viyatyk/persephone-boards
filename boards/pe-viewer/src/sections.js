// The sections in a grid, with the bar that shows which ones are compressed or encrypted.

import { AVGrid } from "../lib/ui-kit/av-grid.js";
import { element, entropyMeter } from "./elements.js";
import { formatNumber, hex } from "./format.js";
import { t } from "./i18n.js";

const number = (key, name, width, format) => ({ key, name, width, dataType: "number", align: "right", formatValue: (column, row) => format(row[key]) });
const address = (number) => hex(number, 8);

export function showSections({ sections }) {
    const content = element("div", "pe-grid");
    const grid = AVGrid.create(content, {
        name: "sections",
        rows: sections.map((section, id) => ({ ...section, id, access: accessOf(section.flags) })),
        columns: [
            { key: "name", name: t("field.name"), width: 110, cellClass: "pe-strong" },
            // These four are the names of the PE format, as in the headers.
            number("virtualAddress", "Virtual address", 145, address),
            number("virtualSize", "Virtual size", 125, formatNumber),
            number("pointerToRawData", "Raw address", 120, address),
            number("sizeOfRawData", "Raw size", 110, formatNumber),
            { key: "access", name: t("field.access"), width: 100, cellClass: "pe-code", render: ({ row, highlight }) => {
                const text = element("span", "pk-grid-cell-text");
                text.innerHTML = highlight(row.access);
                text.title = row.flags.join(", ");
                return text;
            } },
            { key: "entropy", name: t("field.entropy"), width: "100%", dataType: "number", align: "left", formatValue: (column, row) => row.entropy.toFixed(2), render: ({ row }) => entropyMeter(row.entropy) },
        ],
        rowHeight: 28,
        disableFiltering: true,
    });
    return { content, dispose: () => grid.dispose() };
}

const accessOf = (flags) => [["READ", "R"], ["WRITE", "W"], ["EXECUTE", "X"]].map(([flag, letter]) => (flags.includes(flag) ? letter : "-")).join("");

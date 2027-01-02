// The functions that a library offers, in a grid with a search.

import { AVGrid } from "../lib/ui-kit/av-grid.js";
import { element, searchField } from "./elements.js";
import { hex } from "./format.js";
import { t } from "./i18n.js";

export function showExports({ exports: { functions } }) {
    const box = element("div", "pe-grid");
    const nothing = element("p", "pe-nothing", t("kit.nothingFound"));
    nothing.hidden = true;
    const { input, field } = searchField();
    const grid = AVGrid.create(box, {
        name: "exports",
        rows: functions.map((entry, id) => ({ ...entry, id })),
        columns: [
            { key: "ordinal", name: t("field.ordinal"), width: 100, dataType: "number", align: "right", formatValue: (column, row) => String(row.ordinal) },
            { key: "name", name: t("field.name"), width: "100%", render: ({ row, highlight }) => `<span class="pk-grid-cell-text ${row.name ? "" : "pe-muted"}">${highlight(row.name || t("exports.noName"))}</span>` },
            { key: "rva", name: "RVA", width: 110, dataType: "number", align: "right", formatValue: (column, row) => hex(row.rva, 8) },
            ...(functions.some(({ forwarder }) => forwarder) ? [{ key: "forwarder", name: t("field.forwardedTo"), width: 300 }] : []),
        ],
        disableFiltering: true,
        onVisibleRowsChange: () => (nothing.hidden = grid.getVisibleRows().length > 0),
    });
    input.addEventListener("input", () => grid.update({ searchString: input.value }));
    return { content: element("div", "pe-filled", box, nothing), tools: [field], dispose: () => grid.dispose() };
}

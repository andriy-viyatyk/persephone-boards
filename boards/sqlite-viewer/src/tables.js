// Tables and views with their number of rows. What is shown comes from the state that all frames of the board share.

import { List } from "../lib/ui-kit/core.js";
import { byId } from "./elements.js";
import { formatNumber, t } from "./i18n.js";

const MANY = 15; // from so many on there is a search
const KINDS = [
    { type: "table", label: "tables.kind" },
    { type: "view", label: "views.kind" },
];

const { state } = window.persephone;

/** Also a click on the selected table runs its query again. */
class TableList extends List {
    pick(index, event) {
        super.pick(index, event);
        if (event.detail < 2) runQueryOf(this.shown[index]); // not again for the second click of a double click
    }

    enter(index) {
        super.pick(index);
        runQueryOf(this.shown[index]);
    }

    openItem() {}
}

const find = byId("find");
const list = new TableList({ label: t("tables.title"), search: find.querySelector("input"), loading: true });
byId("tables").append(list.mount());

let shownDb;

function show({ db, selected = null }) {
    if (db === undefined) return; // the board has only just started
    if (JSON.stringify(db) !== shownDb) {
        find.hidden = (db?.tables?.length ?? 0) < MANY;
        list.update({ items: itemsOf(db?.tables ?? []), loading: Boolean(db && !db.tables), empty: t(db ? "state.noTables" : "tables.empty") });
        shownDb = JSON.stringify(db);
    }
    list.update({ value: selected });
}

function itemsOf(tables) {
    if (!tables.some(({ type }) => type === "view")) return tables.map(itemOf); // “Tables” is the title of the panel already
    return KINDS.flatMap(({ type, label }) => {
        const items = tables.filter((table) => table.type === type);
        if (items.length === 0) return [];
        return [{ value: `\n${type}`, label: `${t(label)} (${formatNumber(items.length)})`, section: true }, ...items.map(itemOf)];
    });
}

const itemOf = ({ name, rows, columns }) => ({
    value: name,
    label: name,
    name,
    trailing: rows === null ? "—" : formatNumber(rows),
    tooltip: columns ? `${name}\n${columns.join(", ")}` : undefined,
});

/** Another number each time, also after a reload, so that the board hears of the same table twice. */
let lastSeq = Date.now();
const runQueryOf = ({ name }) => state.merge({ run: { name, seq: ++lastSeq } });

// At the end of the file: the state may come while `get` is waited for, and `show` needs everything above.
state.onChange(show);
show(await state.get());

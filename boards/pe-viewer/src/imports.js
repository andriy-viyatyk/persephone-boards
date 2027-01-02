// The libraries that a program needs, and the functions it calls in them, in a tree with a search.

import { icon, Tree } from "../lib/ui-kit/core.js";
import { copyText, element, searchField } from "./elements.js";
import { formatNumber } from "./format.js";
import { t } from "./i18n.js";

/** A click on a library opens and closes it: only a function can be selected. As in “Extending” of the kit's documentation. */
class LibraryTree extends Tree {
    pick(index, event) {
        const item = this.shown[index];
        if (!this.isBranch(item)) super.pick(index, event);
        else if (event.detail < 2) super.openItem(item); // not again for the second click of a double click
    }

    enter(index, event) {
        const item = this.shown[index];
        if (this.isBranch(item)) super.openItem(item);
        else super.enter(index, event);
    }

    openItem(item) {
        if (!this.isBranch(item)) super.openItem(item);
    }
}

export function showImports({ imports }) {
    const { input, field } = searchField();
    const tree = new LibraryTree({
        label: t("tab.imports"),
        items: imports.map(libraryItem).sort((a, b) => a.label.localeCompare(b.label)),
        search: input,
        compact: true,
        menu: (item) => (item ? [{ name: "copy", label: t("action.copy"), icon: "copy", hotKey: "Ctrl+C", onClick: () => copyText(item.label) }] : []),
    });
    const content = element("div", "pe-tree", tree.mount());
    content.addEventListener("copy", (event) => {
        const text = tree.keyItem?.label ?? labelOf(imports, tree.value); // where the arrow keys have gone, or what was clicked
        if (!text) return;
        event.clipboardData.setData("text/plain", text);
        event.preventDefault();
    });
    const functions = imports.reduce((sum, library) => sum + library.functions.length, 0);
    return {
        content,
        tools: [field, treeButton("tree-expanded", "action.openAll", () => tree.expandAll()), treeButton("tree-collapsed", "action.closeAll", () => tree.collapseAll())],
        summary: t("note.imports", { libraries: formatNumber(imports.length), symbols: formatNumber(functions) }),
        dispose: () => tree.dispose(),
    };
}

const libraryItem = ({ dll, functions, isDelayed }, index) => ({
    value: String(index),
    label: dll,
    trailing: () => element("span", "pe-trailing", ...(isDelayed ? [t("imports.delayed"), " · "] : []), formatNumber(functions.length)),
    items: functions.map((entry, at) => ({
        value: `${index}.${at}`,
        label: functionLabel(entry),
        trailing: entry.name && entry.ordinal !== undefined ? `${t("field.ordinal")} ${entry.ordinal}` : undefined,
    })),
});

const functionLabel = ({ name, ordinal }) => name || `${t("field.ordinal")} ${ordinal}`;

function labelOf(imports, value) {
    const [library, at] = String(value ?? "").split(".");
    const entry = imports[library]?.functions[at];
    return entry && functionLabel(entry);
}

function treeButton(name, key, onClick) {
    const button = element("button", "pk-icon-button", icon(name));
    button.type = "button";
    button.title = t(key);
    button.setAttribute("aria-label", button.title);
    button.dataset.name = name;
    button.addEventListener("click", onClick);
    return button;
}

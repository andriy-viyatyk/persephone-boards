// The model as a tree. Its branches are descriptors: one is read when its branch is opened.

import { Tree } from "../lib/ui-kit/core.js";
import { byId, signOf } from "./elements.js";
import { t } from "./i18n.js";
import { describe, errorText, hostName, isPlainValue, knownDescriptor, placesIn, refreshDescriptors, ROOT, rootPlace } from "./model.js";

/** What goes on with a branch: "loading", or { error }. */
const states = new Map();
let onSelect = () => {};

const tree = new Tree({
    label: t("tree.aria"),
    compact: true,
    scrollbar: "always",
    expanded: [ROOT],
    loadItems: (branch) => void load(branch.value),
    onChange: (path, item) => onSelect(item.place),
});
tree.root.dataset.name = "model";
byId("tree").append(tree.mount());

export const onSelectPlace = (listener) => (onSelect = listener);

function itemOf(place) {
    const { path, label, kind, summary, restricted, member } = place;
    const isNode = kind === "node";
    const descriptor = isNode ? knownDescriptor(path) : undefined;
    const state = states.get(path);
    const caution = member?.caution && kind !== "node" ? t("member.caution", { caution: member.caution }) : "";
    return {
        place,
        value: path,
        label: label || t("path.root", { host: hostName() }),
        name: path || "root",
        icon: signOf(kind),
        hasItems: isNode,
        items: descriptor ? placesIn(descriptor, path).map(itemOf) : undefined,
        loading: state === "loading",
        error: state?.error,
        trailing: restricted ? t("member.restricted") : undefined,
        tooltip: [summary, restricted, caution].filter(Boolean).join("\n") || undefined,
    };
}

const show = (more = {}) => tree.update({ items: [itemOf(rootPlace())], ...more });

async function load(path) {
    if (states.get(path) === "loading") return;
    states.set(path, "loading");
    show();
    try {
        await describe(path);
        states.delete(path);
    } catch (error) {
        states.set(path, { error: errorText(error) });
    }
    show();
}

/** Shows a place as the selected one. `nodes` are those on the way to it, whose descriptors are there already. */
export function selectInTree(path, nodes = []) {
    const expanded = nodes.length ? [...new Set([...tree.expanded, ...nodes])] : tree.expanded;
    show({ value: path, expanded });
}

/** A child turned out to have only a value, or a descriptor has come from somewhere else. */
export const redrawTree = () => show();

export async function refreshTree() {
    await refreshDescriptors(tree.expanded);
    states.clear();
    show();
}

export const collapseTree = () => tree.update({ expanded: [ROOT] });
export const focusTree = () => tree.focus();
export { isPlainValue };

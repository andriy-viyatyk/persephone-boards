// The ways to browse the catalog, as one tree: all tracks, smart playlists, folders, categories, tags, artists, decades.

import { Tree } from "../lib/ui-kit/core.js";
import { t } from "./i18n.js";

/** What a dragged track can be dropped on. */
const DROP_KINDS = new Set(["folder", "category", "tag", "artist"]);
const SECTION_ICONS = { smart: "star", folder: "folder", category: "bookmark", tag: "tag", artist: "transcript", decade: "calendar" };

/** What the tree calls a list, for `filter` of the catalog view. */
export const valueOf = ({ kind, value }) => (kind === "all" || kind === "search" ? kind : `${kind}:${kind === "folder" ? folderKey(value) : value}`);
export const sectionValue = (id) => `section:${id}`;
const folderKey = (path) => window.AudioCatalog.normalizedHref(path);

/** Items with an `entry` are lists of tracks: a click shows the list, also when it is the selected one. The others only hold them. */
class CatalogTree extends Tree {
    pick(index, event) {
        const item = this.shown[index];
        if (item.entry) {
            super.pick(index, event);
            this.props.onShow(item.entry);
        } else if (event.detail < 2) super.openItem(item); // not again for the second click of a double click
    }

    enter(index, event) {
        const item = this.shown[index];
        if (item.entry) this.pick(index, event);
        else super.openItem(item);
    }

    showItem(row, item) {
        super.showItem(row, item);
        row.classList.toggle("ap-not-set", item.entry?.kind === "missing");
    }
}

export function createCatalogTree({ search, onShow, onDropTrack, onExpandedChange }) {
    return new CatalogTree({
        label: t("catalog.filter"),
        compact: true,
        search,
        onShow,
        onExpandedChange,
        canDrop: ({ item, target, place, event }) => {
            const kind = target?.entry?.kind;
            if (!item?.track || place !== "inside" || !DROP_KINDS.has(kind)) return false;
            event.dataTransfer.dropEffect = kind === "folder" ? "move" : "copy";
            return true;
        },
        onDrop: ({ item, target }) => onDropTrack(item.track, target.entry),
    });
}

// ---- items ----

const entryItem = (kind, value, label, count, more = {}) => ({ value: valueOf({ kind, value }), name: valueOf({ kind, value }), label, trailing: String(count), entry: { kind, value }, ...more });

/** Entries in the order of a tree, each with its depth, as items in each other. */
function nest(entries, itemOf) {
    const top = [];
    const path = [{ items: top }];
    for (const entry of entries) {
        const item = itemOf(entry);
        path.length = entry.depth + 1;
        (path[entry.depth].items ??= []).push(item);
        path.push(item);
    }
    return top;
}

function countTracks(tracks) {
    const counts = new Map();
    const add = (key) => counts.set(key, (counts.get(key) || 0) + 1);
    for (const track of tracks) {
        if (track.artist) add(`artist:${track.artist}`);
        if (Number.isInteger(track.year)) add(`decade:${Math.floor(track.year / 10) * 10}`);
        for (const tag of new Set(track.tags || [])) add(`tag:${tag}`);
        const parts = String(track.category || "").split("/").filter(Boolean);
        parts.forEach((_, index) => add(`category:${parts.slice(0, index + 1).join("/")}`));
    }
    return (kind, value) => counts.get(`${kind}:${value}`) || 0;
}

/** `found`: the search of the toolbar and how many tracks it has found, or null. */
export function catalogItems(catalog, tracks, found) {
    const { folderTree, missing } = window.AudioCatalogSearch;
    const countOf = countTracks(tracks);
    const distinct = (values) => [...new Set(values)];
    const byName = (one, other) => one.localeCompare(other, undefined, { numeric: true });
    const folders = folderTree(tracks);
    const categories = window.AudioCatalog.categoryPaths(catalog).map((path) => ({ path, depth: path.split("/").length - 1 }));
    const tags = distinct(tracks.flatMap((track) => track.tags || [])).sort(byName);
    const artists = distinct(tracks.map((track) => track.artist).filter(Boolean)).sort(byName);
    const decades = distinct(tracks.filter((track) => Number.isInteger(track.year)).map((track) => Math.floor(track.year / 10) * 10)).sort((a, b) => b - a);

    const sections = [
        ["smart", t("playlist.smart.heading"), 0, window.AudioSmartPlaylists.definitions.map(({ id, key }) => entryItem("playlist", `smart:${id}`, t(key), window.AudioPlaylistQueues.smart(tracks, id).length))],
        ["folder", t("catalog.filter.folder"), folders.length, nest(folders, (folder) => entryItem("folder", folder.value, folder.label, folder.count, { tooltip: folder.value }))],
        ["category", t("catalog.filter.category"), categories.length, nest(categories, ({ path }) => entryItem("category", path, path.split("/").pop(), countOf("category", path)))],
        ["tag", t("catalog.filter.tag"), tags.length, tags.map((tag) => entryItem("tag", tag, tag, countOf("tag", tag)))],
        ["artist", t("catalog.filter.artist"), artists.length, artists.map((artist) => entryItem("artist", artist, artist, countOf("artist", artist)))],
        ["decade", t("catalog.filter.decade"), decades.length, decades.map((decade) => entryItem("decade", decade, String(decade), countOf("decade", decade)))],
    ];
    const items = [entryItem("all", "all", t("catalog.all"), tracks.length, { icon: "view-list" })];
    // A search has an entry of its own, so that its list can be opened again after it was closed.
    if (found) items.push(entryItem("search", found.query, found.query, found.count, { icon: "search" }));
    for (const [id, label, count, entries] of sections) {
        // The tracks without this value come first, when there are any.
        const withoutValue = id === "smart" ? 0 : tracks.filter((track) => missing(track, id)).length;
        if (withoutValue) entries.unshift(entryItem("missing", id, t("catalog.notSet"), withoutValue));
        if (!entries.length || (id === "smart" && !tracks.length)) continue;
        items.push({ value: sectionValue(id), name: `section-${id}`, label, icon: SECTION_ICONS[id], trailing: count ? String(count) : undefined, items: entries });
    }
    return items;
}

/** What is open in a catalog that is seen for the first time: the folders, and the first level of them. */
export function startExpanded(items) {
    const folders = items.find((item) => item.value === sectionValue("folder"));
    return folders ? [folders.value, ...folders.items.filter((item) => item.items).map((item) => item.value)] : [];
}

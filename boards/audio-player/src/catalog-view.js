// What is shown of the catalog: the tree at the left, the list over the visualizer, and the controls of the playing track.
//
// The list that is shown and the queue that plays are two things: only starting a track from a list makes it the queue.

import { ask } from "../lib/ui-kit/core.js";
import { catalogItems, createCatalogTree, startExpanded, valueOf } from "./catalog-tree.js";
import { createDrop } from "./drop.js";
import { byId, element, fileName, hrefKey, titleOf } from "./elements.js";
import { t } from "./i18n.js";
import { createRating } from "./rating.js";
import { openTrackDialog } from "./track-dialog.js";
import { createTrackList } from "./track-list.js";

const P = window.persephone;
const ALL = { kind: "all", value: "all" };
/** Kinds of a queue that the tree has an entry for. Queues of an agent and imported playlists have none. */
const TREE_KINDS = ["all", "search", "folder", "category", "tag", "artist", "year", "decade", "missing"];

/** `playTrack(track)` starts one of the playing queue. `onShowList()`: the list has to be seen now. */
export function createCatalogView({ store, queue, prefs, updatePrefs, isLight, playTrack, onStatus, onShowList, onQueueChange }) {
    let filter = ALL;
    let searchText = ""; // of the toolbar; it covers the whole catalog, whatever is selected in the tree
    let shown = null; // the list: { items, meta }
    let pendingPlaying = null; // the list that an earlier page has played, until it is there again
    let savedPlaying;
    let hasExpanded = false;
    let shownCatalogName = null;
    let shownCount = null;

    const player = () => window.AudioPlayerInstance;
    const validTracks = () => (store.document?.links || []).filter(window.AudioCatalog.validLink);
    const isSameList = (one, other) => Boolean(one && other && one.kind === other.kind && one.sourcePath === other.sourcePath);
    const canShow = (list) => TREE_KINDS.includes(list.kind) || (list.kind === "playlist" && String(list.sourcePath).startsWith("smart:"));

    const drop = createDrop({ store, queue, onStatus, onChange: () => render() });
    const search = byId("catalog-nav-filter");
    const tree = isLight ? null : createCatalogTree({
        search,
        onShow: (entry) => {
            if (entry.kind !== "search") {
                filter = entry;
                setSearchText("");
                render({ isOtherList: true });
            }
            onShowList();
        },
        onDropTrack: (track, entry) => void drop(track, entry),
        onExpandedChange: (catalogExpanded) => void updatePrefs({ catalogExpanded }),
    });
    const tracks = isLight ? null : createTrackList({ onPlay: play, onEdit: editTrack, onRate: (track, rating) => void edit(track, { rating }), menu: menuOf });
    if (!isLight) {
        byId("catalog-nav-list").append(tree.mount());
        byId("catalog-list").append(tracks.list.mount());
        byId("catalog-collapse").addEventListener("click", () => {
            tree.collapseAll();
            void updatePrefs({ catalogExpanded: tree.expanded });
        });
        byId("catalog-playing").addEventListener("click", showPlaying);
        byId("catalog-overlay-locate").addEventListener("click", () => tracks.list.scrollTo(playingIn(shown.items).id, "center"));
    }
    byId("add-current").addEventListener("click", () => editTrack(currentCatalogTrack()));

    /** The search box is Persephone's toolbar input; keep it in step when the board clears or restores it. */
    function setSearchText(value) {
        if (searchText === value) return;
        searchText = value;
        P.toolbar.update([{ id: "search", value }]);
    }

    // ---- draw ----

    /** What the tree or the search has chosen: { items, meta }. */
    function chosenList(all) {
        const query = searchText.trim();
        if (query) return { items: window.AudioCatalogSearch.select(all, query, ALL), meta: { kind: "search", sourcePath: query, label: t("catalog.searchLabel", { query }) } };
        const { kind, value } = filter;
        if (kind === "playlist" && value.startsWith("smart:")) {
            const id = value.slice("smart:".length);
            const known = window.AudioSmartPlaylists.definitions.find((one) => one.id === id);
            return { items: known ? window.AudioPlaylistQueues.smart(all, id) : [], meta: { kind, sourcePath: value, label: known ? t(known.key) : "" } };
        }
        const label = kind === "all" ? t("catalog.all")
            : kind === "missing" ? t("catalog.filterLabel", { filter: t(`catalog.filter.${value}`), value: t("catalog.notSet") })
            : t("catalog.filterLabel", { filter: t(`catalog.filter.${kind}`), value });
        return { items: window.AudioCatalogSearch.select(all, "", filter), meta: { kind, sourcePath: value || kind, label } };
    }

    function render({ isOtherList = false, reveal = false } = {}) {
        if (isLight) return renderCurrent();
        const all = validTracks();
        const query = searchText.trim();
        shown = chosenList(all);

        const treeItems = catalogItems(store.document, all, query ? { query, count: shown.items.length } : null);
        const value = query ? "search" : valueOf(filter);
        // What was open is given back once, with the first catalog; after that the tree knows it.
        if (store.document && !hasExpanded) {
            hasExpanded = true;
            tree.update({ items: treeItems, value, expanded: Array.isArray(prefs().catalogExpanded) ? prefs().catalogExpanded : startExpanded(treeItems) });
        } else tree.update({ items: treeItems, value });
        if (reveal) tree.scrollTo(value);

        // The list that plays is brought up to date in its place; another one doesn't replace it.
        const playing = queue.queues.catalog;
        if (!playing || isSameList(playing, shown.meta)) queue.setCatalog(shown.items, shown.meta, { preserve: Boolean(playing) });
        // A list saved by an earlier page becomes the playing queue again, at the track that was playing.
        if (pendingPlaying && isSameList(queue.queues.catalog, shown.meta)) {
            const index = queue.queues.catalog.items.findIndex((item) => hrefKey(item.href) === hrefKey(pendingPlaying.href));
            if (index >= 0) queue.queues.catalog.index = index;
            pendingPlaying = null;
            queue.setMode("catalog");
        }
        renderPlaying();
        player()?.refreshNext?.();
        onQueueChange();

        const playingTrack = playingIn(shown.items);
        tracks.list.update({ items: shown.items.map((track) => tracks.itemOf(track, track === playingTrack)), empty: t(store.document ? "catalog.noResults" : "catalog.empty") });
        // Drawn again, the list stays where the user has scrolled it; only another list begins at the top.
        if (isOtherList && shown.items.length) tracks.list.scrollTo(shown.items[0].id, "top");
        byId("catalog-overlay-title").textContent = shown.meta.label;
        byId("catalog-overlay-locate").hidden = !playingTrack;
        showInHost();
        renderCurrent();
    }

    /** After a reload the player has no track yet; the queue still knows which one it will resume. */
    function playingIn(items) {
        const href = (player()?.current || queue.current)?.href;
        return href ? items.find((track) => hrefKey(track.href) === hrefKey(href)) : undefined;
    }

    /** The button with the name of the catalog and the number of tracks are in Persephone's toolbar and status bar. */
    function showInHost() {
        const name = store.document ? fileName(store.path) : "";
        if (name !== shownCatalogName) {
            shownCatalogName = name;
            P.toolbar.update([{ id: "catalog", label: name || t("catalog.none"), title: name ? store.path : t("catalog.title") }]);
        }
        if (shown.items.length !== shownCount) {
            shownCount = shown.items.length;
            P.statusBar.update("count", { text: t("playlist.trackCount", { count: shownCount }) });
        }
    }

    /** At the bottom of the tree: the list that plays. A click opens it again. */
    function renderPlaying() {
        if (isLight) return;
        const list = queue.mode === "catalog" ? queue.queues.catalog : null;
        const button = byId("catalog-playing");
        button.hidden = !list?.items.length;
        if (button.hidden) return;
        // Of a folder the name is enough; its path would be cut off where it begins to say something.
        byId("catalog-playing-label").textContent = list.kind === "folder" ? t("catalog.filterLabel", { filter: t("catalog.filter.folder"), value: fileName(list.sourcePath) }) : list.label;
        byId("catalog-playing-count").textContent = String(list.items.length);
        button.title = list.label;
        button.disabled = !canShow(list);
        // Remembered in the board's storage, so a new Audio Player page can restore it.
        const saved = button.disabled ? null : { kind: list.kind, sourcePath: list.sourcePath, label: list.label, href: list.items[list.index]?.href || "" };
        if (JSON.stringify(saved) === savedPlaying) return;
        savedPlaying = JSON.stringify(saved);
        void updatePrefs({ playingList: saved });
    }

    // ---- the playing track ----

    function currentCatalogTrack() {
        const current = player()?.current;
        return current ? validTracks().find((track) => hrefKey(track.href) === hrefKey(current.href)) || null : null;
    }

    /** Beside its name: a pencil when it is in the catalog, and + when it isn't. Then its rating, and all tags with its own ones on. */
    function renderCurrent() {
        const track = currentCatalogTrack();
        const add = byId("add-current");
        add.hidden = !player()?.current || !store.document;
        add.dataset.state = track ? "edit" : "add";
        add.title = t(track ? "catalog.editTrack" : "catalog.addCurrent");
        add.setAttribute("aria-label", add.title);

        const rating = byId("track-chip-rating");
        rating.hidden = !track;
        rating.replaceChildren(...(track ? [createRating({ value: track.rating, compact: true, className: "chip-rating", onRate: (value) => void edit(track, { rating: value }) }).root] : []));

        const allTags = track ? [...new Set(validTracks().flatMap((link) => link.tags || []))].sort((a, b) => a.localeCompare(b)) : [];
        const list = byId("track-tag-list");
        list.hidden = !allTags.length;
        list.replaceChildren(...allTags.map((tag) => {
            const isOn = (track.tags || []).includes(tag);
            const button = element("button", `track-tag${isOn ? " on" : ""}`, tag);
            button.type = "button";
            button.title = tag;
            button.setAttribute("aria-pressed", String(isOn));
            button.addEventListener("click", () => void edit(track, { tags: isOn ? track.tags.filter((other) => other !== tag) : [...(track.tags || []), tag] }));
            return button;
        }));
    }

    // ---- what the user does with a track ----

    function play(track) {
        if (!isSameList(queue.queues.catalog, shown.meta)) queue.setCatalog(shown.items, shown.meta);
        if (queue.mode !== "catalog") queue.setMode("catalog");
        renderPlaying();
        const item = queue.select(queue.queue.items.findIndex((one) => one.id === track.id));
        if (item) playTrack(item);
    }

    /** The player has a copy of the track, which has to know the change too. */
    function takeOver(id) {
        const updated = store.document?.links.find((link) => link.id === id);
        if (updated) player()?.updateCurrent?.(updated);
        render();
    }

    async function edit(track, patch) {
        try {
            if (await store.edit(track.id, patch)) takeOver(track.id);
            else onStatus("catalog.readOnly");
        } catch (error) {
            onStatus("catalog.writeError", error);
        }
    }

    function editTrack(track) {
        openTrackDialog({
            store,
            track: track || undefined,
            current: player()?.current,
            onSaved: (saved) => {
                if (track && saved) takeOver(saved.id);
                else render();
                onStatus("catalog.saved");
            },
        });
    }

    function menuOf(track) {
        const rating = Math.round(Number(track.rating) || 0);
        return [
            { label: t("catalog.editTrack"), icon: "edit", name: "edit-track", onClick: () => editTrack(track) },
            {
                label: t("metadata.rating"),
                icon: "star",
                items: [5, 4, 3, 2, 1, 0].map((stars) => ({ label: "★".repeat(stars) + "☆".repeat(5 - stars), selected: stars === rating, onClick: () => void edit(track, { rating: stars }) })),
            },
            { label: t("catalog.removeTrack"), icon: "remove", name: "remove-track", startGroup: true, onClick: () => void removeTrack(track) },
            { label: t("catalog.deleteTrack"), icon: "delete", name: "delete-track", danger: true, hidden: typeof P.trashFile !== "function", onClick: () => void deleteTrack(track) },
        ];
    }

    async function removeTrack(track, done = "catalog.removed") {
        try {
            if (!(await store.removeTrack(track.id))) return onStatus("catalog.readOnly");
            render();
            onStatus(done, { title: titleOf(track) });
        } catch (error) {
            onStatus("catalog.writeError", error);
        }
    }

    async function deleteTrack(track) {
        const text = `${t("catalog.deleteMessage", { title: titleOf(track) })}\n\n${track.href}`;
        if (!(await ask({ title: t("catalog.deleteTitle"), text, action: t("catalog.deleteConfirm"), danger: true }))) return;
        // The player holds the playing file open, so move on to the next track before deleting it.
        const isPlaying = () => player()?.current && hrefKey(player().current.href) === hrefKey(track.href);
        if (isPlaying()) {
            byId("next").click();
            await new Promise((resolve) => setTimeout(resolve, 300));
            if (isPlaying()) player().release();
        }
        try {
            await P.trashFile(track.href);
        } catch (error) {
            return onStatus("catalog.deleteError", error);
        }
        await removeTrack(track, "catalog.deleted");
    }

    // ---- from outside ----

    function choose({ kind, sourcePath }) {
        if (kind === "search") {
            filter = ALL;
            setSearchText(sourcePath || "");
        } else {
            filter = kind === "all" || !canShow({ kind, sourcePath }) ? ALL : { kind, value: sourcePath || "" };
            setSearchText("");
        }
    }

    function restoreQueue(saved) {
        if (isLight || !saved) return;
        choose(saved);
        if (store.document) render();
    }

    /** The list that an earlier page has played, when this one has no queue yet. */
    function restorePlaying(saved) {
        if (isLight || !saved || queue.queues.catalog || !canShow(saved)) return;
        savedPlaying = JSON.stringify(saved);
        pendingPlaying = saved;
        restoreQueue(saved);
    }

    function showPlaying() {
        const list = queue.queues.catalog;
        if (isLight || !list || !canShow(list)) return;
        choose(list);
        if (search.value) {
            search.value = "";
            search.dispatchEvent(new Event("input", { bubbles: true }));
        }
        render({ reveal: true });
        onShowList();
    }

    return {
        render,
        renderPlaying,
        showPlaying,
        restoreQueue,
        restorePlaying,
        setSearch(value) {
            searchText = String(value || "");
            render({ isOtherList: true });
            onShowList();
        },
        showAll() {
            choose(ALL);
            render({ isOtherList: true });
        },
    };
}

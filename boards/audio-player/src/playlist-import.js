// An M3U or PLS playlist: what is in it, and then it is played or added to the catalog.

import { Dialog, notify } from "../lib/ui-kit/core.js";
import { element, hrefKey } from "./elements.js";
import { t } from "./i18n.js";
import { TwoLineList } from "./track-list.js";

const P = window.persephone;
const pathKey = (path) => hrefKey(path).replace(/\/+$/, "");
const parentOf = (path) => String(path).replace(/[\\/][^\\/]*$/, "");

export function createPlaylistImport({ store, onStatus, onPlay }) {
    async function pick() {
        const paths = await P.openFileDialog({ title: t("playlist.import.title"), multiSelections: false, filters: [{ name: t("playlist.import.filter"), extensions: ["m3u", "pls"] }] });
        return paths?.[0] ? openPath(paths[0]) : false;
    }

    async function openPath(path) {
        if (!path) return false;
        try {
            const { entries } = window.AudioPlaylistFormat.parse(await P.readFile(path, { encoding: "utf8" }), path);
            await markMissing(entries);
            showPreview(compareWithCatalog(entries));
            return true;
        } catch (error) {
            const key = error?.message === "playlist.unsupported" ? "playlist.import.unsupported" : "playlist.import.readError";
            notify(t(key, { error: error?.message || "" }), { tone: "danger" });
            return false;
        }
    }

    /** `missing`: the file isn't there. `notChecked`: its folder can't be read. */
    async function markMissing(entries) {
        const folders = new Map();
        for (const entry of entries) {
            if (window.AudioPlaylistFormat.isUrl(entry.href)) continue;
            const parent = parentOf(entry.href);
            if (!folders.has(pathKey(parent))) folders.set(pathKey(parent), { path: parent, entries: [] });
            folders.get(pathKey(parent)).entries.push(entry);
        }
        for (const folder of folders.values()) {
            const found = new Set();
            let cursor;
            try {
                do {
                    const page = await P.listFolder(folder.path, { recursive: false, limit: 1000, cursor });
                    for (const item of page.entries || []) if (!item.isDirectory) found.add(pathKey(item.path));
                    cursor = page.nextCursor;
                } while (cursor);
                for (const entry of folder.entries) entry.missing = !found.has(pathKey(entry.href));
            } catch (error) {
                const isGone = error?.code === "not-found" || /not-found|enoent/i.test(error?.message || "");
                for (const entry of folder.entries) entry[isGone ? "missing" : "notChecked"] = true;
            }
        }
    }

    function compareWithCatalog(entries) {
        const known = new Map((store.document?.links || []).map((track) => [hrefKey(track.href), track]));
        const seen = new Set();
        return entries.map((entry) => {
            const key = hrefKey(entry.href);
            const existing = known.get(key);
            const isDuplicate = seen.has(key) || Boolean(existing);
            seen.add(key);
            const track = existing || window.AudioCatalog.normalizeTrack({
                id: window.AudioCatalog.newId(),
                href: entry.href,
                title: entry.title || window.AudioPlaylistFormat.fallbackTitle(entry.href),
                category: "",
                tags: [],
                addedAt: new Date().toISOString(),
                ...(entry.duration != null ? { duration: entry.duration } : {}),
            });
            return { ...entry, track, isDuplicate, existing };
        });
    }

    function showPreview(entries) {
        const notesOf = (entry) => [
            entry.isDuplicate && t("playlist.import.duplicate"),
            entry.missing && t("playlist.import.missing"),
            entry.notChecked && t("playlist.import.notChecked"),
            entry.duration != null && t("playlist.import.duration", { duration: Math.round(entry.duration) }),
        ].filter(Boolean);
        const added = entries.filter((entry) => !entry.isDuplicate);
        // A track that has no duration yet gets that of the playlist.
        const durations = new Map(entries.filter((entry) => entry.existing && entry.duration != null && entry.existing.duration == null).map((entry) => [entry.existing.id, entry.duration]));
        const playable = entries.filter((entry) => !entry.missing);

        const list = new TwoLineList({
            label: t("playlist.import.title"),
            selectable: false,
            rowHeight: 46,
            maxRows: 8,
            items: entries.map((entry, index) => ({
                value: index,
                label: entry.title || window.AudioPlaylistFormat.fallbackTitle(entry.href),
                line: [...notesOf(entry), entry.href].join(" · "),
                tooltip: entry.href,
            })),
        });
        const problem = element("span", "pk-field-error");
        problem.setAttribute("role", "alert");
        const content = element("div", "ap-playlist");
        content.append(element("span", "", t("playlist.import.summary", { found: entries.length, added: added.length, duplicates: entries.length - added.length })), list.mount(), problem);

        async function add() {
            problem.textContent = "";
            try {
                if (added.length && !(await store.addMany(added.map((entry) => entry.track)))) {
                    problem.textContent = t("catalog.readOnly");
                    return false;
                }
                for (const [id, duration] of durations) await store.edit(id, { duration });
                if (added.length) onStatus("playlist.import.added", { count: added.length });
            } catch (error) {
                problem.textContent = t("playlist.import.writeError", { error: error?.message || "" });
                return false;
            }
        }

        const dialog = new Dialog({
            title: t("playlist.import.title"),
            content,
            width: 640,
            buttons: [
                { label: t("playlist.import.add"), name: "playlist-add", variant: "primary", disabled: !added.length && !durations.size, onClick: add },
                { label: t("playlist.import.play"), name: "playlist-play", disabled: !playable.length, onClick: () => onPlay(playable.map((entry) => entry.track)) },
                { label: t("control.cancel") },
            ],
            onClose: () => {
                list.dispose();
                dialog.dispose();
            },
        });
        dialog.open();
    }

    return { pick, openPath };
}

// A track that was dragged from the list onto an entry of the tree. A category or an artist replaces the track's own, a tag
// is added to its tags, and a folder receives the file itself, moved there with its catalog entry following it.

import { fileName, hrefKey, titleOf } from "./elements.js";
import { t } from "./i18n.js";

const LIST_PAGE_SIZE = 1000;
// A file the player just let go of can stay locked for a moment; removing the original is tried again.
const TRASH_ATTEMPTS = 5;
const TRASH_RETRY_MS = 300;

const P = window.persephone;
const parentOf = (path) => String(path).replace(/[\\/][^\\/]*$/, "");
const errorText = (error) => error?.message || String(error);

/** Returns `drop(track, entry)`. */
export function createDrop({ store, queue, onStatus, onChange }) {
    return async function drop(dropped, entry) {
        // The list may have been drawn before a later edit; work on the catalog's current copy.
        const track = (store.document?.links || []).find((link) => link.id === dropped.id) || dropped;
        if (entry.kind === "folder") return moveToFolder(track, entry.value);
        const params = { title: titleOf(track), field: t(`catalog.filter.${entry.kind}`), value: entry.value };
        const tags = Array.isArray(track.tags) ? track.tags : [];
        const isTag = entry.kind === "tag";
        if (isTag ? tags.includes(entry.value) : track[entry.kind] === entry.value) return onStatus("catalog.dropUnchanged", params);
        try {
            if (!(await store.edit(track.id, isTag ? { tags: [...tags, entry.value] } : { [entry.kind]: entry.value }))) return onStatus("catalog.readOnly");
        } catch (error) {
            return onStatus("catalog.writeError", { error: errorText(error) });
        }
        onChange();
        onStatus("catalog.dropSet", params);
    };

    /** Whether the folder already holds a file of this name; names compare without case, as on Windows. */
    async function folderHas(folder, name) {
        const wanted = name.toLocaleLowerCase();
        let cursor;
        do {
            const page = await P.listFolder(folder, { recursive: false, limit: LIST_PAGE_SIZE, cursor });
            if (page.entries.some((item) => String(item.name).toLocaleLowerCase() === wanted)) return true;
            cursor = page.nextCursor;
        } while (cursor);
        return false;
    }

    /**
     * Moves the file into the folder. The bridge has no rename, so the file is copied, the catalog track is pointed at the copy,
     * and the original goes to the Recycle Bin, where it can still be restored.
     */
    async function moveToFolder(track, folder) {
        const name = fileName(track.href);
        const params = { title: titleOf(track), folder, name };
        if (hrefKey(parentOf(track.href)) === hrefKey(folder)) return onStatus("catalog.moveSameFolder", params);
        const separator = /^[a-z]:/i.test(folder) || folder.includes("\\") ? "\\" : "/";
        const destination = `${folder.replace(/[\\/]+$/, "")}${separator}${name}`;
        try {
            // Never overwrite: a file of the same name in that folder stops the move.
            if (await folderHas(folder, name)) return onStatus("catalog.moveExists", params);
            onStatus("catalog.moving", params);
            const bytes = await P.readFile(track.href, { encoding: "binary" });
            await P.writeFile(destination, bytes, { encoding: "binary" });
        } catch (error) {
            return onStatus("catalog.moveError", { error: errorText(error) });
        }
        let isSaved = false;
        let saveError = null;
        try {
            isSaved = await store.edit(track.id, { href: destination });
        } catch (error) {
            saveError = error;
        }
        if (!isSaved) {
            // The catalog still names the original, so the copy is taken back and the file stays where it was.
            await P.trashFile(destination).catch(() => {});
            return saveError ? onStatus("catalog.writeError", { error: errorText(saveError) }) : onStatus("catalog.readOnly");
        }
        onChange();
        // The player may hold the file open: as the playing track, or preloaded as the next one. It lets go first, and a track
        // that was playing starts again from the new folder, where it left off.
        const player = window.AudioPlayerInstance;
        player?.cancelTransition();
        const isCurrent = player?.current && hrefKey(player.current.href) === hrefKey(track.href);
        const resume = isCurrent ? { item: { ...player.current, href: destination }, isPlaying: !player.paused, position: player.currentTime } : null;
        if (resume) player.release();
        queue.retarget(track.href, destination);
        const trashError = await trash(track.href);
        if (resume?.isPlaying) {
            await player.play(resume.item);
            if (resume.position > 1 && player.current?.href === destination) player.seek(resume.position);
        }
        if (trashError) onStatus("catalog.moveOriginalKept", { ...params, error: errorText(trashError) });
        else onStatus("catalog.moved", params);
    }

    /** Returns the last error, when the file couldn't be removed. */
    async function trash(path) {
        let problem = null;
        for (let attempt = 0; attempt < TRASH_ATTEMPTS; attempt++) {
            try {
                await P.trashFile(path);
                return null;
            } catch (error) {
                problem = error;
                await new Promise((done) => setTimeout(done, TRASH_RETRY_MS));
            }
        }
        return problem;
    }
}

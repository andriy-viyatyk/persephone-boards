// Adds the playing track to the catalog, or edits one that is in it.

import { PathInput, TagsInput } from "../lib/ui-kit/advanced.js";
import { Dialog } from "../lib/ui-kit/core.js";
import { element, field } from "./elements.js";
import { t } from "./i18n.js";
import { createRating } from "./rating.js";

const valuesOf = (track) => ({
    title: track.title ?? "",
    artist: track.artist ?? "",
    album: track.album ?? "",
    year: track.year ?? null,
    category: track.category ?? "",
    tags: Array.isArray(track.tags) ? track.tags : [],
    rating: Number(track.rating) || 0,
});
const isSame = (one, other) => String(one ?? "") === String(other ?? "");

/** `track`: one of the catalog, or undefined to add `current`. `onSaved(track)` gets it as it is in the catalog now. */
export function openTrackDialog({ store, track, current, onSaved }) {
    const before = valuesOf(track ?? current ?? {});
    const textField = (key, type = "text") => {
        const input = element("input", "pk-input");
        input.type = type;
        input.value = before[key] ?? "";
        input.dataset.name = `track-${key}`;
        const root = element("label", "pk-field");
        root.append(element("span", "pk-field-label", t(`metadata.${key}`)), input);
        return { root, input };
    };
    const title = textField("title");
    const artist = textField("artist");
    const album = textField("album");
    const year = textField("year", "number");
    year.input.min = 0;
    year.input.max = 9999;
    const rating = createRating({ value: before.rating });
    rating.root.dataset.name = "track-rating";
    const ratingField = element("div", "pk-field");
    ratingField.append(element("span", "pk-field-label", t("metadata.rating")), rating.root);
    const category = field(t("metadata.category"), (label) => new PathInput({ label, value: before.category, paths: window.AudioCatalog.categoryPaths(store.document) }));
    const allTags = [...new Set((store.document?.links || []).flatMap((link) => (Array.isArray(link.tags) ? link.tags : [])))].sort((a, b) => a.localeCompare(b));
    const tags = field(t("metadata.tags"), (label) => new TagsInput({ label, value: before.tags, suggestions: allTags, placeholder: t("metadata.tagsHint") }));
    category.root.dataset.name = "track-category";
    tags.root.dataset.name = "track-tags";
    for (const wide of [title.root, category.root, tags.root]) wide.classList.add("ap-wide");

    const problem = element("span", "pk-field-error ap-wide");
    problem.setAttribute("role", "alert");
    const content = element("div", "ap-form");
    content.append(title.root, artist.root, album.root, year.root, ratingField, category.root, tags.root, problem);

    async function save() {
        const values = {
            title: title.input.value.trim(),
            artist: artist.input.value.trim(),
            album: album.input.value.trim(),
            year: Number(year.input.value) || null,
            category: category.control.value.trim().replace(/\/+$/, ""),
            tags: tags.control.value,
            rating: rating.value,
        };
        problem.textContent = values.title ? "" : t("metadata.titleNeeded");
        title.input.setAttribute("aria-invalid", String(!values.title));
        if (!values.title) {
            title.input.focus();
            return false;
        }
        // Only what was changed here, so that another program's change of the rest stays.
        const patch = track ? Object.fromEntries(Object.entries(values).filter(([key, value]) => !isSame(value, before[key]))) : values;
        if (track && !Object.keys(patch).length) return;
        try {
            const { newId, normalizeTrack } = window.AudioCatalog;
            const id = track?.id ?? newId();
            const isSaved = track ? await store.edit(id, patch) : await store.add(normalizeTrack({ ...current, ...patch, id, addedAt: new Date().toISOString() }));
            if (!isSaved) problem.textContent = t("catalog.readOnly");
            else onSaved(store.document?.links.find((link) => link.id === id));
            return Boolean(isSaved);
        } catch (error) {
            problem.textContent = t("catalog.writeError", { error: error?.message || "" });
            return false;
        }
    }

    const dialog = new Dialog({
        title: t(track ? "catalog.editTrack" : "catalog.addTrack"),
        content,
        width: 520,
        buttons: [{ label: t("control.save"), variant: "primary", name: "track-save", onClick: save }, { label: t("control.cancel") }],
        onClose: () => {
            category.control.dispose();
            tags.control.dispose();
            dialog.dispose();
        },
    });
    dialog.open();
}

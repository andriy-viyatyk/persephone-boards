// What the catalog button of the toolbar opens: the numbers of the open catalog, its import folders, Open and New.

import { Dialog } from "../lib/ui-kit/core.js";
import { element, fileName, iconButton } from "./elements.js";
import { t } from "./i18n.js";

function statsOf(links) {
    const distinct = (values) => new Set(values.filter(Boolean).map((value) => String(value).trim().toLowerCase()).filter(Boolean)).size;
    const sum = (values) => values.reduce((all, value) => all + (Number.isFinite(value) && value > 0 ? value : 0), 0);
    const stats = [
        ["catalog.stat.tracks", links.length],
        ["catalog.stat.artists", distinct(links.map((link) => link.artist))],
        ["catalog.stat.albums", distinct(links.map((link) => link.album))],
        ["catalog.stat.tags", distinct(links.flatMap((link) => (Array.isArray(link.tags) ? link.tags : [])))],
        ["catalog.stat.categories", distinct(links.map((link) => link.category))],
        ["catalog.stat.plays", sum(links.map((link) => link.playCount))],
    ].map(([key, value]) => [key, value.toLocaleString()]);
    const minutes = Math.round(sum(links.map((link) => link.duration)) / 60);
    if (minutes > 0) stats.push(["catalog.stat.duration", durationText({ hours: Math.floor(minutes / 60), minutes: minutes % 60 })]);
    return stats;
}

function durationText(parts) {
    try {
        return new Intl.DurationFormat(window.persephone.locale?.code, { style: "short" }).format(parts);
    } catch {
        return `${parts.hours}:${String(parts.minutes).padStart(2, "0")}`;
    }
}

/**
 * Returns what the user has chosen: { action: "open" | "new" | "rescan", folder }, or undefined. `isNeeded`: an import has no
 * catalog to add its tracks to.
 */
export function openCatalogDialog({ catalog, recentFolders, isNeeded = false }) {
    const isOpen = Boolean(catalog.document) && !isNeeded;
    const content = element("div", "ap-catalog");
    if (isOpen) {
        content.append(element("span", "ap-path", catalog.path));
        const stats = element("dl", "ap-stats");
        for (const [key, value] of statsOf(catalog.document.links || [])) stats.append(element("dt", "", t(key)), element("dd", "", value));
        content.append(stats);
    } else content.append(element("span", "", t("catalog.needed")));

    return new Promise((answer) => {
        let choice;
        const choose = (action, folder) => {
            choice = { action, folder };
        };
        if (isOpen && recentFolders.length) {
            const folders = element("div", "ap-folders");
            folders.dataset.name = "catalog-recent-folders";
            folders.append(element("span", "pk-field-label", t("folders.recent")));
            for (const folder of recentFolders) {
                const row = element("div", "ap-folder");
                const path = element("span", "", folder);
                path.title = folder;
                const rescan = iconButton("refresh", t("folders.rescan"), () => {
                    choose("rescan", folder);
                    dialog.close();
                });
                rescan.dataset.name = "catalog-folder-rescan";
                row.append(path, rescan);
                folders.append(row);
            }
            content.append(folders);
        }
        const open = { label: t("catalog.open"), name: "catalog-dialog-open", onClick: () => choose("open") };
        const create = { label: t("catalog.new"), name: "catalog-dialog-new", onClick: () => choose("new") };
        const dialog = new Dialog({
            title: isNeeded ? t("folders.import") : isOpen ? fileName(catalog.path) : t("catalog.none"),
            content,
            width: 460,
            // Without a catalog, creating one is the likely next step.
            buttons: [...(isOpen ? [open, create] : [{ ...create, variant: "primary" }, open]), { label: t("control.close") }],
            onClose: () => {
                answer(choice);
                dialog.dispose();
            },
        });
        dialog.open();
    });
}

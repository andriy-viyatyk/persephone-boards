// The list over the visualizer. Its look is the board's own; rows, keyboard and dragging are those of the kit's list.

import { icon, List } from "../lib/ui-kit/core.js";
import { element, titleOf } from "./elements.js";
import { t } from "./i18n.js";
import { createRating } from "./rating.js";

const ROW_HEIGHT = 50;

/** A list whose rows have a second, lighter line. */
export class TwoLineList extends List {
    showItem(row, item) {
        super.showItem(row, item);
        row.classList.add("ap-two-lines");
        row.dataset.line = item.line; // drawn by style.css
    }
}

class Tracks extends TwoLineList {
    showItem(row, item) {
        super.showItem(row, item);
        row.toggleAttribute("data-playing", item.isPlaying);
    }
}

export function createTrackList({ onPlay, onEdit, onRate, menu }) {
    const side = (track) => () => {
        const edit = element("button", "catalog-edit");
        edit.type = "button";
        edit.title = t("catalog.editTrack");
        edit.setAttribute("aria-label", edit.title);
        edit.append(icon("edit"));
        edit.addEventListener("click", () => onEdit(track));
        const root = element("div", "catalog-side");
        root.append(edit, createRating({ value: track.rating, compact: true, className: "row-rating", onRate: (rating) => onRate(track, rating) }).root);
        return root;
    };
    const list = new Tracks({
        label: t("catalog.stat.tracks"),
        rowHeight: ROW_HEIGHT,
        selectable: false,
        onOpenItem: ({ track }) => onPlay(track),
        menu: (item) => (item ? menu(item.track) : []),
        draggable: true,
        onDragStart: ({ track }, event) => event.dataTransfer.setData("text/plain", track.href),
    });
    return {
        list,
        itemOf: (track, isPlaying) => ({ value: track.id, label: titleOf(track), line: lineOf(track), track, isPlaying, trailing: side(track) }),
    };
}

function lineOf(track) {
    const played = Date.parse(track.lastPlayed || "");
    const lastPlayed = Number.isFinite(played) ? t("catalog.lastPlayed", { date: new Date(played).toLocaleDateString(window.persephone.locale?.code) }) : "";
    return [track.artist, track.album, track.year, `${track.playCount || 0} ${t("catalog.plays")}`, lastPlayed].filter(Boolean).join(" · ");
}

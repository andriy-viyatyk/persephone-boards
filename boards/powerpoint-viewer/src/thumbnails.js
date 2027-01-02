// The list of the slides at the left, each as a small picture of itself.

import { List } from "../lib/ui-kit/core.js";
import { SLIDE_WIDTH } from "./deck.js";
import { t } from "./i18n.js";

/** Beside the picture: the number of the slide, the gaps, and room for the scrollbar. */
const BESIDE = 58;
const BELOW = 12;

/** A copy of a slide that can't be used, found or read out. */
function pictureOf({ element, number }) {
    const picture = document.createElement("div");
    picture.className = "pp-picture";
    picture.inert = true;
    const copy = element.cloneNode(true);
    for (const media of copy.querySelectorAll("video, audio")) media.remove();
    // Gradients and arrows are found by their id, and the first one on the page counts, also when it isn't drawn.
    for (const definition of copy.querySelectorAll("[id]")) {
        const { id } = definition;
        definition.id = `picture-${number}-${id}`;
        for (const user of definition.closest("svg").querySelectorAll("*")) {
            for (const { name, value } of [...user.attributes]) if (value === `url(#${id})`) user.setAttribute(name, `url(#${definition.id})`);
        }
    }
    picture.append(copy);
    return picture;
}

/** An arrow key goes to the next slide at once: there is nothing else to do here. */
export class Thumbnails extends List {
    pictures = new Map();

    onMount() {
        super.onMount();
        this.root.classList.add("pp-thumbnails");
        const observer = new ResizeObserver(() => this.layOut());
        observer.observe(this.root);
        this.own(() => observer.disconnect());
    }

    showDeck({ slides, width, height }) {
        this.pictures.clear();
        this.ratio = height / width;
        this.update({ items: slides.map((slide) => ({ slide, value: slide.number, label: slide.title || t("slide.untitled", { number: slide.number }), name: `slide-${slide.number}`, tooltip: slide.isHidden ? t("slide.hidden") : undefined })) });
        this.layOut();
    }

    layOut() {
        const room = this.root.clientWidth - BESIDE;
        if (!this.ratio || room < 20) return;
        const width = Math.min(room, room / this.ratio); // an upright slide isn't higher than the list is wide
        this.root.style.setProperty("--pp-picture-width", `${width}px`);
        this.root.style.setProperty("--pp-picture-height", `${width * this.ratio}px`);
        this.root.style.setProperty("--pp-picture-zoom", width / SLIDE_WIDTH);
        this.update({ rowHeight: Math.round(width * this.ratio) + BELOW });
    }

    showItem(row, item) {
        super.showItem(row, item);
        row.toggleAttribute("data-hidden-slide", item.slide.isHidden);
        row.dataset.number = item.value;
        if (!this.pictures.has(item.value)) this.pictures.set(item.value, pictureOf(item.slide));
        const picture = this.pictures.get(item.value);
        const old = row.querySelector(".pp-picture");
        if (old !== picture) {
            old?.remove();
            row.append(picture);
        }
    }

    handleKey(event) {
        const before = this.active;
        const isKnown = super.handleKey(event);
        if (this.active !== before) this.pick(this.active, event);
        return isKnown;
    }
}

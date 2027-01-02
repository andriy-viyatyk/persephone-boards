// What is seen: the slides with their list, toolbar and notes, or a message in place of all of it.

import { FindBar } from "../lib/ui-kit/advanced.js";
import { fillIcons, Menu, Splitter, startClearButtons, startTooltips } from "../lib/ui-kit/core.js";
import { byId } from "./elements.js";
import { formatNumber, t } from "./i18n.js";
import { currentNumber, goTo, isWholeSlide, setZoom, showSlides, startSlides, WHOLE, WIDTH, zoomMode, zoomPercent } from "./slides.js";
import { Thumbnails } from "./thumbnails.js";

const LIST_WIDTH = 220;
const NOTES_HEIGHT = 130;
const ZOOMS = [50, 75, 100, 150, 200];

fillIcons();
startTooltips();
startClearButtons();

/** The deck that is shown, or nothing. */
export let deck;
let saved = {};
let save = () => {};

const list = new Thumbnails({ label: t("slides.label"), onChange: (number) => goTo(number) });
byId("list").append(list.mount());
const findBar = new FindBar({ target: byId("slides"), shortcuts: document });
byId("scroller").after(findBar.mount());

byId("find").addEventListener("click", () => findBar.open());
byId("previous").addEventListener("click", () => goTo(currentNumber() - 1));
byId("next").addEventListener("click", () => goTo(currentNumber() + 1));
byId("notes-button").addEventListener("click", () => {
    saved.notes = byId("notes").hidden;
    save("notes", saved.notes);
    showNotes();
});
new Menu({
    button: byId("zoom"),
    placement: "bottom-end",
    items: () => [
        { label: t("zoom.slide"), name: WHOLE, selected: zoomMode() === WHOLE, onClick: () => chooseZoom(WHOLE) },
        { label: t("zoom.width"), name: WIDTH, selected: zoomMode() === WIDTH, onClick: () => chooseZoom(WIDTH) },
        ...ZOOMS.map((percent, i) => ({ label: percentText(percent), name: String(percent), startGroup: i === 0, selected: zoomMode() === percent, onClick: () => chooseZoom(percent) })),
    ],
});

const percentText = (percent) => formatNumber(percent / 100, { style: "percent" });

function chooseZoom(mode) {
    setZoom(mode);
    save("zoom", mode);
}

/**
 * Once, before the first deck. `choices` are what the user has left the last time: listWidth, notesHeight, notes (whether they are shown), zoom.
 * `onSave` gets the name of one and its new value, `onSlide` the number of the slide that is looked at.
 */
export function startPage(choices, { onSave, onSlide }) {
    saved = { ...choices };
    save = onSave;
    setZoom(saved.zoom || WHOLE);
    const splitter = (key, defaultSize, more) => new Splitter({ label: t("kit.resize"), size: saved[key] || defaultSize, defaultSize, onChange: (size) => save(key, size), ...more }).mount();
    byId("list").after(splitter("listWidth", LIST_WIDTH, { min: 130, max: 500, minOther: 300 }));
    byId("notes").before(splitter("notesHeight", NOTES_HEIGHT, { resizes: "after", min: 60, minOther: 160 }));
    startSlides({
        onSlide(slide) {
            showSlide(slide);
            onSlide(slide.number);
        },
        onZoom(isByHand) {
            byId("zoom-text").textContent = percentText(zoomPercent());
            if (isByHand) save("zoom", zoomMode());
        },
    });
}

export function showDeck(shown, fileName, number) {
    deck = shown;
    byId("message").hidden = true;
    byId("viewer").hidden = false;
    byId("name").textContent = byId("name").title = fileName;
    showNotes();
    showSlides(deck, number);
    list.showDeck(deck);
    list.update({ value: currentNumber() });
}

function showSlide({ number, notes, isHidden }) {
    byId("counter").textContent = `${formatNumber(number)} / ${formatNumber(deck.slides.length)}`;
    byId("previous").disabled = number === 1;
    byId("next").disabled = number === deck.slides.length;
    byId("hidden").hidden = !isHidden;
    byId("notes-text").textContent = notes || t("notes.none");
    byId("notes-text").toggleAttribute("data-empty", !notes);
    byId("notes-text").scrollTop = 0;
    list.update({ value: number });
}

/** A deck without any notes has no panel for them. */
function showNotes() {
    const hasNotes = deck.slides.some(({ notes }) => notes);
    byId("notes").hidden = !hasNotes || saved.notes === false;
    byId("notes-button").disabled = !hasNotes;
    byId("notes-button").setAttribute("aria-pressed", !byId("notes").hidden);
}

/** In place of the deck. */
export function showMessage(title, { text = "", tone = "", isBusy = false } = {}) {
    deck = undefined;
    findBar.close();
    byId("viewer").hidden = true;
    byId("message").hidden = false;
    byId("message").dataset.tone = tone;
    byId("message-busy").hidden = !isBusy;
    byId("message-title").textContent = title;
    byId("message-text").textContent = text;
}

// The keys that turn pages work everywhere, except where they mean something else.
document.addEventListener("keydown", (event) => {
    if (!deck || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (event.target.closest("input, [popover], [role=menu], .pk-list, .pk-splitter, video, audio")) return;
    const number = currentNumber();
    const isLine = event.key === "ArrowDown" || event.key === "ArrowUp";
    if (isLine && !isWholeSlide()) return; // the slide scrolls
    const wanted = { ArrowRight: number + 1, ArrowDown: number + 1, PageDown: number + 1, ArrowLeft: number - 1, ArrowUp: number - 1, PageUp: number - 1, Home: 1, End: deck.slides.length }[event.key];
    if (wanted === undefined) return;
    event.preventDefault();
    goTo(wanted);
});

// The slides below each other, with a zoom, and which of them one is looking at.

import { SLIDE_WIDTH } from "./deck.js";
import { byId } from "./elements.js";

/** Around each slide, in pixels of the slide. */
const MARGIN = 16;
const [SMALLEST, LARGEST] = [0.1, 5];

/** The zoom that shows all of one slide, or its whole width; anything else is a number in percent. */
export const WHOLE = "slide";
export const WIDTH = "width";

const scroller = byId("scroller");
const stack = byId("slides");

let slides = [];
let current = 0;
/** Of a slide, in pixels before the zoom. */
let height = 0;
/** What 100 % is: a slide as large as PowerPoint says it is. */
let actual = 1;
let mode = WHOLE;
let scale = 1;
/** Where the view begins, in pixels of the slide. It is kept also while there is no room to scroll so far. */
let place = 0;
/** While the page scrolls by itself, the slides that go by aren't the current one. */
let isGoing = false;

let onSlide = () => {};
let onZoom = () => {};

export function startSlides(listeners) {
    ({ onSlide, onZoom } = listeners);
    new ResizeObserver(layOut).observe(scroller);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("scrollend", () => (isGoing = false));
    // The user takes over, also in the middle of a way.
    for (const type of ["wheel", "pointerdown"]) scroller.addEventListener(type, () => (isGoing = false), { passive: true });
    scroller.addEventListener("wheel", onWheel, { passive: false });
}

export function showSlides(deck, number) {
    slides = deck.slides;
    height = (SLIDE_WIDTH * deck.height) / deck.width;
    actual = (deck.width * 96) / 72 / SLIDE_WIDTH;
    stack.replaceChildren(
        ...slides.map((slide) => {
            slide.holder = document.createElement("section");
            slide.holder.className = "pp-slide";
            slide.holder.dataset.slide = slide.number;
            slide.holder.append(slide.element);
            return slide.holder;
        }),
    );
    current = -1;
    layOut();
    goTo(Math.min(Math.max(number, 1), slides.length), false);
}

function onScroll() {
    if (isGoing) return;
    place = scroller.scrollTop / scale;
    setCurrent(slideInView());
}

export const currentNumber = () => current + 1;

/** Shows a slide, by its number from 1. */
export function goTo(number, isSmooth = true) {
    const slide = slides[number - 1];
    if (!slide) return;
    const isNear = Math.abs(number - 1 - current) <= 2;
    place = slide.holder.offsetTop - MARGIN;
    const top = place * scale;
    isGoing = Math.abs(Math.min(top, scroller.scrollHeight - scroller.clientHeight) - scroller.scrollTop) > 1;
    setCurrent(number - 1);
    scroller.scrollTo({ top, behavior: isSmooth && isNear && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant" });
}

function setCurrent(index) {
    if (index === current || !slides[index]) return;
    current = index;
    onSlide(slides[index]);
}

/** The one of which most is seen; the first of several. */
function slideInView() {
    const [top, bottom] = [scroller.scrollTop / scale, (scroller.scrollTop + scroller.clientHeight) / scale];
    let [best, most] = [current, 0];
    slides.forEach(({ holder }, i) => {
        const seen = Math.min(bottom, holder.offsetTop + height) - Math.max(top, holder.offsetTop);
        if (seen > most + 1) [best, most] = [i, seen];
    });
    return best;
}

/** Whether all of a slide is seen, so that an arrow key means the next one, and not a part further down. */
export const isWholeSlide = () => height * scale <= scroller.clientHeight;

// ---- Zoom ----

export function setZoom(wanted) {
    mode = wanted;
    layOut();
}

export const zoomMode = () => mode;
export const zoomPercent = () => Math.round((scale / actual) * 100);

function layOut() {
    if (!slides.length || !scroller.clientWidth) return;
    const across = scroller.clientWidth / (SLIDE_WIDTH + 2 * MARGIN);
    const whole = Math.min(across, scroller.clientHeight / (height + 2 * MARGIN));
    zoomTo(mode === WHOLE ? whole : mode === WIDTH ? across : (mode / 100) * actual);
}

/** What lies at the point `x`, `y` of the view stays there. */
function zoomTo(wanted, x = scroller.clientWidth / 2, y = 0) {
    const next = Math.min(Math.max(wanted, SMALLEST), LARGEST);
    if (next === scale && stack.style.zoom) scroller.scrollTo({ top: place * scale, behavior: "instant" }); // it has another height perhaps
    else {
        const [left, top] = [(scroller.scrollLeft + x) / scale, place + y / scale];
        scale = next;
        place = top - y / scale;
        stack.style.zoom = scale;
        isGoing = true; // the same slide is seen, only larger
        scroller.scrollTo({ left: left * scale - x, top: place * scale, behavior: "instant" });
        requestAnimationFrame(() => requestAnimationFrame(() => (isGoing = false)));
    }
    onZoom();
}

function onWheel(event) {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const box = scroller.getBoundingClientRect();
    zoomTo(scale * Math.exp(-event.deltaY * 0.002), event.clientX - box.left, event.clientY - box.top);
    mode = (scale / actual) * 100;
    onZoom(true);
}

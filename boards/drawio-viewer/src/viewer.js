// The page on the screen: the picture of one page of the file, the tabs of all of them, or a message in place of the picture.

import { ImageViewport, TabBar } from "../lib/ui-kit/advanced.js";
import { fillIcons, isCtrlKey, startTooltips } from "../lib/ui-kit/core.js";
import { readDiagram } from "./diagram.js";
import { drawPage } from "./drawing.js";
import { t } from "./i18n.js";

const { host, getFilePath, pageState } = window.persephone;

/** Where the tab of Persephone keeps which page of the file is shown: this board is made anew when the user comes back from the text editor. */
const PAGE_KEY = "page";

/** How much is seen around a shape that is shown to the user, and how far it is enlarged at most. */
const AROUND = 1.6;
const CLOSEST = 3;

export const byId = (id) => document.getElementById(id);
export const errorText = (error) => error?.message || String(error);

fillIcons();
startTooltips();

/** What is open. `problem` is an Error when the content can't be read. */
export const file = { path: "", name: "", xml: "", pages: [], problem: undefined };

let index = 0;
/** What tells the page that was shown last from the others, also while the file can't be read, and after it has changed. */
let shownKey;
/** The page on the screen, from drawing.js. Nothing when it is empty or can't be drawn. */
let drawing;
let isDrawn = Promise.resolve();
let setDrawn = () => {};
let ringed = "";
let isListening = false;

const layer = document.createElement("div");
const ring = document.createElement("div");
ring.className = "dv-ring";
ring.hidden = true;
layer.append(ring);

export const viewport = new ImageViewport({ overlay: layer, onLoad: () => setDrawn(), onCopy: () => byId("copy").click() });
byId("diagram").append(viewport.mount());
viewport.root.addEventListener("error", () => setDrawn(), { capture: true }); // the picture can't be shown: don't wait for it
viewport.root.addEventListener("click", (event) => {
    if (!event.target.closest("button")) showRing(undefined);
});

const tabs = new TabBar({ label: t("pages.label"), edge: "bottom", onChange: (value) => showPage(value) });
byId("pages").append(tabs.mount());

// The keys of the picture work in the whole page, and not only after a click on it.
window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || !drawing || viewport.root.contains(event.target) || event.target.closest("input, [popover]")) return;
    const isPlain = !event.ctrlKey && !event.altKey && !event.metaKey;
    if (isCtrlKey(event, "c") && getSelection().isCollapsed) byId("copy").click();
    else if (isPlain && (event.key === "+" || event.key === "=")) viewport.zoomIn();
    else if (isPlain && event.key === "-") viewport.zoomOut();
    else if (isPlain && event.key === "0") viewport.fit();
    else if (isPlain && event.key === "1") viewport.zoomTo(1);
    else return;
    event.preventDefault();
});

export const pageIndex = () => index;
export const currentDrawing = () => drawing;
export const ringedShape = () => ringed;

const keyOf = (page) => page.id || page.name;

/** Reads what is open, and shows the page that was shown last. */
export async function load() {
    file.path = (await getFilePath().catch(() => "")) || "";
    file.name = file.path.split(/[\\/]/).at(-1);
    byId("name").textContent = file.name || t("document.title");
    byId("name").title = file.path;
    let xml;
    try {
        xml = await host.getContent();
    } catch {
        // The board was opened without a file.
        return showNothing(t("empty.open"));
    }
    if (!isListening) host.onContentChange((changed) => void show(changed, true));
    isListening = true;
    shownKey ??= await pageState?.get(PAGE_KEY).catch(() => undefined);
    await show(xml, false);
}

const listeners = [];
/** Calls `listener` whenever there is another content. */
export const onFileChange = (listener) => listeners.push(listener);

/** Shows the page that was shown last, when it is still there; with `keepsView` also at the same zoom and place. Never throws, because the XML may be unfinished. */
function show(xml, keepsView) {
    const shown = showFile(xml, keepsView);
    for (const listener of listeners) listener();
    return shown;
}

function showFile(xml, keepsView) {
    Object.assign(file, { xml: xml ?? "", pages: [], problem: undefined });
    if (!file.xml.trim()) return showNothing(t("empty.file"));
    try {
        file.pages = readDiagram(file.xml);
    } catch (error) {
        file.problem = error;
        return showNothing(t(error.code === "xml" ? "errors.xml" : "errors.noDiagram"), "", "danger");
    }
    const same = file.pages.findIndex((page) => keyOf(page) === shownKey);
    tabs.update({ items: file.pages.map(({ name }, value) => ({ value, label: name })) });
    byId("pages").hidden = file.pages.length < 2;
    return showPage(Math.max(0, same), keepsView && same >= 0);
}

/** Resolves when the page can be seen. */
export function showPage(wanted, keepsView = false) {
    const page = file.pages[wanted];
    if (!page) return isDrawn;
    index = wanted;
    shownKey = keyOf(page);
    void pageState?.set(PAGE_KEY, shownKey).catch(() => {});
    tabs.update({ value: index });
    const kept = keepsView ? ringed : undefined;
    showRing(undefined);
    drawing = undefined;
    try {
        if (page.problem) throw new Error(page.problem);
        drawing = drawPage(page, file.pages.length);
    } catch (error) {
        console.error(error);
        return showMessage(t("errors.page"), errorText(error), "danger");
    }
    if (!drawing) return showMessage(t("empty.page"));

    showMessage("");
    showRing(kept);
    const isNew = viewport.props.src !== drawing.src;
    setDrawn();
    if (isNew) isDrawn = new Promise((resolve) => (setDrawn = resolve));
    viewport.update({ src: drawing.src, alt: page.name, keepView: keepsView });
    if (!isNew && !keepsView) viewport.fit();
    return isDrawn;
}

function showNothing(title, text, tone) {
    drawing = undefined;
    byId("pages").hidden = true;
    return showMessage(title, text, tone);
}

/** In place of the diagram; without a title the diagram is there. */
function showMessage(title, text = "", tone = "") {
    const message = byId("message");
    message.hidden = !title;
    message.dataset.tone = tone;
    message.querySelector("strong").textContent = title;
    message.querySelector("span").textContent = text;
    byId("diagram").hidden = Boolean(title);
    for (const id of ["editdraw", "save", "copy"]) byId(id).disabled = Boolean(title);
    return Promise.resolve();
}

/** A ring around one shape, by its id, until another page is shown or the user clicks. */
export function showRing(id) {
    const place = drawing?.places.get(id);
    ringed = place ? id : "";
    ring.hidden = !place;
    if (place) ring.style.cssText = `left: ${place.x - 4}px; top: ${place.y - 4}px; width: ${place.width + 8}px; height: ${place.height + 8}px`;
}

/** Brings a shape into the middle, with what is near to it, unless `zoom` says how large it should be. */
export function showShape(id, zoom) {
    const { x, y, width, height } = drawing.places.get(id);
    const { clientWidth, clientHeight } = viewport.root;
    const closest = Math.min(clientWidth / (width * AROUND || 1), clientHeight / (height * AROUND || 1), CLOSEST);
    const all = Math.min(clientWidth / drawing.width, clientHeight / drawing.height, 1);
    viewport.showPoint({ x: x + width / 2, y: y + height / 2 }, zoom ?? (Math.max(closest, all) || undefined));
    showRing(id);
}

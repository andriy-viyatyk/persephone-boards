// What an agent can read and do, at pages[id].editor.app. Nothing else in the board depends on it.
//
// A .drawio file is a poor thing to read: its pages are mostly compressed, and inside it is a flat list of cells. It may also have changes that
// aren't saved, or lie in an archive or behind a URL. So the model gives the diagram as what it is: shapes with texts, and arrows between them.
// A page without any text can only be looked at; then it gives a picture.

import { readCells } from "./diagram.js";
import { drawPage, toBase64, toPng } from "./drawing.js";
import { openInDrawing } from "./actions.js";
import { currentDrawing, errorText, file, load, onFileChange, pageIndex, ringedShape, showPage, showRing, showShape, viewport } from "./viewer.js";

const P = window.persephone;

/** Persephone cuts a result at 20,000 characters. So the model does it first, and says so. */
const MAX_CHARS = 18000;
const MAX_BASE64 = 6 * 1024 * 1024;
const DEFAULT_SCALE = 2;
const MAX_SCALE = 6;

const HELP = `This is a .drawio (diagrams.net) diagram open in the DrawIO Viewer board.

Read it from HERE, not from the file. A .drawio file usually stores each page deflate+base64
compressed, so the bytes on disk are an opaque blob; this board has drawio's own decoder, so
getXml() gives you the real XML. The content also comes from Persephone's content host, which
means it includes edits the user has not saved yet, and it works for a file inside an archive
or behind a URL, where there is no path to open.

Start with getStats(): pages, how many shapes and connections each has, and how much label text
there is. Then describe(page) is the main read - shapes in reading order with their containers,
and the connections as "A -> B: label". That is the diagram as a sentence, and it is far smaller
and far clearer than the XML. getShapes()/getConnections() give the same thing structured, with
ids and geometry, when you need to compute over it.

If a page reports textChars: 0 it is a PICTURE - shapes and arrows with no labels, or an icon
layout. There is nothing to read. Call savePageImage(page); it returns { fileName, mimeType,
base64 }. Image exports are limited to 6 MiB of combined base64 per call. savePageSvg returns SVG
text. Write returned content through your own authorized file workflow if needed. Do the same
whenever the answer depends on colour, icons or spatial arrangement rather
than on the words: the labels alone do not tell you that two boxes are inside the same dashed
region, and the image does.

Ids come from the file and are stable (e.g. "orders"), but many diagrams use generated ids like
"2_HGaZ8rQZ-xVyPUt0K-3". Anywhere a shape reference is asked for, you may pass the id OR the
shape's text; an ambiguous text is refused, listing the ids it matched, rather than picking one.

You can also drive what the user sees: goToPage(n) switches the page tab, and focusShape(ref)
zooms to a shape and rings it on screen. Use focusShape when you are talking about one box -
it is how you point, instead of describing where to look.`;

const MEMBERS = [
    { name: "fileName", kind: "property", summary: "Name of the open .drawio file." },
    { name: "filePath", kind: "property", summary: "Absolute path of the open .drawio file, when it has one. Empty for a file opened from an archive or a URL." },
    { name: "isLoaded", kind: "property", summary: "Whether a diagram is parsed and on screen." },
    { name: "pageCount", kind: "property", summary: "Number of pages in the file." },
    { name: "pageNames", kind: "property", summary: "The page names, in tab order." },
    { name: "currentPage", kind: "property", summary: "The 1-based page the user is looking at. Assigning to it switches the page tab.", writable: true },
    { name: "isCompressed", kind: "property", summary: "Whether the file stores its pages compressed. When true, reading the file from disk yourself gives you an opaque base64 blob - read it here instead." },
    { name: "zoom", kind: "property", summary: "The on-screen zoom of the current page, where 1 is 100%." },

    { name: "getStats", kind: "method", signature: "getStats()", summary: "What this file contains: every page with its shape and connection counts and how much label text it has. Read this first - a page with textChars 0 is a picture and must be read with savePageImage." },
    { name: "describe", kind: "method", signature: "describe(page?, options?)", summary: "THE MAIN READ. One page (default: the current one) as compact Markdown: shapes in reading order with their containers, then the connections as \"A -> B: label\". Pass page 0 or \"all\" for every page. Options: { maxChars, ids }." },
    { name: "getShapes", kind: "method", signature: "getShapes(page?)", summary: "The page's shapes as data: id, text, kind, container, position and size, and any custom attributes the diagram carries." },
    { name: "getConnections", kind: "method", signature: "getConnections(page?)", summary: "The page's arrows as data: id, label, and the id and text of the shapes at each end. An arrow attached to nothing is reported with a null end rather than dropped." },
    { name: "getShape", kind: "method", signature: "getShape(ref, page?)", summary: "One shape in full - its text, kind, geometry, raw style string, custom attributes, and every connection into and out of it. Pass an id or the shape's text." },
    { name: "getText", kind: "method", signature: "getText(page?)", summary: "Just the text of a page, in reading order, one label per line. Use it to grep a big diagram; describe() is better for understanding one." },
    { name: "search", kind: "method", signature: "search(query, options?)", summary: "Find shapes and connections whose text matches, across every page. Options: { caseSensitive, regex, page, maxHits }." },
    { name: "getXml", kind: "method", signature: "getXml(page?)", summary: "The DECOMPRESSED mxGraphModel XML of a page, or of the whole file when called with \"all\". This is what the file would contain if it were not compressed.", caution: "can be large - check getStats() first" },
    { name: "getView", kind: "method", signature: "getView()", summary: "What is on screen right now: the page, the zoom, whether all of the page is in view, its size at 100%, and which shape (if any) is ringed." },

    { name: "savePageImage", kind: "method", signature: "savePageImage(page?, options?)", summary: "Return a page as { fileName, mimeType, base64 } (up to 6 MiB). Options: { scale }. Renders off screen." },
    { name: "savePageSvg", kind: "method", signature: "savePageSvg(page?)", summary: "Return a page as vector SVG text." },
    { name: "savePageImages", kind: "method", signature: "savePageImages(options?)", summary: "Return every page as PNG objects (up to 6 MiB combined base64)." },

    { name: "goToPage", kind: "method", signature: "goToPage(page)", summary: "Switch the page tab the user is looking at. Accepts a 1-based number or a page name." },
    { name: "focusShape", kind: "method", signature: "focusShape(ref, options?)", summary: "POINT AT SOMETHING: zoom to a shape and draw a ring around it on screen, switching pages if needed. Pass an id or the shape's text. Options: { zoom }." },
    { name: "clearHighlight", kind: "method", signature: "clearHighlight()", summary: "Remove the ring drawn by focusShape and leave the zoom where it is. The user can do the same with a click on the diagram." },
    { name: "zoomToFit", kind: "method", signature: "zoomToFit()", summary: "Fit the whole page in the viewport and centre it." },
    { name: "setZoom", kind: "method", signature: "setZoom(scale)", summary: "Set the zoom, where 1 is 100%. Clamped to 0.1-10." },
    { name: "reload", kind: "method", signature: "reload()", summary: "Re-read the content from Persephone's host and draw it again. The page stays, the zoom and the ring reset." },
    { name: "openTextPage", kind: "method", signature: "openTextPage(page?)", summary: "Open describe() as a new Markdown page in Persephone, to show the user what you read of the diagram.", caution: "opens a new page" },
    { name: "openInDrawing", kind: "method", signature: "openInDrawing()", summary: "Open the current page as a new, editable drawing in Persephone's Drawing editor. It is a copy - the .drawio file is never modified.", caution: "opens a new page" },
];

// ---- Helpers ----

/** Without the keys that have no value: they would reach the agent as a wall of nulls. A null that is meant stays. */
const compact = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
const oneLine = (text) => text.replace(/\s*\n\s*/g, " / ");
const round = (zoom) => Math.round(zoom * 100) / 100;
const sum = (list, count) => list.reduce((total, each) => total + count(each), 0);
const textCharsOf = (page) => sum([...page.shapes, ...page.edges], ({ text }) => text.length);

function allPages() {
    if (file.problem) throw file.problem;
    if (!file.pages.length) throw new Error("No diagram is open in this board yet.");
    return file.pages.map(readCells);
}

const currentPage = () => allPages()[pageIndex()];

/** By its number from 1, by its name, or nothing for the current one. */
function findPage(ref) {
    const pages = allPages();
    if (ref === undefined || ref === null || ref === "") return currentPage();
    const names = pages.map((page) => `${page.number}="${page.name}"`).join(", ");
    if (/^\d+$/.test(String(ref))) {
        const page = pages[Number(ref) - 1];
        if (!page) throw new Error(`Page ${ref} does not exist; this file has ${pages.length} page${pages.length === 1 ? "" : "s"}: ${names}.`);
        return page;
    }
    const text = String(ref).trim();
    const exact = pages.filter((page) => page.name === text);
    const found = exact.length ? exact : pages.filter((page) => page.name.toLowerCase() === text.toLowerCase());
    if (found.length !== 1) throw new Error(`${found.length ? "Several pages are" : "No page is"} named "${text}". The pages are: ${names}.`);
    return found[0];
}

const isAll = (ref) => ref === 0 || ref === "0" || ref === "all" || ref === "*";
const findPages = (ref) => (isAll(ref) ? allPages() : [findPage(ref)]);

const named = (page, text) => {
    const exact = page.shapes.filter((shape) => shape.text === text);
    return exact.length ? exact : page.shapes.filter((shape) => oneLine(shape.text).toLowerCase() === text.toLowerCase());
};

/** By its id or its text. A text that two shapes have is refused: the first one would often be the wrong one. */
function findShape(ref, page) {
    const text = String(ref ?? "").trim();
    if (!text) throw new Error("Pass a shape id or the text of the shape.");
    const byId = page.byId.get(text);
    if (byId) return byId;
    const found = named(page, text);
    if (found.length === 1) return found[0];
    if (found.length) throw new Error(`Page ${page.number} has ${found.length} shapes reading "${text}" — their ids are ${found.map(({ id }) => `"${id}"`).join(", ")}. Pass the id of the one you mean.`);
    const some = page.shapes.filter((shape) => shape.text).slice(0, 8).map((shape) => `"${oneLine(shape.text)}"`).join(", ");
    throw new Error(`Page ${page.number} ("${page.name}") has no shape with the id or text "${text}". ${some ? `Shapes there include ${some}.` : "No shape on it has a text: read it with savePageImage()."}`);
}

// ---- What goes to the agent ----

const shapeOut = (shape, page) => compact({
    id: shape.id,
    text: shape.text || undefined,
    kind: shape.kind,
    page: page.number,
    in: shape.parentId && (oneLine(page.byId.get(shape.parentId)?.text ?? "") || shape.parentId),
    ...shape.geometry,
    data: shape.data,
});

/** An end of an arrow. Null when it is attached to nothing, which is worth knowing. */
const endOut = (shape) => (shape ? compact({ id: shape.id, text: oneLine(shape.text) || undefined }) : null);

const isDashed = (edge) => /dashed=1/.test(edge.style);

const edgeOut = (edge, page) => compact({
    id: edge.id,
    label: edge.text || undefined,
    page: page.number,
    from: endOut(edge.source),
    to: endOut(edge.target),
    dashed: isDashed(edge) || undefined,
});

const nameOf = (shape) => (shape ? oneLine(shape.text) || `(unlabelled ${shape.kind})` : "(nothing)");

function describePage(page, { ids = true } = {}) {
    const lines = [`## Page ${page.number}: ${page.name}`, ""];
    if (page.problem) return [...lines, `This page could not be read: ${page.problem}`].join("\n");
    const isPicture = textCharsOf(page) === 0;
    lines.push(`${page.shapes.length} shapes, ${page.edges.length} connections${isPicture ? " — NO TEXT AT ALL: this page is a picture, read it with savePageImage()." : "."}`);

    const contents = Map.groupBy(page.shapes, ({ parentId }) => parentId);
    const addShape = (shape, depth) => {
        const inside = contents.get(shape.id) ?? [];
        lines.push(`${"  ".repeat(depth)}- ${nameOf(shape)}${shape.text ? ` (${shape.kind})` : ""}${ids === false ? "" : ` [${shape.id}]`}${inside.length ? ` — contains ${inside.length}:` : ""}`);
        for (const each of inside) addShape(each, depth + 1);
    };
    if (page.shapes.length) {
        lines.push("", "### Shapes");
        for (const shape of contents.get(undefined) ?? []) addShape(shape, 0);
    }
    if (page.edges.length) {
        lines.push("", "### Connections");
        for (const edge of page.edges) lines.push(`- ${nameOf(edge.source)} -> ${nameOf(edge.target)}${edge.text ? `: "${oneLine(edge.text)}"` : ""}${isDashed(edge) ? " (dashed)" : ""}`);
    }
    return lines.join("\n");
}

function bound(text, maxChars) {
    const limit = Number(maxChars) > 0 ? Math.min(Number(maxChars), 100000) : MAX_CHARS;
    if (text.length <= limit) return text;
    return `${text.slice(0, limit)}\n\n…truncated at ${limit} of ${text.length} characters. Read one page at a time with describe(page), or narrow with search().`;
}

/** Any page, without a change of what the user sees. */
function draw(page) {
    if (page.problem) throw new Error(`Page ${page.number} could not be read: ${page.problem}`);
    const drawing = drawPage(page, file.pages.length);
    if (!drawing) throw new Error(`Page ${page.number} is empty: there is nothing to draw.`);
    return drawing;
}

async function imageOf(page, options) {
    const scale = Math.min(Math.max(Number(options?.scale) || DEFAULT_SCALE, 0.2), MAX_SCALE);
    const { blob } = await toPng(draw(page), scale);
    const number = String(page.number).padStart(String(file.pages.length).length, "0");
    const name = page.name.replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/\s+/g, "-").slice(0, 40);
    return { fileName: `page-${number}${name ? "-" + name : ""}.png`, mimeType: "image/png", base64: await toBase64(blob) };
}

function checkSize(images) {
    if (sum(images, ({ base64 }) => base64.length) > MAX_BASE64) throw new Error("export-result-too-large: image export exceeds 6 MiB of base64.");
    return images;
}

// ---- The model ----

const model = {
    get fileName() { return file.name; },
    get filePath() { return file.path; },
    get isLoaded() { return Boolean(currentDrawing() && viewport.imageSize); },
    get pageCount() { return allPages().length; },
    get pageNames() { return allPages().map(({ name }) => name); },
    get currentPage() { return currentPage().number; },
    set currentPage(value) { void showPage(findPage(value).number - 1); },
    get isCompressed() { return allPages().some((page) => page.isCompressed); },
    get zoom() { return round(viewport.zoom); },

    getStats() {
        const pages = allPages();
        const silent = pages.filter((page) => page.shapes.length && !textCharsOf(page)).map(({ number }) => number);
        const isCompressed = pages.some((page) => page.isCompressed);
        return compact({
            kind: "DrawioStats",
            fileName: file.name || undefined,
            pageCount: pages.length,
            compressed: isCompressed,
            totalShapes: sum(pages, ({ shapes }) => shapes.length),
            totalConnections: sum(pages, ({ edges }) => edges.length),
            currentPage: pageIndex() + 1,
            pages: pages.map((page) => compact({
                page: page.number,
                name: page.name,
                shapes: page.shapes.length,
                connections: page.edges.length,
                textChars: textCharsOf(page),
                unreadable: page.problem,
            })),
            pagesWithoutText: silent.length ? silent : undefined,
            note: silent.length ? `No label text at all on page ${silent.join(", ")} — shapes and arrows only. There is nothing to read there: render with savePageImage(page) and look at the returned image.` : undefined,
            compressedNote: isCompressed ? "This file stores its pages compressed, so reading it from disk yourself would give you base64 blobs. getXml() returns the decoded XML." : undefined,
        });
    },

    describe(page, options) {
        const pages = findPages(page);
        const header = `# ${file.name || "Diagram"}${pages.length > 1 ? ` — ${pages.length} pages` : ""}`;
        return bound([header, ...pages.map((each) => describePage(each, options ?? {}))].join("\n\n"), options?.maxChars);
    },

    getShapes(ref) {
        const page = findPage(ref);
        return page.shapes.map((shape) => shapeOut(shape, page));
    },

    getConnections(ref) {
        const page = findPage(ref);
        return page.edges.map((edge) => edgeOut(edge, page));
    },

    getShape(ref, pageRef) {
        const page = findPage(pageRef);
        const shape = findShape(ref, page);
        const inside = page.shapes.filter(({ parentId }) => parentId === shape.id);
        const edges = (end) => page.edges.filter((edge) => edge[end] === shape.id).map((edge) => edgeOut(edge, page));
        return compact({ ...shapeOut(shape, page), style: shape.style, contains: inside.length ? inside.map(endOut) : undefined, outgoing: edges("sourceId"), incoming: edges("targetId") });
    },

    getText(ref) {
        const pages = findPages(ref);
        const lines = pages.flatMap((page) => [
            ...(pages.length > 1 ? [`--- page ${page.number}: ${page.name} ---`] : []),
            ...[...page.shapes, ...page.edges].map(({ text }) => text).filter(Boolean),
        ]);
        if (!pages.some(textCharsOf)) return "This diagram has no label text at all — it is a picture. Render it with savePageImage(page) and read the returned image instead.";
        return bound(lines.join("\n"));
    },

    getXml(ref) {
        allPages();
        if (isAll(ref)) return bound(file.xml);
        const page = findPage(ref);
        if (!page.xml) throw new Error(`Page ${page.number} could not be decoded: ${page.problem}`);
        return bound(page.xml);
    },

    search(query, options) {
        if (typeof query !== "string" || query === "") throw new Error("Pass the text to search for.");
        const { caseSensitive, regex, page: pageRef, maxHits } = options ?? {};
        let pattern;
        try {
            pattern = new RegExp(regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), caseSensitive ? "" : "i");
        } catch (error) {
            throw new Error(`Invalid regular expression: ${errorText(error)}`);
        }
        const isHit = ({ text }) => text && pattern.test(text);
        const hits = (pageRef === undefined ? allPages() : findPages(pageRef)).flatMap((page) => [
            ...page.shapes.filter(isHit).map((shape) => ({ type: "shape", ...shapeOut(shape, page) })),
            ...page.edges.filter(isHit).map((edge) => ({ type: "connection", ...edgeOut(edge, page) })),
        ]);
        const most = Number(maxHits) > 0 ? Number(maxHits) : 100;
        return {
            query,
            hitCount: hits.length,
            pages: [...new Set(hits.map(({ page }) => page))],
            truncated: hits.length > most,
            hits: hits.slice(0, most),
            note: hits.length ? "focusShape(id) rings one of these on screen for the user." : "Nothing matched. Labels may be pictures rather than text — check getStats() for a page with textChars 0.",
        };
    },

    getView() {
        const page = currentPage();
        return compact({
            kind: "DrawioView",
            page: page.number,
            pageName: page.name,
            pageCount: file.pages.length,
            zoom: round(viewport.zoom),
            isFitted: viewport.isFitted,
            diagramSize: currentDrawing() && viewport.imageSize,
            ringedShape: ringedShape() || undefined,
        });
    },

    savePageImage: async (page, options) => checkSize([await imageOf(findPage(page), options)])[0],
    savePageSvg: async (page) => draw(findPage(page)).svg,

    async savePageImages(options) {
        const images = [];
        for (const page of allPages()) if (!page.problem && (page.shapes.length || page.edges.length)) images.push(await imageOf(page, options));
        return checkSize(images);
    },

    async goToPage(ref) {
        const page = findPage(ref);
        await showPage(page.number - 1);
        return { page: page.number, pageName: page.name, shapes: page.shapes.length, connections: page.edges.length };
    },

    /** On the current page, or where only one other page has such a shape: one who read describe("all") often has just the text. */
    async focusShape(ref, options) {
        let page = currentPage();
        let shape;
        try {
            shape = findShape(ref, page);
        } catch (error) {
            const text = String(ref ?? "").trim();
            const others = text ? allPages().filter((other) => other !== page && (other.byId.has(text) || named(other, text).length)) : [];
            if (others.length !== 1) throw error;
            [page] = others;
            shape = findShape(ref, page);
        }
        if (page !== currentPage()) await showPage(page.number - 1);
        if (!currentDrawing()?.places.has(shape.id)) throw new Error(`"${shape.id}" is in the file but is not drawn on screen (it may be hidden or collapsed inside a container), so there is nothing to ring.`);
        showShape(shape.id, Number(options?.zoom) > 0 ? Number(options.zoom) : undefined);
        return { page: page.number, shape: shapeOut(shape, page), zoom: round(viewport.zoom), note: "Zoomed to the shape and ringed it on screen. Call clearHighlight() to remove the ring." };
    },

    clearHighlight() {
        showRing(undefined);
        return { ringed: false };
    },

    zoomToFit() {
        viewport.fit();
        return { zoom: round(viewport.zoom) };
    },

    setZoom(scale) {
        const zoom = Number(scale);
        if (!(zoom > 0) || !Number.isFinite(zoom)) throw new Error(`Pass a zoom factor, where 1 is 100% (e.g. 1.5). Got: ${scale}`);
        viewport.zoomTo(zoom);
        return { zoom: round(viewport.zoom) };
    },

    async reload() {
        await load();
        return { reloaded: true, note: "Re-read from Persephone's content host and drawn again at fit zoom, on the same page. Any ring is gone." };
    },

    openTextPage: (page) => P.openContent({ editor: "md-view", language: "markdown", title: file.name || "Diagram", content: model.describe(page, { maxChars: 100000 }) }),

    async openInDrawing() {
        if (!currentDrawing()) throw new Error("There is no diagram on screen.");
        await openInDrawing();
        return { opened: true, page: pageIndex() + 1, note: "Opened a COPY of this page as a new drawing. The .drawio file is untouched." };
    },
};

// ---- What can be ringed on the screen, with highlight() ----

const ELEMENTS = [
    { name: "page-tabs", view: "main", purpose: "The page tabs of a multi-page diagram — click one to switch pages.", where: "Below the diagram. Not there when the file has only one page.", selector: "#pages" },
    { name: "save-image", view: "main", purpose: "Save the current page as an image — opens a menu offering SVG or PNG.", where: "Top right, the arrow down.", selector: "#save" },
    { name: "copy-image", view: "main", purpose: "Copy the current page to the clipboard as a PNG.", where: "Top right, the last icon.", selector: "#copy" },
    { name: "open-in-drawing", view: "main", purpose: "Open the current page as an editable copy in Persephone's Drawing editor.", where: "Top right, the pencil.", selector: "#editdraw" },
    { name: "zoom-pill", view: "main", purpose: "Zoom out, the zoom in percent, and zoom in. A click on the number changes between all of the page and 100%.", where: "Bottom right corner of the diagram.", selector: ".pk-image-viewport-bar" },
];

function summarize() {
    const summary = { kind: "DrawioBoard", fileName: file.name || undefined, filePath: file.path || undefined, isLoaded: model.isLoaded };
    try {
        const pages = allPages();
        return {
            ...summary,
            pageCount: pages.length,
            pageNames: pages.map(({ name }) => name),
            currentPage: pageIndex() + 1,
            shapes: sum(pages, ({ shapes }) => shapes.length),
            connections: sum(pages, ({ edges }) => edges.length),
            hint: "describe() reads the current page; getStats() sizes the whole file.",
        };
    } catch (error) {
        return { ...summary, problem: errorText(error) };
    }
}

// An older Persephone and VS Code have no model.
if (P.aiVision) {
    const elements = P.aiVision.createElements(ELEMENTS);
    model.aiVision = {
        kind: "DrawioBoard",
        summary: "The DrawIO Viewer board's live model of the open .drawio diagram.",
        overview: "Call getStats() first: pages, shape and connection counts, and how much text each page has.\n"
            + "describe(page) is the main read — shapes in reading order and the connections as \"A -> B\".\n"
            + "A page with textChars 0 is a picture: use savePageImage(page) to receive it.\n"
            + "focusShape(ref) zooms to a shape and rings it, so the user can see what you mean.",
        help: HELP,
        members: [...MEMBERS, ...elements.members],
        elements: ELEMENTS,
        provide: elements.provide,
        summarize,
    };
    const exposed = P.aiVision.expose(model);
    onFileChange(() => exposed?.refresh?.());
}

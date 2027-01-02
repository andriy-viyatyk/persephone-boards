// What an agent can read and do, at pages[id].editor.app. Nothing else in the board depends on it.
//
// The slides are read as they are drawn, from the page: text, tables and pictures are real elements. What isn't drawn, such as the notes and the
// numbers of a chart, is in the deck of src/deck.js. All methods only read; what is saved goes to the agent, and never into a file.

import { chartData } from "./chart.js";
import { deck } from "./page.js";
import { currentNumber, goTo } from "./slides.js";
import { file, onFileChange } from "./viewer.js";

const P = window.persephone;
/** Of all pictures that are returned at once, as base64. */
const MAX_BASE64 = 6 * 1024 * 1024;
/** Shapes of which the upper edge differs by less stand beside each other. In pixels of the slide. */
const ROW = 12;
const SHOWN_FOR = 2600;

const HELP = `This is a PowerPoint deck (.pptx) open in the PowerPoint Viewer board. It is
already parsed and rendered, so reading it here needs no conversion step and no external tool.

If loading failed or only part of the deck could be read, check app.error. It is undefined after a
successful load or while a new load is in progress, and a diagnostic string after a failure. It
remains readable even when isLoaded is false; deck-reading methods still require rendered slides.

Start with getStats(). It reports the slide count and the character, table, image and chart count
of EVERY slide, plus which slides have speaker notes. A call result is bounded (20k characters by
default), so ask for a slide range you can actually receive, or raise maxLength.

getMarkdown(from, to) is the main read and what you should use by default. Each slide becomes a
"## Slide N - Title" section, body text becomes indented - items at their real outline level (numbered
ones keep their number), and tables become Markdown pipe tables. getText(from, to) gives the same
range as plain prose.

Read the SPEAKER NOTES. getNotes() returns them per slide, and they are not on the slides
themselves - they are the presenter's script, and for "what is this deck actually saying" they are
frequently more informative than the bullets. getMarkdown includes them by default; pass
{ notes: false } to leave them out.

getCharts() returns each chart's real series, categories and values, read from the deck's own
chart data. Do NOT try to read figures off a chart's rendered axis labels - the rendering carries
mostly tick marks, while getCharts has the actual numbers.

Pictures embedded in the deck are listed by getImages(). To actually LOOK at one - a diagram, a
screenshot, a SmartArt graphic - call saveImage(index) to receive the image content. When a slide's
meaning looks like it lives in a picture, read the picture.

getOutline() gives every slide's title in order - the deck's shape before you read it.
search(query) returns slide numbers with snippets. showText(query) scrolls the USER's view to a
phrase and flashes it, so they can see what you are referring to.

Text exports are returned as strings and image exports return { fileName, mimeType, base64 } (up to
6 MiB combined base64). Write returned content through your own authorized file workflow if needed.
Slide numbers are 1-based everywhere, matching the counter the user sees on screen.`;

const MEMBERS = [
    { name: "fileName", kind: "property", summary: "Name of the open PowerPoint deck." },
    { name: "filePath", kind: "property", summary: "Absolute path of the open .pptx file on disk." },
    { name: "slideCount", kind: "property", summary: "Number of slides in the deck." },
    { name: "currentSlide", kind: "property", summary: "The slide number the user is currently looking at.", writable: true },
    { name: "isLoaded", kind: "property", summary: "Whether a deck is open and rendered." },
    { name: "error", kind: "property", summary: "The most recent load diagnostic, or undefined when no load error has occurred. Readable even when isLoaded is false." },

    { name: "getStats", kind: "method", signature: "getStats()", summary: "How big is this deck: total and per-slide character, table, image and chart counts, and which slides have speaker notes, so you can plan how much to read at once. Read this first." },
    { name: "getMarkdown", kind: "method", signature: "getMarkdown(from = 1, to = slideCount, options?)", summary: "The deck as Markdown, one section per slide, with titles, outline-indented body text, tables and speaker notes. This is the main way to read it. Options: { notes } - pass { notes: false } to omit speaker notes." },
    { name: "getText", kind: "method", signature: "getText(from = 1, to = slideCount, options?)", summary: "The same slide range as plain prose with no Markdown markup. Options: { notes }." },
    { name: "getSlideMarkdown", kind: "method", signature: "getSlideMarkdown(slideNumber, options?)", summary: "One slide as Markdown. Options: { notes }." },
    { name: "getNotes", kind: "method", signature: "getNotes(slideNumber?)", summary: "The speaker notes, per slide. These are NOT visible on the slides and are often the real narrative of the deck - read them." },
    { name: "search", kind: "method", signature: "search(query, options?)", summary: "Find text across slides and speaker notes; returns slide numbers and snippets. Options: { caseSensitive, regex, maxHits, contextChars, notes }." },
    { name: "getOutline", kind: "method", signature: "getOutline()", summary: "Every slide's title in order - the deck's shape before you read it." },
    { name: "getTables", kind: "method", signature: "getTables(slideNumber?)", summary: "Tables as arrays of rows, for one slide or the whole deck. Use this when you need the figures rather than the prose." },
    { name: "getCharts", kind: "method", signature: "getCharts(slideNumber?)", summary: "Each chart's real series, categories and values, read from the deck's chart data - NOT from the rendered picture, which carries only axis ticks. This is how you read a chart's numbers." },
    { name: "getImages", kind: "method", signature: "getImages()", summary: "List the pictures embedded in the deck with their slide, size and format. Save one with saveImage to actually look at it." },
    { name: "getMetadata", kind: "method", signature: "getMetadata()", summary: "Deck properties: title, author, company, and the created and modified dates." },

    { name: "saveMarkdown", kind: "method", signature: "saveMarkdown(from = 1, to = slideCount, options?)", summary: "Return a slide range as Markdown." },
    { name: "saveText", kind: "method", signature: "saveText(from = 1, to = slideCount, options?)", summary: "Return a slide range as plain text." },
    { name: "saveImage", kind: "method", signature: "saveImage(index)", summary: "Return one embedded picture as { fileName, mimeType, base64 } (up to 6 MiB). Index comes from getImages()." },
    { name: "saveImages", kind: "method", signature: "saveImages()", summary: "Return embedded pictures as { fileName, mimeType, base64 } objects (up to 6 MiB combined base64)." },

    { name: "goToSlide", kind: "method", signature: "goToSlide(slideNumber)", summary: "Scroll the user's view to a slide, so they see the slide you are talking about." },
    { name: "showText", kind: "method", signature: "showText(query, options?)", summary: "Scroll the user's view to a phrase on a slide and flash it, so they can see what you are referring to. Options: { caseSensitive, occurrence }.", caution: "changes what the user is looking at" },
    { name: "openTextPage", kind: "method", signature: "openTextPage(from = 1, to = slideCount)", summary: "Open the extracted Markdown as a new page in Persephone, to show the user what you read.", caution: "opens a new page" },
];

// ---- The slides ----

function allSlides() {
    if (!deck) throw new Error("No PowerPoint deck is rendered in this board yet.");
    return deck.slides;
}

function findSlide(number) {
    const slides = allSlides();
    const slide = Number.isInteger(Number(number)) && slides[Number(number) - 1];
    if (!slide) throw new Error(`Slide ${number} is out of range; this deck has ${slides.length} slide${slides.length === 1 ? "" : "s"}.`);
    return slide;
}

const isGiven = (value) => value !== undefined && value !== null;

/** From 1 to the last one, unless it says something else. */
function slidesFrom(from, to) {
    const first = isGiven(from) ? findSlide(from).number : 1;
    const last = isGiven(to) ? findSlide(to).number : allSlides().length;
    if (last < first) throw new Error(`Slide range is backwards: ${first} to ${last}.`);
    return allSlides().slice(first - 1, last);
}

const oneOrAll = (number) => (isGiven(number) ? [findSlide(number)] : allSlides());

// ---- What is on a slide ----

const oneLine = (text) => text.replace(/\s+/g, " ").trim();

/** Without the bullet, and with a space for a line break. */
const textOf = (element) => oneLine([...element.childNodes].map((node) => (node.localName === "br" ? " " : node.nodeType === Node.ELEMENT_NODE && node.classList.contains("pp-bullet") ? "" : node.textContent)).join(""));

const paragraphsOf = (element) =>
    [...element.querySelectorAll("p")]
        .map((paragraph) => ({ text: textOf(paragraph), level: Number(paragraph.dataset.level) || 0, number: /^\(?\w+[.)]$/.exec(paragraph.querySelector(".pp-bullet")?.textContent ?? "")?.[0] }))
        .filter(({ text }) => text);

/** Each text in its column. Of cells that are joined, the first one has the text, and the others are empty. */
function rowsOf(table) {
    const rows = [...table.rows].map(() => []);
    [...table.rows].forEach((row, y) => {
        let x = 0;
        for (const cell of row.cells) {
            while (rows[y][x] !== undefined) x++;
            for (let down = 0; down < cell.rowSpan && rows[y + down]; down++) for (let across = 0; across < cell.colSpan; across++) rows[y + down][x + across] = "";
            rows[y][x] = oneLine([...cell.querySelectorAll("p")].map(textOf).join(" "));
        }
    });
    return rows;
}

function blocksIn(element, top, left) {
    return [...element.children].flatMap((shape) => {
        const at = { top: top + (parseFloat(shape.style.top) || 0), left: left + (parseFloat(shape.style.left) || 0) };
        if (shape.matches(".group, .smart-chart-diagram")) return blocksIn(shape, at.top, at.left);
        if (shape.classList.contains("chart-node")) return { type: "chart", ...at };
        const table = shape.querySelector("table");
        if (table) return { type: "table", rows: rowsOf(table), ...at };
        const image = shape.querySelector("img");
        if (image) return { type: "image", alt: image.alt, ...at };
        const paragraphs = paragraphsOf(shape);
        return paragraphs.length ? { type: "text", paragraphs, ...at } : [];
    });
}

const blocks = new WeakMap();

/** In the order in which one reads them. In the deck they lie as they were drawn, so a line at the bottom may be the first. */
function blocksOf(slide) {
    if (!blocks.has(slide)) {
        const element = slide.element.querySelector(".slide-wrapper");
        blocks.set(slide, element ? blocksIn(element, 0, 0).sort((a, b) => (Math.abs(a.top - b.top) > ROW ? a.top - b.top : a.left - b.left)) : []);
    }
    return blocks.get(slide);
}

// ---- As a text ----

function markdownTable(rows) {
    const width = Math.max(...rows.map((row) => row.length));
    const line = (cells) => `| ${cells.join(" | ")} |`;
    const [head, ...others] = rows.map((row) => line(Array.from({ length: width }, (_, i) => (row[i] ?? "").replaceAll("|", "\\|"))));
    return [head, line(Array(width).fill("---")), ...others].join("\n");
}

function blockText(block, slide, isMarkdown) {
    switch (block.type) {
        case "table":
            return isMarkdown ? markdownTable(block.rows) : block.rows.map((row) => row.join("\t")).join("\n");
        case "image":
            return isMarkdown ? `![${block.alt}]()` : "[picture]";
        case "chart":
            return isMarkdown ? `_[chart - call getCharts(${slide.number}) for its series and values]_` : "[chart]";
        default:
            return block.paragraphs.map(({ text, level, number }) => "  ".repeat(level) + (isMarkdown ? `${number ?? "-"} ` : number ? `${number} ` : "") + text).join("\n");
    }
}

const isTitle = (block, { title }) => title && block.type === "text" && block.paragraphs.map(({ text }) => text).join(" ") === title;

function slideText(slide, isMarkdown, withNotes) {
    const shown = blocksOf(slide);
    const title = shown.find((block) => isTitle(block, slide));
    const parts = [isMarkdown ? `## Slide ${slide.number}${slide.title ? ` — ${slide.title}` : ""}` : slide.title, ...shown.filter((block) => block !== title).map((block) => blockText(block, slide, isMarkdown))];
    if (withNotes && slide.notes) parts.push(`${isMarkdown ? "**Speaker notes:**" : "Speaker notes:"} ${slide.notes}`);
    return parts.filter(Boolean).join("\n\n");
}

const rangeText = (from, to, options, isMarkdown) => slidesFrom(from, to).map((slide) => slideText(slide, isMarkdown, options?.notes !== false)).join("\n\n");

// ---- Pictures ----

const EXTENSIONS = { jpeg: "jpg", "svg+xml": "svg", "x-emf": "emf", "x-wmf": "wmf" };

/** They are in the page as they are in the deck. */
const allImages = () =>
    allSlides()
        .flatMap((slide) => [...slide.element.querySelectorAll(".slide-wrapper img")].map((image) => ({ slide, image })))
        .map(({ slide, image }, index) => {
            const [, mimeType, base64] = /^data:([^;,]+);base64,(.*)$/.exec(image.src) ?? [];
            return { index, slide: slide.number, alt: image.alt, width: image.naturalWidth || undefined, height: image.naturalHeight || undefined, mimeType, base64 };
        });

const byteCount = (base64) => (base64.length * 3) / 4 - (/=*$/.exec(base64)[0].length);

function savedImage({ index, mimeType, base64 }, count = 1) {
    if (!base64) throw new Error(`Image ${index} is not an embedded picture (its source is a link, not deck data), so it cannot be saved.`);
    const kind = mimeType.replace("image/", "");
    return { fileName: `image-${String(index + 1).padStart(String(count).length, "0")}.${EXTENSIONS[kind] ?? kind}`, mimeType, base64 };
}

function checkSize(images) {
    if (images.reduce((total, { base64 }) => total + base64.length, 0) > MAX_BASE64) throw new Error("export-result-too-large: image export exceeds 6 MiB of base64.");
    return images;
}

// ---- Showing a phrase ----

/** The places of `query` in the paragraphs of all slides, also where a part of it is bold. */
function* findPhrase(query, isCaseSensitive) {
    const fold = (text) => (isCaseSensitive ? text : text.toLowerCase());
    for (const slide of allSlides()) {
        for (const paragraph of slide.element.querySelectorAll("p")) {
            const nodes = [];
            const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
            let text = "";
            while (walker.nextNode()) {
                nodes.push({ node: walker.currentNode, start: text.length });
                text += walker.currentNode.data;
            }
            const folded = fold(text);
            const at = (offset) => nodes.findLast(({ start }) => start <= offset);
            for (let found = folded.indexOf(fold(query)); found >= 0; found = folded.indexOf(fold(query), found + 1)) {
                const range = new Range();
                const [first, last] = [at(found), at(found + query.length - 1)];
                range.setStart(first.node, Math.min(found - first.start, first.node.length));
                range.setEnd(last.node, Math.min(found + query.length - last.start, last.node.length));
                yield { slide, range, element: paragraph };
            }
        }
    }
}

let shownTimer;

function flash(range) {
    CSS.highlights.set("pp-shown", new Highlight(range));
    clearTimeout(shownTimer);
    shownTimer = setTimeout(() => CSS.highlights.delete("pp-shown"), SHOWN_FOR);
}

// ---- The model ----

const compact = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== ""));

const model = {
    get fileName() { return file.name || undefined; },
    get filePath() { return file.path || undefined; },
    get slideCount() { return deck?.slides.length; },
    get isLoaded() { return Boolean(deck); },
    get error() { return file.problem; },
    get currentSlide() { return deck && currentNumber(); },
    set currentSlide(number) { goTo(findSlide(number).number); },

    getStats() {
        const slides = allSlides().map((slide) => {
            const count = (type) => blocksOf(slide).filter((block) => block.type === type).length;
            const text = slideText(slide, false, false);
            return compact({ slide: slide.number, title: slide.title, chars: text.length, markdownChars: slideText(slide, true, true).length, tables: count("table"), images: count("image"), charts: count("chart"), hasNotes: Boolean(slide.notes), hasText: Boolean(text), isHidden: slide.isHidden || undefined });
        });
        const total = (name) => slides.reduce((sum, slide) => sum + Number(slide[name]), 0);
        return {
            slideCount: slides.length,
            totalChars: total("chars"),
            totalMarkdownChars: total("markdownChars"),
            totalTables: total("tables"),
            totalImages: total("images"),
            totalCharts: total("charts"),
            slidesWithNotes: total("hasNotes"),
            slidesWithText: total("hasText"),
            slides,
        };
    },

    getMarkdown: (from, to, options) => rangeText(from, to, options, true),
    getText: (from, to, options) => rangeText(from, to, options, false),
    getSlideMarkdown: (number, options) => slideText(findSlide(number), true, options?.notes !== false),

    getNotes(number) {
        const notes = oneOrAll(number).filter((slide) => slide.notes).map(({ number: slide, title, notes: text }) => compact({ slide, title, notes: text }));
        return { count: notes.length, notes, note: notes.length ? "These are the presenter's script - they are not shown on the slides." : "No slide in this range has speaker notes." };
    },

    search(query, options) {
        if (typeof query !== "string" || query === "") throw new Error("Pass the text to search for.");
        const { caseSensitive, regex, notes } = options ?? {};
        const maxHits = Number(options?.maxHits) > 0 ? Number(options.maxHits) : 100;
        const around = Number(options?.contextChars) > 0 ? Number(options.contextChars) : 80;
        let pattern;
        try {
            pattern = new RegExp(regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), caseSensitive ? "g" : "gi");
        } catch (error) {
            throw new Error(`Invalid regular expression: ${error.message}`);
        }
        const hits = allSlides().flatMap((slide) => {
            const text = slideText(slide, false, notes !== false);
            return [...text.matchAll(pattern)].map(({ 0: match, index }) => {
                const [start, end] = [Math.max(0, index - around), Math.min(text.length, index + match.length + around)];
                return { slide: slide.number, match, index, snippet: (start > 0 ? "…" : "") + text.slice(start, end).replace(/\s+/g, " ") + (end < text.length ? "…" : "") };
            });
        });
        const shown = hits.slice(0, maxHits);
        return { query, hitCount: shown.length, slides: [...new Set(shown.map(({ slide }) => slide))], truncated: hits.length > shown.length, searchedNotes: notes !== false, hits: shown };
    },

    getOutline: () => allSlides().map(({ number, title }) => ({ slide: number, title })),

    getTables: (number) =>
        oneOrAll(number)
            .flatMap((slide) => blocksOf(slide).filter(({ type }) => type === "table").map(({ rows }) => ({ slide: slide.number, rowCount: rows.length, columnCount: Math.max(...rows.map((row) => row.length)), rows })))
            .map((table, index) => ({ index, ...table })),

    getCharts(number) {
        const all = allSlides().flatMap((slide) => slide.charts.map((chart) => ({ slide, chart }))).map(({ slide, chart }, index) => ({ index, slide: slide.number, ...chartData(chart) }));
        const wanted = isGiven(number) && findSlide(number).number;
        const charts = wanted ? all.filter(({ slide }) => slide === wanted) : all;
        return { count: charts.length, charts, note: charts.length ? "These are the deck's own chart values, not figures read off the rendering." : "No chart in this range." };
    },

    getImages() {
        const images = allImages().map(({ mimeType, base64, ...image }) => ({ ...image, format: mimeType, bytes: base64 && byteCount(base64) }));
        return { count: images.length, images, note: images.length ? "Use saveImage(index) to receive the image content." : "This deck has no embedded pictures." };
    },

    async getMetadata() {
        allSlides();
        const { creator, Application, Company, Slides, Words, Paragraphs, ...others } = await deck.readProperties();
        return compact({ ...others, author: creator, application: Application, company: Company, words: Words, paragraphs: Paragraphs, slidesRecordedByPowerPoint: Slides, renderedSlideCount: deck.slides.length });
    },

    saveMarkdown: (from, to, options) => rangeText(from, to, options, true),
    saveText: (from, to, options) => rangeText(from, to, options, false),

    saveImage(index) {
        const images = allImages();
        const image = images[Number(index)];
        if (!image) throw new Error(`No image with index ${index}; this deck has ${images.length} embedded picture${images.length === 1 ? "" : "s"}. Call getImages() for the list.`);
        return checkSize([savedImage(image)])[0];
    },

    saveImages() {
        const images = allImages();
        return checkSize(images.map((image) => savedImage(image, images.length)));
    },

    goToSlide(number) {
        const slide = findSlide(number);
        goTo(slide.number);
        return slide.number;
    },

    showText(query, options) {
        if (typeof query !== "string" || query === "") throw new Error("Pass the text to show.");
        const wanted = Number(options?.occurrence) > 0 ? Number(options.occurrence) : 1;
        let count = 0;
        for (const { slide, range, element } of findPhrase(query, options?.caseSensitive)) {
            count++;
            if (count < wanted) continue;
            goTo(slide.number, false);
            element.scrollIntoView({ block: "nearest", inline: "nearest" }); // when the slide is larger than the view
            flash(range);
            return { found: true, slide: slide.number, flashed: true, note: "Scrolled the user's view to it and highlighted it briefly." };
        }
        return { found: false, note: `No occurrence of "${query}" is rendered on any slide. Speaker notes are not rendered, so a phrase that only appears in the notes cannot be shown this way.` };
    },

    openTextPage(from, to) {
        const slides = slidesFrom(from, to);
        const numbers = slides.length === 1 ? slides[0].number : `${slides[0].number}-${slides.at(-1).number}`;
        const title = `${file.name || "Deck"} s${numbers}`;
        return P.openContent({ editor: "md-view", language: "markdown", title, content: `# ${title}\n\n${rangeText(from, to, undefined, true)}` });
    },
};

// An older Persephone and VS Code have no model.
if (P.aiVision) {
    model.aiVision = {
        kind: "PowerPointBoard",
        summary: "The PowerPoint Viewer board's live model for the open .pptx deck.",
        overview: "Call getStats() first to see how big the deck is, slide by slide.\n"
            + "Read it with getMarkdown(from, to) - titles, outline levels and tables are preserved.\n"
            + "Read getNotes() for the speaker's script, and getCharts() for a chart's real numbers.",
        help: HELP,
        members: MEMBERS,
        summarize: () => ({
            kind: "PowerPointBoard",
            fileName: model.fileName,
            filePath: model.filePath,
            slideCount: model.slideCount,
            isLoaded: model.isLoaded,
            error: model.error,
            hint: deck ? "Call getStats() for the deck's size, slide by slide." : undefined,
        }),
    };
    const exposed = P.aiVision.expose(model);
    onFileChange(() => exposed?.refresh?.());
}

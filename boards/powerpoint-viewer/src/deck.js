// Reads a .pptx: pptx-preview draws its slides, and what it doesn't read comes from the files in the deck.
//
// A deck is a ZIP with XML in it. The library keeps the open ZIP, and what it has read of every slide.

import { isDrawn } from "./chart.js";
import { fontsOf } from "./hooks.js"; // the library calls its hooks as soon as it reads
import { t } from "./i18n.js";
import { attribute, decode, get, named, parseXml } from "./xml.js";

/** Of a drawn slide, in pixels, before any zoom. Its height depends on the deck. */
export const SLIDE_WIDTH = 960;

const PRESENTATION = "ppt/presentation.xml";

/**
 * { slides, width, height, problem, readProperties }. Width and height are in points, as in PowerPoint. `problem` says what couldn't be read when
 * some slides could. Each slide is { number, title, notes, isHidden, element, charts }. Throws when nothing can be read.
 */
export async function readDeck(bytes) {
    const previewer = window.pptxPreview.init(document.createElement("div"), { width: SLIDE_WIDTH, mode: "list" });
    const pptx = await previewer.load(bytes);
    const zip = pptx._zipContents;

    const order = await slideOrder(zip);
    pptx.slides.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
    repair(pptx);

    const problems = pptx.parseError ? [`${pptx.parseError.part}: ${errorText(pptx.parseError.error)}`] : [];
    const slides = pptx.slides.map((slide, i) => {
        try {
            previewer.htmlRender.renderSlide(i);
        } catch (error) {
            console.error(error);
            problems.push(`${slide.name}: ${errorText(error)}`);
        }
        const element = previewer.wrapper.lastElementChild ?? document.createElement("div");
        element.remove();
        finishSlide(slide, element);
        return {
            number: i + 1,
            title: titleOf(slide),
            notes: "",
            isHidden: attribute(slide.source["p:sld"], "show") === "0",
            element,
            charts: chartsOf(slide),
        };
    });
    await Promise.all(slides.map(async (slide, i) => (slide.notes = await readNotes(zip, pptx.slides[i].name).catch(() => ""))));
    return { slides, width: pptx.width, height: pptx.height, problem: problems.join("\n") || undefined, readProperties: () => readProperties(zip) };
}

export const errorText = (error) => error?.message || String(error);

// ---- What the library has read ----

/** The table style that PowerPoint takes by itself, and that other programs name without describing it. */
const MEDIUM_STYLE = "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}";

function mediumStyle(theme, slide) {
    const color = (val, tint) => window.pptxPreview.readColor({ "a:schemeClr": { attrs: { val }, ...(tint && { "a:tint": { attrs: { val: tint * 100000 } } }) } }, theme, slide);
    const line = (width) => ({ width, color: color("lt1") });
    const text = { color: color("dk1") };
    const strong = { tcStyle: { background: color("accent1") }, tcTxStyle: { color: color("lt1"), bold: true } };
    return {
        wholeTbl: { tcStyle: { background: color("accent1", 0.2), border: { left: line(1), right: line(1), top: line(1), bottom: line(1) } }, tcTxStyle: text },
        band1H: { tcStyle: { background: color("accent1", 0.4) } },
        firstRow: { ...strong, tcStyle: { ...strong.tcStyle, border: { bottom: line(3) } } },
        lastRow: { ...strong, tcStyle: { ...strong.tcStyle, border: { top: line(3) } } },
        firstCol: strong,
        lastCol: strong,
    };
}

const FILLS = ["a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:noFill"];

/** A placeholder looks like the one of the layout, or of the master, as far as it doesn't say something else. */
function inheritLook(nodes, parent) {
    for (const node of nodes) {
        if (!(node.idx || node.type) || !node.textBody) continue;
        const model = (node.idx && parent.getNodeByIdx(node.idx)) || (node.type && parent.getNodeByType(node.type));
        const own = node.source["p:spPr"] ?? {};
        if (!model?.textBody) continue;
        if (!FILLS.some((name) => own[name] !== undefined)) node.background = model.background;
        if (own["a:ln"] === undefined) node.border = model.border;
        if (!node.shape) Object.assign(node, { shape: model.shape ?? "rect", prstGeom: model.prstGeom });
    }
}

function repair(pptx) {
    for (const layout of pptx.slideLayouts) inheritLook(layout.nodes, layout.slideMaster);
    for (const slide of pptx.slides) inheritLook(slide.nodes, slide.slideLayout);
    // All that is on a master or a layout belongs to the slide, except the places for its contents.
    for (const { nodes } of [...pptx.slideMaster, ...pptx.slideLayouts]) {
        for (const node of nodes) node.userDrawn = !["p:nvSpPr", "p:nvPicPr", "p:nvGraphicFramePr"].some((name) => get(node.source, name, "p:nvPr", "p:ph") !== undefined);
    }
    for (const [slides, root] of [[pptx.slideLayouts, "p:sldLayout"], [pptx.slides, "p:sld"]]) {
        for (const slide of slides) {
            const background = get(slide.source, root, "p:cSld", "p:bg", "p:bgRef");
            if (background && slide.background.type === "none") slide.background = window.pptxPreview.readColor(background, slide.theme, slide);
        }
    }
    for (const slide of pptx.slides) {
        for (const table of slide.nodes) {
            if (table.props?.tableStyleId !== MEDIUM_STYLE || table.tableStyles.wholeTbl) continue;
            table.tableStyles = mediumStyle(slide.theme, slide);
            table._parseInheritStyles();
        }
    }
}

function finishSlide(slide, element) {
    const { title, text } = fontsOf(slide.theme);
    element.style.setProperty("--pp-title-font", title);
    element.style.setProperty("--pp-font", text);
    const isOff = (source) => attribute(source, "showMasterSp") === "0";
    const onSlide = isOff(slide.source["p:sld"]);
    if (onSlide || isOff(get(slide.slideLayout, "source", "p:sldLayout"))) element.querySelector(".slide-master-wrapper")?.remove();
    if (onSlide) element.querySelector(".slide-layout-wrapper")?.remove();
    // An empty place would look as if there was nothing: a picture such as EMF, a diagram that the deck has no drawing of, a chart of a rare kind.
    const markFailed = (place) => (place.dataset.failed = t("picture.failed"));
    for (const image of element.querySelectorAll("img")) image.addEventListener("error", () => markFailed(image.parentElement), { once: true });
    for (const diagram of element.querySelectorAll(".smart-chart-diagram:empty")) markFailed(diagram);
    const charts = element.querySelectorAll(".slide-wrapper > .chart-node");
    drawnCharts(slide).forEach((isShown, i) => !isShown && markFailed(charts[i]));
}

/** Of each chart, in the order in which they are drawn, whether there is anything of it. */
const drawnCharts = (slide) => chartsOf(slide).sort((a, b) => a.order - b.order).map(isDrawn);

const chartsOf = (slide) => slide.nodes.filter((node) => "options" in node);

function titleOf(slide) {
    for (const node of slide.nodes) {
        if (node.type !== "title" && node.type !== "ctrTitle") continue;
        const lines = node.textBody.paragraphs.map(({ rows }) => rows.map(({ isBr, text }) => (isBr ? " " : decode(text))).join(""));
        const title = lines.join(" ").replace(/\s+/g, " ").trim();
        if (title) return title;
    }
    return "";
}

// ---- What the library doesn't read ----

const readXml = async (zip, path) => parseXml(await zip.file(path).async("string"));

/** The files that a file refers to, by their id: { type, path }. */
async function relationsOf(zip, path) {
    const [, folder, name] = /^(.*\/)([^/]*)$/.exec(path);
    const file = zip.file(`${folder}_rels/${name}.rels`);
    const relations = named(file ? parseXml(await file.async("string")) : new Document(), "Relationship");
    return new Map(
        relations.map((relation) => {
            const target = relation.getAttribute("Target") || "";
            return [relation.getAttribute("Id"), { type: relation.getAttribute("Type")?.split("/").at(-1), path: new URL(target, `http://deck/${folder}`).pathname.slice(1) }];
        }),
    );
}

/** The files of the slides in the order of the deck. Their numbers say only in which order they were made. */
async function slideOrder(zip) {
    const relations = await relationsOf(zip, PRESENTATION);
    return named(await readXml(zip, PRESENTATION), "sldId").map((slide) => relations.get(slide.getAttribute("r:id"))?.path);
}

/** What the speaker has written for themselves. Its file has any number, so only the slide knows which one it is. */
async function readNotes(zip, slidePath) {
    const relation = [...(await relationsOf(zip, slidePath)).values()].find(({ type }) => type === "notesSlide");
    if (!relation) return "";
    const body = named(await readXml(zip, relation.path), "sp").filter((shape) => named(shape, "ph")[0]?.getAttribute("type") === "body");
    const lines = body.flatMap((shape) => named(shape, "p")).map((paragraph) =>
        named(paragraph, "t").length || named(paragraph, "br").length
            ? [...paragraph.getElementsByTagName("*")].map(({ localName, textContent }) => (localName === "t" ? textContent : localName === "br" ? "\n" : "")).join("")
            : "",
    );
    return lines.join("\n").trim();
}

const PROPERTIES = ["title", "subject", "creator", "keywords", "description", "lastModifiedBy", "revision", "created", "modified", "category"];
const PROGRAM = ["Application", "Company", "Slides", "Words", "Paragraphs"];

/** What the program that made the deck has written about it. */
async function readProperties(zip) {
    const properties = {};
    for (const [path, names] of [["docProps/core.xml", PROPERTIES], ["docProps/app.xml", PROGRAM]]) {
        if (!zip.file(path)) continue;
        const file = await readXml(zip, path);
        for (const name of names) {
            const value = named(file, name)[0]?.textContent.trim();
            if (value) properties[name] = value;
        }
    }
    return properties;
}

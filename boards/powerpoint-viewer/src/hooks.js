// What pptx-preview leaves out or gets wrong. The library calls these functions; scripts/pptx-preview.mjs of the repository says where.
//
// `props` are those of the library: what a text, a paragraph or a shape says itself lies over what its layout, its master and the default say.
// So a function writes into them only what the XML really has.

import { chartOptions } from "./chart.js";
import { all, attribute, decode, get } from "./xml.js";

const PICTURES = { svg: "svg+xml", tif: "tiff", jpg: "jpeg" };

/** In the fonts of signs a letter is a picture. The same in letters that every computer has. */
const SIGNS = { "§": "▪", n: "■", l: "●", u: "◆", p: "□", q: "❑", v: "❖", "ü": "✔", "Ø": "➢", "à": "➔", "·": "•" };

const ROMAN = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];

function roman(number) {
    let text = "";
    for (const [value, letters] of ROMAN) for (; number >= value; number -= value) text += letters;
    return text;
}

const letters = (number) => String.fromCharCode(65 + ((number - 1) % 26)).repeat(Math.ceil(number / 26));

/** "alphaLcParenR" is "a)". Nothing for the numbers of other scripts: the library knows some of them. */
function numberText(type, number) {
    const [, kind, around] = /^(arabic|alphaLc|alphaUc|romanLc|romanUc)(Period|ParenR|ParenBoth|Plain)$/.exec(type) ?? [];
    if (!kind) return undefined;
    const upper = kind === "arabic" ? String(number) : kind.startsWith("alpha") ? letters(number) : roman(number);
    const text = kind.endsWith("Lc") ? upper.toLowerCase() : upper;
    return { Period: `${text}.`, ParenR: `${text})`, ParenBoth: `(${text})`, Plain: text }[around];
}

const part = (spacing) => Number(attribute(get(spacing, "a:spcPct"), "val")) / 100000 || undefined;

/** The value only when there is one: nothing must not hide what the master says. */
function put(props, name, value) {
    if (value !== undefined) props[name] = value;
}

const ANCHORS = { ctr: "center", b: "flex-end" };

/** In a diagram the text has a place on the slide, whatever way its shape is turned. */
function placeText(box, { anchor }, { source, offset, extend, rotate }) {
    const place = source["p:txXfrm"];
    const points = (name, which) => Number(attribute(place[name], which)) / 12700;
    const [width, height] = [points("a:ext", "cx"), points("a:ext", "cy")];
    const right = points("a:off", "x") + width / 2 - (offset.x + extend.w / 2);
    const down = points("a:off", "y") + height / 2 - (offset.y + extend.h / 2);
    const angle = (-rotate * Math.PI) / 180; // the box turns with the shape that it lies in
    const left = extend.w / 2 + right * Math.cos(angle) - down * Math.sin(angle) - width / 2;
    const top = extend.h / 2 + right * Math.sin(angle) + down * Math.cos(angle) - height / 2;
    box.style.cssText += `display: flex; flex-direction: column; justify-content: ${ANCHORS[anchor] ?? "flex-start"}; left: ${left}px; top: ${top}px; bottom: auto; width: ${width}px; height: ${height}px; transform: rotate(${(Number(attribute(place, "rot")) || 0) / 60000}deg);`;
}

const hooks = {
    decode,
    chartOptions,

    pictureType: (extension) => "image/" + (PICTURES[extension.toLowerCase()] ?? extension.toLowerCase()),

    altOf: (node) => decode(attribute(get(node.source, "p:nvPicPr", "p:cNvPr"), "descr")),

    /** `frame` cuts off what isn't shown of the picture, and lies in `box`. */
    finishPicture(box, frame, { source, extend, rotate, flipH, flipV, ctx }) {
        box.style.width = `${extend.w}px`;
        box.style.height = `${extend.h}px`;
        const turns = [rotate && `rotate(${rotate}deg)`, flipH && "scaleX(-1)", flipV && "scaleY(-1)"].filter(Boolean);
        if (turns.length) box.style.transform = turns.join(" ");
        const shape = get(source, "p:spPr", "a:prstGeom");
        const kind = attribute(shape, "prst");
        if (kind === "ellipse") frame.style.borderRadius = "50%";
        if (kind === "roundRect") frame.style.borderRadius = `${Math.min(extend.w, extend.h) * ((Number(attribute(all(get(shape, "a:avLst", "a:gd"))[0], "fmla")?.split(" ")[1]) || 16667) / 100000)}px`;
        const line = get(source, "p:spPr", "a:ln");
        if (get(line, "a:solidFill")) frame.style.boxShadow = `0 0 0 ${(Number(attribute(line, "w")) || 9525) / 12700}px ${window.pptxPreview.colorOf(line["a:solidFill"], ctx.theme, ctx)}`;
        const opacity = attribute(get(source, "p:blipFill", "a:blip", "a:alphaModFix"), "amt");
        if (opacity) frame.style.opacity = opacity / 100000;
        return box;
    },

    /** Which of the three styles of a master a placeholder has, by its type. */
    styleOf: (type) => (type === "title" || type === "ctrTitle" ? "titleStyle" : ["dt", "ftr", "sldNum"].includes(type) ? "otherStyle" : "bodyStyle"),

    masterType: (type) => ({ ctrTitle: "title", subTitle: "body", obj: "body" })[type] ?? type,

    /** The texts of a paragraph with its fields. The library puts them in their order. */
    runsOf: (paragraph) => [...all(paragraph["a:r"]), ...all(paragraph["a:fld"])],

    /** `xml` is an <a:pPr>, or one of the levels of a style. */
    readParagraph(xml, props, theme, node) {
        const bullet = attribute(get(xml, "a:buChar"), "char");
        const numbering = get(xml, "a:buAutoNum");
        if (bullet || numbering || get(xml, "a:buNone")) {
            props.buChar = [...decode(bullet)][0] ?? ""; // a diagram has two, of which one is drawn
            props.buAutoNum = attribute(numbering, "type") ?? "";
            props.buStart = Number(attribute(numbering, "startAt")) || 1;
        }
        put(props, "buFont", attribute(get(xml, "a:buFont"), "typeface"));
        put(props, "buSize", Number(attribute(get(xml, "a:buSzPct"), "val")) / 100000 || undefined);
        if (get(xml, "a:buClr")) props.buColor = window.pptxPreview.colorOf(xml["a:buClr"], theme, node);
        put(props, "spaceBeforePart", part(get(xml, "a:spcBef")));
        put(props, "spaceAfterPart", part(get(xml, "a:spcAft")));
        put(props, "linePoints", Number(attribute(get(xml, "a:lnSpc", "a:spcPts"), "val")) / 100 || undefined);
        return props;
    },

    /** `xml` is an <a:rPr>, or the <a:defRPr> of a style. */
    readRun(xml, props, theme) {
        put(props, "typeface", attribute(get(xml, "a:latin"), "typeface") || attribute(get(xml, "a:ea"), "typeface") || undefined);
        if (get(xml, "a:hlinkClick") && attribute(xml["a:hlinkClick"], "r:id")) {
            props.underline = "sng";
            props.color = { type: "solidFill", color: theme.getColor("hlink"), alpha: 1 };
        }
        return props;
    },

    /** "+mj-lt" and "+mn-lt" are the fonts of the theme, for titles and for texts. fontsOf() says which. */
    family(typeface) {
        if (typeface.startsWith("+mj")) return "var(--pp-title-font), sans-serif";
        return typeface.startsWith("+mn") ? "var(--pp-font), sans-serif" : `${JSON.stringify(decode(typeface))}, var(--pp-font), sans-serif`;
    },

    finishRun(span, props) {
        const baseline = Number(props.baseline) || 0;
        if (baseline) {
            span.style.verticalAlign = `${baseline / 1000}%`;
            span.style.fontSize = `${parseFloat(span.style.fontSize || 18) * 0.66}px`;
        }
        if (props.cap === "all") span.style.textTransform = "uppercase";
        if (props.cap === "small") span.style.fontVariantCaps = "small-caps";
        if (Number(props.spc)) span.style.letterSpacing = `${props.spc / 100}px`;
        const lines = [props.underline && props.underline !== "none" && "underline", props.strike && props.strike !== "noStrike" && "line-through"].filter(Boolean);
        if (lines.length) span.style.textDecoration = lines.join(" ");
        return span;
    },

    /** The box with all texts of a shape, which has the size of `place`. */
    finishText(box, props, place, node) {
        if (props.wrap === "none") box.style.whiteSpace = "nowrap";
        if (node.source["p:txXfrm"]) return placeText(box, props, node);
        if (props.vert !== "vert" && props.vert !== "vert270") return;
        box.style.cssText += `display: flex; flex-direction: column; justify-content: ${ANCHORS[props.anchor] ?? "flex-start"}; top: ${place.top}px; bottom: auto; width: ${place.w}px; height: ${place.h}px; writing-mode: vertical-rl;`;
        box.style.transform = props.vert === "vert270" ? "rotate(180deg)" : "none";
    },

    /** The library has put a span for the bullet before the text. */
    finishParagraph(element, props, number) {
        const left = props.marginLeft || 0;
        const indent = Math.max(props.indent || 0, -left);
        element.dataset.level = props.level || 0;
        element.style.paddingLeft = `${left}px`;
        element.style.textIndent = `${indent}px`;
        if (props.linePoints) element.style.lineHeight = `${props.linePoints}px`;
        if (!props.buChar && !props.buAutoNum) return;
        const bullet = element.firstElementChild;
        bullet.className = "pp-bullet";
        if (props.buAutoNum) {
            const at = number + props.buStart - 1;
            bullet.textContent = numberText(props.buAutoNum, at) ?? bullet.textContent;
        } else {
            const isSign = /wingdings|webdings|symbol/i.test(props.buFont ?? "");
            bullet.textContent = isSign ? (SIGNS[props.buChar] ?? "▪") : props.buChar;
        }
        bullet.style.cssText += `display: inline-block; box-sizing: border-box; margin: 0; padding-right: 0.2em; min-width: ${Math.max(0, -indent)}px; text-indent: 0; white-space: pre;`;
        if (props.buColor) bullet.style.color = props.buColor;
        if (props.buSize) bullet.style.fontSize = `${parseFloat(bullet.style.fontSize || 18) * props.buSize}px`;
    },
};

window.pptxHooks = hooks;

/** The fonts of a theme, for titles and for texts. */
export function fontsOf(theme) {
    const fonts = get(theme?.source, "a:theme", "a:themeElements", "a:fontScheme");
    const name = (which) => JSON.stringify(decode(attribute(get(fonts, which, "a:latin"), "typeface")) || "Calibri");
    return { title: name("a:majorFont"), text: name("a:minorFont") };
}

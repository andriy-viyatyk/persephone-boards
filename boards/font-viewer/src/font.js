// Reads a font file. The bytes are never run as anything: opentype.js reads the tables, and the browser draws the preview with the same file.

import { t } from "./i18n.js";

const P = window.persephone;
const MAX_SIZE = 64 * 1024 * 1024;
const SIGNATURES = ["wOF2", "wOFF", "OTTO", "true", "\u0000\u0001\u0000\u0000"];

/**
 * Returns what the page shows: `family`, `style`, `name(key)`, `glyphCount`, `unitsPerEm`, `top` and `bottom` of a line in units,
 * `cssFamily` for the preview, `codesOf` (glyph number to its code points), `blocks`, and `glyph(number)`.
 */
export async function openFont(path) {
    const bytes = await P.readFile(path, { encoding: "binary" });
    if (bytes.byteLength > MAX_SIZE) throw new Error(t("tooLarge"));
    const signature = String.fromCharCode(...bytes.subarray(0, 4));
    if (!SIGNATURES.includes(signature)) throw new Error(t("unsupported"));
    const isCompressed = signature.startsWith("wOF");
    // Bytes 16 to 19 of a WOFF file say how large the font in it is.
    if (isCompressed && bytes.byteLength >= 20 && new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(16) > MAX_SIZE) throw new Error(t("tooLarge"));

    const font = window.opentype.parse(withoutColours(bufferOf(signature === "wOF2" ? await decodeWoff2(bytes) : bytes)));
    const name = (key) => nameOf(font.names, key);
    const codesOf = readCodes(font);
    const { top, bottom } = lineOf(font);
    return {
        family: name("preferredFamily") || name("fontFamily") || path.split(/[\\/]/).pop(),
        style: name("preferredSubfamily") || name("fontSubfamily"),
        name,
        glyphCount: font.numGlyphs,
        unitsPerEm: font.unitsPerEm,
        top,
        bottom,
        cssFamily: await addToPage(bytes),
        codesOf,
        blocks: readBlocks(codesOf),
        glyph: (number) => font.glyphs.get(number),
    };
}

const bufferOf = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

// opentype.js can't read a palette with more than 32,767 colours, as in Segoe UI Emoji, and then fails as a whole. Outlines need no colours,
// and the preview is drawn by the browser from the whole file: so two tables get a name here that nobody looks for.
function withoutColours(buffer) {
    const view = new DataView(buffer);
    const [count, start, step] = view.getUint32(0) === 0x774f4646 /* wOFF */ ? [view.getUint16(12), 44, 20] : [view.getUint16(4), 12, 16];
    for (let at = start; at < start + count * step; at += step) {
        const tag = String.fromCharCode(...new Uint8Array(buffer, at, 4));
        if (tag === "CPAL" || tag === "COLR") view.setUint32(at, 0);
    }
    return buffer;
}

async function addToPage(bytes) {
    const cssFamily = `font-viewer-${crypto.randomUUID()}`; // not the name of the font: one with that name may be installed
    const face = new FontFace(cssFamily, bufferOf(bytes));
    await face.load();
    document.fonts.add(face);
    return cssFamily;
}

async function decodeWoff2(bytes) {
    await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "./lib/woff-lib/woff2-decode.umd.js";
        script.onload = resolve;
        script.onerror = () => reject(new Error(t("decoderError")));
        document.head.append(script);
    });
    const data = await window.woffLib.woff2Decode(bytes);
    if (!data) throw new Error(t("decoderError"));
    return data;
}

// The same names may be there for several systems and in several languages.
function nameOf(names, key) {
    const values = names.windows?.[key] || names.macintosh?.[key] || names.unicode?.[key] || names[key];
    return ((values && (values.en || Object.values(values)[0])) || "").trim();
}

/** Which characters a glyph is for. Most have one, some have several, and some have none. */
function readCodes(font) {
    const codesOf = new Map();
    for (const [key, number] of Object.entries(font.tables.cmap?.glyphIndexMap || {})) {
        const code = Number(key);
        const isCode = Number.isInteger(code) && code >= 0 && code <= 0x10ffff;
        if (!isCode || !Number.isInteger(number) || number <= 0 || number >= font.numGlyphs) continue;
        if (!codesOf.has(number)) codesOf.set(number, []);
        codesOf.get(number).push(code);
    }
    return codesOf;
}

/** The blocks that the font has something of, in the order of Unicode: `name`, `codes` with their glyphs, and `total`, or none outside of all blocks. */
function readBlocks(codesOf) {
    const codes = [...codesOf].flatMap(([number, its]) => its.map((code) => ({ code, number }))).sort((a, b) => a.code - b.code);
    const blocks = new Map();
    for (const entry of codes) {
        const block = blockOf(entry.code);
        const name = block?.[2] ?? t("unassigned");
        if (!blocks.has(name)) blocks.set(name, { name, codes: [], total: block && block[1] - block[0] + 1 });
        blocks.get(name).codes.push(entry);
    }
    return [...blocks.values()];
}

export function blockOf(code) {
    let low = 0;
    let high = window.unicodeBlocks.length - 1;
    while (low <= high) {
        const middle = (low + high) >> 1;
        const block = window.unicodeBlocks[middle];
        if (code < block[0]) high = middle - 1;
        else if (code > block[1]) low = middle + 1;
        else return block;
    }
}

// Some fonts say nothing useful about the height of a line.
function lineOf({ ascender, descender, unitsPerEm }) {
    const height = ascender - descender;
    return height >= unitsPerEm / 2 && height <= unitsPerEm * 3 ? { top: ascender, bottom: descender } : { top: unitsPerEm * 0.8, bottom: unitsPerEm * -0.2 };
}

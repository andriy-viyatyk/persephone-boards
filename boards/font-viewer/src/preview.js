// A text in the font, and beside it what is known about the font.

import { icon } from "../lib/ui-kit/core.js";
import { byId, element, properties, showNumber } from "./elements.js";
import { t } from "./i18n.js";

const P = window.persephone;
const PANGRAM = "The quick brown fox jumps over the lazy dog 0123456789";
const SIZES = [12, 16, 20, 24, 32, 40];
const SIZE = 48;
const KEPT_SAMPLE = "sample";
const KEPT_SIZE = "size";

/** The text and the size are kept for the next font: so one compares several with the same text. */
export async function startPreview(font) {
    const [sample, size] = await Promise.all([P.storage.get(KEPT_SAMPLE).catch(() => ""), P.storage.get(KEPT_SIZE).catch(() => SIZE)]);
    const characters = new Set(font.blocks.flatMap(({ codes }) => codes.map(({ code }) => code)));
    const has = (letter) => characters.has(letter.codePointAt(0));
    const ownSample = sampleOf(font, has);

    byId("sample").value = typeof sample === "string" ? sample : "";
    byId("sample").placeholder = ownSample === PANGRAM ? PANGRAM : t("sample"); // the input can't show the signs of this font
    byId("size").value = size || SIZE;
    byId("preview").style.setProperty("--fv-family", `"${font.cssFamily}"`);

    const showText = () => {
        const text = byId("sample").value || ownSample;
        const missing = [...new Set(text)].filter((letter) => !has(letter) && letter.trim());
        byId("missing").hidden = !missing.length;
        byId("missing").replaceChildren(icon("warning"), element("span", "", t("missing", { characters: missing.join(" ") })));
        byId("large").replaceChildren(...runsOf(text, has));
        byId("lines").replaceChildren(...SIZES.map((pixels) => {
            const line = element("div", "fv-line");
            const shown = element("span");
            shown.append(...runsOf(text, has));
            shown.style.fontSize = `${pixels}px`;
            line.append(element("span", "fv-line-size", String(pixels)), shown);
            return line;
        }));
    };
    const showSize = () => {
        const text = `${byId("size").value} px`;
        byId("size-value").textContent = text;
        byId("size").setAttribute("aria-valuetext", text);
        byId("large").style.fontSize = `${byId("size").value}px`;
    };
    byId("sample").addEventListener("input", showText);
    byId("size").addEventListener("input", showSize);
    byId("sample").addEventListener("change", () => keep(KEPT_SAMPLE, byId("sample").value));
    byId("size").addEventListener("change", () => keep(KEPT_SIZE, Number(byId("size").value)));
    showText();
    showSize();

    byId("metadata").append(properties([
        [t("version"), font.name("version").replace(/^Version\s+/i, "")],
        [t("glyphCount"), showNumber(font.glyphCount)],
        [t("characters"), showNumber(characters.size)],
        [t("units"), showNumber(font.unitsPerEm)],
        [t("designer"), font.name("designer")],
        [t("license"), font.name("license")],
        [t("licenseUrl"), font.name("licenseURL")],
    ]));
}

// What the font doesn't have is drawn in another one by the browser, so it is paler.
function runsOf(text, has) {
    const runs = [];
    for (const letter of text) {
        const isThere = has(letter) || !letter.trim();
        if (runs.at(-1)?.isThere === isThere) runs.at(-1).text += letter;
        else runs.push({ isThere, text: letter });
    }
    return runs.map((run) => (run.isThere ? run.text : element("span", "fv-absent", run.text)));
}

const keep = (key, value) => P.storage.set(key, value).catch(() => {});

// A font of symbols, or of another script, has nothing of the usual text. The browser would show that in another font.
function sampleOf({ blocks, glyph }, has) {
    const letters = [...PANGRAM].filter((letter) => letter !== " ");
    if (letters.filter(has).length > letters.length / 2) return PANGRAM;
    const block = blocks.reduce((best, other) => (other.codes.length > (best?.codes.length ?? 0) ? other : best), undefined);
    const signs = block?.codes.slice(0, 40).filter(({ number }) => glyph(number).path.commands.length) ?? []; // without spaces
    return signs.slice(0, 24).map(({ code }) => String.fromCodePoint(code)).join(" ") || PANGRAM;
}

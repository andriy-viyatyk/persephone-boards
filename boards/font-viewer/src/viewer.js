// Opens the file of the page, and shows one of two views of it: a text in the font, or its glyphs.

import { fillIcons, SegmentedControl, Splitter, startClearButtons, startTooltips } from "../lib/ui-kit/core.js";
import { byId, errorText } from "./elements.js";
import { openFont } from "./font.js";
import { createGlyphs } from "./glyphs.js";
import { t } from "./i18n.js";
import { startPreview } from "./preview.js";

const P = window.persephone;
const PREVIEW = "preview";
const GLYPHS = "glyphs";

fillIcons();
startTooltips();
startClearButtons();

export async function startViewer() {
    showMessage(t("loading"), { isBusy: true });
    try {
        const path = await P.getFilePath();
        if (!path) return showMessage(t("empty"));
        const font = await openFont(path);
        await showFont(font);
        P.setStatusText(`${t("glyphCount")}: ${font.glyphCount}`);
    } catch (error) {
        showMessage(t("error"), { text: errorText(error), tone: "danger" });
    }
}

async function showFont(font) {
    await startPreview(font);
    let glyphName = "";
    let isStarted = false;
    const glyphs = createGlyphs(font, (name) => {
        glyphName = name;
        showTitle();
    });
    const views = new SegmentedControl({
        label: t("title"),
        value: PREVIEW,
        items: [{ value: PREVIEW, label: t("preview"), name: PREVIEW }, { value: GLYPHS, label: t("glyphs"), name: GLYPHS }],
        onChange: showView,
    });
    byId("views").append(views.mount());
    byId("family").textContent = byId("family").title = font.family;
    byId("subtitle").textContent = byId("subtitle").title = font.style;

    function showView(view) {
        for (const id of ["preview", "preview-controls", "metadata"]) byId(id).hidden = view !== PREVIEW;
        for (const id of ["glyphs", "glyph-controls", "glyph", "blocks"]) byId(id).hidden = view !== GLYPHS;
        showTitle();
        if (view === GLYPHS && !isStarted) {
            isStarted = true;
            glyphs.start();
        }
    }
    function showTitle() {
        byId("side-title").textContent = views.value === PREVIEW ? t("information") : glyphName;
    }

    await startSplitters();
    byId("state").hidden = true;
    byId("bar").hidden = byId("viewer").hidden = false;
    showView(PREVIEW);
}

/** The widths are those that the user has left, also in the next font. */
async function startSplitters() {
    const add = async (id, key, defaultSize, resizes) => {
        const size = (await P.storage.get(key).catch(() => 0)) || defaultSize;
        return new Splitter({ label: t("kit.resize"), size, defaultSize, resizes, min: 180, minOther: 220, onChange: (width) => P.storage.set(key, width).catch(() => {}) }).mount();
    };
    const [left, right] = await Promise.all([add("blocks", "blocks-width", 260, "before"), add("side", "details-width", 300, "after")]);
    byId("blocks").after(left);
    byId("side").before(right);
}

function showMessage(title, { text = "", tone = "", isBusy = false } = {}) {
    byId("bar").hidden = byId("viewer").hidden = true;
    byId("state").hidden = false;
    byId("state").dataset.tone = tone;
    byId("state-busy").hidden = !isBusy;
    byId("state-title").textContent = title;
    byId("state-text").textContent = text;
}

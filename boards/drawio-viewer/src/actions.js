// What can be done with the page that is shown: copy it, save it, draw on a copy of it.

import { Menu, notify } from "../lib/ui-kit/core.js";
import { toBase64, toDataUrl, toPng } from "./drawing.js";
import { t } from "./i18n.js";
import { byId, currentDrawing, errorText, file } from "./viewer.js";

const P = window.persephone;
/** Of the pictures in pixels, so that small texts are sharp. */
const SCALE = 2;

const png = async () => (await toPng(currentDrawing(), SCALE)).blob;

/** Says whether it has worked. `run` returns false when the user has changed their mind. */
async function attempt(name, run) {
    try {
        if ((await run()) !== false) notify(t(`toast.${name}.success`), { tone: "success" });
    } catch (error) {
        notify(t(`toast.${name}.error`, { error: errorText(error) }), { tone: "danger" });
    }
}

const copy = () => attempt("copy", async () => P.clipboard.writeImage(new Uint8Array(await (await png()).arrayBuffer())));

async function save(extension, title, kind, content, encoding) {
    const path = await P.saveFileDialog({
        title,
        defaultPath: `${file.name.replace(/\.[^.]+$/, "") || "diagram"}.${extension}`,
        filters: [
            { name: kind, extensions: [extension] },
            { name: t("save.filter.all"), extensions: ["*"] },
        ],
    });
    if (!path) return false;
    await P.writeFile(path, await content(), { encoding });
}

const saveSvg = () => attempt("saveSvg", () => save("svg", t("action.saveSvg"), t("save.filter.svg"), () => `<?xml version="1.0" encoding="UTF-8"?>\n${currentDrawing().svg}`, "utf8"));
const savePng = () => attempt("savePng", () => save("png", t("action.savePng"), t("save.filter.png"), async () => toBase64(await png()), "base64"));

/** As a new drawing. It is a picture there, so the file stays as it is. Throws when it doesn't work. */
export const openInDrawing = async () => P.openRawLink(await toDataUrl(await png()), { editor: "image.edit" });

byId("copy").addEventListener("click", copy);
byId("editdraw").addEventListener("click", () => openInDrawing().catch((error) => notify(t("toast.openDrawing.error", { error: errorText(error) }), { tone: "danger" })));
new Menu({
    button: byId("save"),
    placement: "bottom-end",
    items: [
        { label: t("action.saveSvg"), name: "save-svg", onClick: saveSvg },
        { label: t("action.savePng"), name: "save-png", onClick: savePng },
    ],
});

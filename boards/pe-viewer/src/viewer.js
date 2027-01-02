// Opens the file of the page, and again when the user wants it.

import { errorText } from "./elements.js";
import { startHashes } from "./hashes.js";
import { t } from "./i18n.js";
import { isFileShown, showFile, showMessage, startSplitter } from "./page.js";

const P = window.persephone;
const SIDE_WIDTH = "side-width";

let latest = 0;

export async function startViewer() {
    P.toolbar.set([{ id: "reload", type: "button", title: t("toolbar.reload.title"), icon: { name: "refresh" } }]);
    P.toolbar.onAction(({ id }) => id === "reload" && load());
    void P.storage.get(SIDE_WIDTH).catch(() => 0).then((width) => startSplitter(width, (size) => P.storage.set(SIDE_WIDTH, size).catch(() => {})));
    await load();
}

async function load() {
    const turn = ++latest;
    const isCurrent = () => turn === latest;
    if (!isFileShown()) showMessage(t("state.loading"), { isBusy: true });
    P.toolbar.update([{ id: "reload", disabled: true }]);
    try {
        const path = await P.getFilePath();
        if (!path) return showMessage(t("document.title"), { text: t("state.noFile") });
        const bytes = await P.readFile(path, { encoding: "binary" });
        if (!isCurrent()) return;
        showFile(window.PEParser.parse(bytes), startHashes(bytes, isCurrent), path.split(/[\\/]/).at(-1));
    } catch (error) {
        if (isCurrent()) showMessage(t("state.openError"), { text: errorText(error), tone: "danger" });
    } finally {
        if (isCurrent()) P.toolbar.update([{ id: "reload", disabled: false }]);
    }
}

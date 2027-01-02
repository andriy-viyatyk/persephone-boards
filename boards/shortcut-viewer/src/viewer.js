// Opens the file of the page, and again when the user wants it.

import { errorText } from "./elements.js";
import { t } from "./i18n.js";
import { isFileShown, showFile, showMessage } from "./page.js";

const P = window.persephone;

let latest = 0;

export async function startViewer() {
    P.toolbar.set([{ id: "reload", type: "button", title: t("toolbar.reload.title"), icon: { name: "refresh" } }]);
    P.toolbar.onAction(({ id }) => id === "reload" && load());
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
        if (isCurrent()) showFile(window.LnkParser.parse(bytes), path);
    } catch (error) {
        if (isCurrent()) showMessage(t("state.openError"), { text: error?.message === "NOT_LNK" ? t("error.notLnk") : errorText(error), tone: "danger" });
    } finally {
        if (isCurrent()) P.toolbar.update([{ id: "reload", disabled: false }]);
    }
}

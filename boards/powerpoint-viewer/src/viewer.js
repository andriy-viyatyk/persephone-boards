// Opens the file of the page, and again when the user wants it.

import { notify } from "../lib/ui-kit/core.js";
import { errorText, readDeck } from "./deck.js";
import { t } from "./i18n.js";
import { deck, showDeck, showMessage, startPage } from "./page.js";
import { currentNumber } from "./slides.js";

const P = window.persephone;
/** What the user has chosen, for all decks. */
const CHOICES = ["listWidth", "notesHeight", "notes", "zoom"];
/** The slide, for this tab, when Persephone starts again or the tab goes to another window. Another editor in between deletes it. */
const SLIDE = "slide";

export const file = { path: "", name: "", problem: undefined };

const listeners = [];
/** Calls `listener` whenever another deck is shown, or none. */
export const onFileChange = (listener) => listeners.push(listener);
const changed = () => listeners.forEach((listener) => listener());

let latest = 0;

export async function startViewer() {
    showMessage(t("state.loading"), { isBusy: true });
    P.toolbar.set([{ id: "reload", type: "button", title: t("toolbar.reload.title"), icon: { name: "refresh" } }]);
    P.toolbar.onAction(({ id }) => id === "reload" && load());
    const values = await Promise.all(CHOICES.map((key) => P.storage.get(key).catch(() => undefined)));
    startPage(Object.fromEntries(CHOICES.map((key, i) => [key, values[i]])), {
        onSave: (key, value) => void P.storage.set(key, value).catch(() => {}),
        onSlide: (number) => void P.pageState?.set(SLIDE, String(number)).catch(() => {}),
    });
    await load(Number(await P.pageState?.get(SLIDE).catch(() => "")) || 1); // it holds only texts
}

/** The old deck stays until the new one is there. */
export async function load(number = currentNumber() || 1) {
    const turn = ++latest;
    if (!deck) showMessage(t("state.loading"), { isBusy: true });
    P.toolbar.update([{ id: "reload", disabled: true }]);
    try {
        file.path = (await P.getFilePath()) || "";
        file.name = file.path.split(/[\\/]/).at(-1);
        if (!file.path) return showMessage(t("document.title"), { text: t("state.noFile") });
        const read = await readDeck(await P.readFile(file.path, { encoding: "binary" }));
        if (turn !== latest) return;
        file.problem = read.problem;
        if (read.slides.length) showDeck(read, file.name, number);
        else showMessage(t("state.noSlides"));
        if (file.problem) notify(t("toast.partialError", { error: file.problem }), { tone: "danger" });
    } catch (error) {
        if (turn !== latest) return;
        console.warn(error);
        file.problem = errorText(error);
        showMessage(t("state.openError"), { text: file.problem, tone: "danger" });
    } finally {
        if (turn === latest) {
            P.toolbar.update([{ id: "reload", disabled: false }]);
            changed();
        }
    }
}

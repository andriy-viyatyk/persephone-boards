// What is seen: the list of what is in the file, the details of one of them, or a message in place of both.

import { fillIcons, icon, List, SegmentedControl, Splitter, startClearButtons, startTooltips } from "../lib/ui-kit/core.js";
import { showExtensions, showOverview, showPem, showRequest } from "./certificate.js";
import { byId, dot, element } from "./elements.js";
import { t } from "./i18n.js";

const LIST_WIDTH = 270;
const MANY = 20; // more than that get a search
const VIEWS = { overview: showOverview, extensions: showExtensions, pem: showPem };

fillIcons();
startTooltips();
startClearButtons();

let entries = [];
let site;

/** A list whose rows have a second, lighter line. */
class TwoLineList extends List {
    showItem(row, item) {
        super.showItem(row, item);
        row.classList.add("cv-two-lines");
        row.dataset.line = item.line; // drawn by style.css
    }
}

const list = new TwoLineList({ label: byId("contents-title"), rowHeight: 48, search: byId("search"), onChange: () => showSelected() });
byId("list").append(list.mount());

const views = new SegmentedControl({
    label: t("tabs.aria"),
    value: "overview",
    items: [
        { value: "overview", label: t("tab.overview"), name: "overview" },
        { value: "extensions", label: t("tab.extensions"), name: "extensions" },
        { value: "pem", label: "PEM", name: "pem" },
    ],
    onChange: () => showSelected(),
});
byId("views").append(views.mount());

/** So wide as the user has left it; `onResize` gets each new width. */
export function startSplitter(width, onResize) {
    byId("contents").after(new Splitter({ label: t("kit.resize"), size: width || LIST_WIDTH, defaultSize: LIST_WIDTH, min: 170, minOther: 320, onChange: onResize }).mount());
}

export const isReportShown = () => !byId("report").hidden;

/** `isOrdered`: the order is that of the website. `isUnclear`: the names of issuers give no single order. */
export function showReport(contents, { site: website, isOrdered, isUnclear }) {
    const selected = contents.find((entry) => entry.key === list.value) ?? contents[0];
    entries = contents;
    site = website;
    byId("message").hidden = true;
    byId("report").hidden = false;
    byId("contents").hidden = entries.length < 2;
    byId("search-row").hidden = entries.length <= MANY;
    byId("search").value = "";
    byId("search").dispatchEvent(new Event("input", { bubbles: true }));
    showOrderNote(!isOrdered && entries.filter((entry) => entry.kind === "certificate").length > 1, isUnclear);
    list.update({ items: entries.map(itemOf), value: selected.key });
    showSelected();
}

/** In place of the report. `action` is a button: its text and what it does. */
export function showMessage(title, { text = "", tone = "", isBusy = false, action } = {}) {
    byId("report").hidden = true;
    byId("message").hidden = false;
    byId("message").dataset.tone = tone;
    byId("message-busy").hidden = !isBusy;
    byId("message-title").textContent = title;
    byId("message-text").textContent = text;
    byId("message-action").hidden = !action;
    byId("message-action").textContent = action?.label ?? "";
    byId("message-action").onclick = action?.onClick ?? null;
}

function itemOf({ key, kind, name, record, state }) {
    const isCertificate = kind === "certificate";
    const isQuestionable = state && state.tone !== "success";
    const lines = {
        certificate: () => [isQuestionable && state.text, record.publicKeyDetails].filter(Boolean).join(" · "),
        csr: () => t("input.csr"),
        "private-key": () => t("list.hidden"),
        unsupported: () => t("list.hidden"),
        error: () => t("list.unreadable"),
    };
    const tone = kind === "error" ? "danger" : isQuestionable ? state.tone : "";
    return { value: key, label: name, line: lines[kind](), trailing: tone ? () => dot(tone) : undefined, tooltip: isCertificate || kind === "csr" ? record.subject : undefined };
}

function showOrderNote(isShown, isUnclear) {
    const note = byId("order-note");
    const text = [isUnclear && t("order.warning"), t("order.note")].filter(Boolean).join("\n\n");
    note.hidden = !isShown;
    note.title = text;
    note.setAttribute("aria-label", text);
    note.toggleAttribute("data-unclear", isUnclear);
    note.replaceChildren(icon(isUnclear ? "warning" : "info"));
}

function showSelected() {
    const entry = entries.find(({ key }) => key === list.value) ?? entries[0];
    const isCertificate = entry.kind === "certificate";
    byId("title").textContent = entry.name;
    byId("views").hidden = !isCertificate;
    byId("view").scrollTop = 0;
    byId("view").replaceChildren(...(isCertificate ? VIEWS[views.value](entry, entry === entries[0] ? site : undefined) : entry.kind === "csr" ? showRequest(entry) : [element("p", "", sentence(entry))]));
}

// What is hidden or can't be read. Neither a key nor what the board doesn't know is ever shown.
function sentence({ kind, label, error }) {
    if (kind === "private-key") return t("input.privateKey", { label });
    if (kind === "unsupported") return t("input.unsupported", { label });
    return t("input.parseError", { label, error });
}

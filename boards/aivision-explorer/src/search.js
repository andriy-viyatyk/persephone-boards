// The search in the help of the whole model.

import { texts } from "../lib/ui-kit/core.js";
import { byId } from "./elements.js";
import { t } from "./i18n.js";
import { errorText, searchHelp } from "./model.js";
import { TwoLineList } from "./rows.js";

const MAX_RESULTS = 50;
const PAUSE = 250; // milliseconds without a key before it searches

const query = byId("query");
const note = byId("searchNote");
const busy = byId("searchBusy");
let timer = 0;
/** Another number with each search: an answer that comes late isn't shown. */
let searching = 0;
let onSelect = () => {};

const list = new TwoLineList({ label: t("search.title"), empty: t("search.start"), onChange: (value, item) => onSelect(item.hit.path) });
list.root.dataset.name = "search-results";
byId("results").append(list.mount());

export const onSelectHit = (listener) => (onSelect = listener);
export const focusSearch = () => query.select();
/** What is selected doesn't come from here any more, so that the same result can be chosen again. */
export const clearHit = () => list.value !== null && list.update({ value: null });

/** Without the name of the member, which stands above it. */
const lineOf = ({ origin, matchedLine }) => (origin === "member" ? matchedLine.replace(/^.*? — /, "") : matchedLine);

function showNote(text, tone = "") {
    note.textContent = text;
    note.dataset.tone = tone;
    note.hidden = !text;
}

async function search() {
    const mine = ++searching;
    const text = query.value.trim();
    if (!text) {
        busy.hidden = true;
        showNote("");
        list.update({ items: [], value: null, empty: t("search.start") });
        return;
    }
    busy.hidden = false;
    let hits = [];
    try {
        const answer = await searchHelp(text, MAX_RESULTS);
        if (mine !== searching) return;
        hits = Array.isArray(answer) ? answer : [];
        showNote(hits.filter((hit) => hit.origin === "note").map((hit) => hit.matchedLine).join("\n"));
    } catch (error) {
        if (mine !== searching) return;
        showNote(t("search.failed", { error: errorText(error) }), "danger");
    }
    busy.hidden = true;
    list.update({
        value: null,
        empty: texts.nothingFound,
        items: hits
            .filter((hit) => hit.origin !== "note")
            .map((hit, index) => ({ value: index, label: hit.path, name: hit.path, line: lineOf(hit), tooltip: hit.matchedLine, hit })),
    });
}

query.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(search, query.value.trim() ? PAUSE : 0);
});
query.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
        clearTimeout(timer);
        search();
    } else if (event.key === "ArrowDown" && list.props.items?.length) {
        event.preventDefault();
        list.focus();
    }
});

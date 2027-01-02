// AiVision Explorer: what is selected, and how one gets to it.
//
//   src/model.js     the calls to the host, descriptors, paths        src/tree.js      the model as a tree
//   src/details.js   value, hint, members, invoke and assign          src/search.js    the search in the help
//   src/hint.js      the hint of an agent, made from a descriptor     src/events.js    what happens in the host
//   src/elements.js  small elements, JSON with colours                src/i18n.js      texts
//
// CLAUDE.md says why things are as they are.

import { fillIcons, SegmentedControl, Splitter, startClearButtons, startTooltips } from "./lib/ui-kit/core.js";
import { t, translatePage } from "./src/i18n.js";

translatePage();
fillIcons();
startTooltips();
startClearButtons();

// After that, because they make components of the kit, which take their texts at once.
const { byId } = await import("./src/elements.js");
const model = await import("./src/model.js");
const tree = await import("./src/tree.js");
const search = await import("./src/search.js");
const events = await import("./src/events.js");
const details = await import("./src/details.js");

const WIDTH_KEY = "aivision-explorer.treeWidth";
const panel = byId("navigator");

// ---- the way back ----

/** What was selected, the last one at `at`: { place, nodes, view } or { event }. */
let history = [];
let at = -1;

/** `from`: where the user has chosen it. What is selected elsewhere isn't any more. */
function open(entry, from) {
    if (history[at]?.place) history[at].view = details.currentView();
    if (entry.place?.path !== history[at]?.place?.path || entry.event !== history[at]?.event) {
        history = [...history.slice(0, at + 1), entry];
        at++;
    }
    return show(entry, from);
}

function show(entry, from) {
    byId("back").disabled = at <= 0;
    byId("forward").disabled = at >= history.length - 1;
    if (from !== "search") search.clearHit();
    if (from !== "events") events.clearEvent();
    if (entry.event) return details.showEvent(entry.event);
    if (from !== "tree") tree.selectInTree(entry.place.path, entry.nodes);
    return details.showPlace(entry.place, entry.view);
}

function move(step) {
    if (!history[at + step]) return;
    if (history[at].place) history[at].view = details.currentView();
    at += step;
    show(history[at]);
}

tree.onSelectPlace((place) => open({ place, view: details.currentView() }, "tree"));
details.onOpenPlace((place) => open({ place, nodes: [place.parentPath] }));
details.onPlainValue(tree.redrawTree);
events.onSelectEvent((event) => open({ event }, "events"));

let locating = 0;
search.onSelectHit(async (path) => {
    const mine = ++locating;
    const found = await model.locate(path);
    if (mine === locating) open(found, "search");
});

byId("back").addEventListener("click", () => move(-1));
byId("forward").addEventListener("click", () => move(1));

// ---- tree, search or events ----

let hasEvents = false;
const views = new SegmentedControl({ label: t("views.aria"), size: "small", value: "model", onChange: showView });
byId("navigatorViews").append(views.mount());

function showView(view) {
    panel.dataset.view = view;
    if (view === "search") search.focusSearch();
    if (view === "events" && !hasEvents) {
        hasEvents = true;
        events.startEvents();
    }
}

let width;
try {
    width = Number(localStorage.getItem(WIDTH_KEY)) || undefined;
} catch {
    // then it isn't remembered
}
panel.after(
    new Splitter({
        label: t("resize.aria"),
        size: width ?? 300,
        defaultSize: 300,
        min: 180,
        minOther: 320,
        onChange: (size) => {
            try {
                localStorage.setItem(WIDTH_KEY, String(size));
            } catch {
                // see above
            }
        },
    }).mount(),
);

byId("collapse").addEventListener("click", tree.collapseTree);
byId("refresh").addEventListener("click", refresh);

/** Reads everything that is shown again; what is open stays open, and what is selected stays selected. */
async function refresh() {
    try {
        await tree.refreshTree();
    } catch (error) {
        return showProblem(error);
    }
    if (history[at]?.place) show({ ...history[at], view: details.currentView() });
}

// Ctrl+F is for the search in the help; Alt with an arrow as in a browser.
document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.target.closest?.("[role=dialog]") || byId("explorer").hidden) return;
    if (event.altKey && !event.ctrlKey && !event.shiftKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
        event.preventDefault();
        move(event.key === "ArrowLeft" ? -1 : 1);
    } else if (event.ctrlKey && !event.altKey && !event.shiftKey && event.code === "KeyF" && model.rootHas("helpSearch")) {
        event.preventDefault();
        views.update({ value: "search" });
        showView("search");
    }
});

// ---- start ----

function showMessage(title, text = "", { isBusy = false, tone = "" } = {}) {
    byId("messageTitle").textContent = title;
    byId("messageText").textContent = text;
    byId("messageBusy").hidden = !isBusy;
    byId("retry").hidden = isBusy;
    byId("message").dataset.tone = tone;
    byId("message").hidden = false;
    byId("explorer").hidden = true;
}

function showProblem(error) {
    if (model.isRefused(error)) showMessage(t("trust.title"), `${t("trust.message")}\n${model.errorText(error)}`);
    else showMessage(t("boot.failedTitle"), model.errorText(error), { tone: "danger" });
}

async function start() {
    showMessage(t("boot.connecting"), "", { isBusy: true });
    try {
        await tree.refreshTree();
    } catch (error) {
        return showProblem(error);
    }
    views.update({
        items: [
            { value: "model", label: t("tab.model"), name: "model" },
            // A host may have neither; VS Code has no events, for example.
            ...(model.rootHas("helpSearch") ? [{ value: "search", label: t("tab.search"), name: "search" }] : []),
            ...(model.rootHas("events") ? [{ value: "events", label: t("tab.events"), name: "events" }] : []),
        ],
    });
    byId("message").hidden = true;
    byId("explorer").hidden = false;
    if (at < 0) open({ place: model.rootPlace(), nodes: [model.ROOT] });
}

byId("retry").addEventListener("click", start);
start();

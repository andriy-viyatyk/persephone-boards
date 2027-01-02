// Agent Log Viewer: what is open, and how one gets from one thing to the other.
//
//   src/session-list.js   several sessions: grid, numbers, search        src/chart.js     the tokens of each day
//   src/session-view.js   one session: turns, conversation, find         src/items.js     the parts of a turn
//   src/server.js         the process that reads the logs                src/markdown.js  prompts and answers
//   src/format.js         numbers, dates, prices                         src/i18n.js      texts
//
// CLAUDE.md says why things are as they are.

import { fillIcons, icon, List, Menu, notify, startClearButtons, startTooltips } from "./lib/ui-kit/core.js";
import { t, translatePage } from "./src/i18n.js";

translatePage();
fillIcons();
startTooltips();
startClearButtons();

// After that, because they make components of the kit, which take their texts at once.
const { baseName, byId, element } = await import("./src/format.js");
const { request, startServer } = await import("./src/server.js");
const list = await import("./src/session-list.js");
const view = await import("./src/session-view.js");

const persephone = window.persephone;

/** Claude's and Codex's own folders: { claude: { path, exists }, codex: … } */
let presets = { claude: { path: "", exists: false }, codex: { path: "", exists: false } };
/** What was opened before, the last one first. A source is { paths, kind: "file" | "files" | "folder", label }. */
let recent = [];
let source = null;
/** The session that is shown, with its place, and below it those from which one came to it: a subagent has its parent there. */
let path = [];
/** Another number with each thing that is opened. */
let opening = 0;

// ---- what the page shows ----

const back = byId("back");
const title = byId("title");

function showOnly(...ids) {
    for (const id of ["bar", "summary", "listView", "sessionView", "message"]) byId(id).hidden = !ids.includes(id);
    byId("sessMeta").hidden = !ids.includes("sessionView");
    back.hidden = !(path.length > 1 || (path.length === 1 && source?.kind !== "file"));
}

function setTitle(text, tooltip = text) {
    title.textContent = text;
    title.title = tooltip;
}

/** In place of everything below the bar. `more`: elements below the text. */
function showMessage(heading, text = "", { tone = "", hasBar = Boolean(source), more = [] } = {}) {
    const message = byId("message");
    message.dataset.tone = tone;
    message.replaceChildren(element("strong", "", heading), ...(text ? [element("span", "", text)] : []), ...more);
    showOnly("message", ...(hasBar ? ["bar"] : []));
}

/** Nothing is open yet: where to begin, and what was open before. */
function showStart() {
    const button = (name, label, iconName, onClick, isEnabled = true) => {
        const node = element("button", "pk-button", label);
        node.prepend(icon(iconName));
        node.dataset.name = name;
        node.disabled = !isEnabled;
        node.addEventListener("click", onClick);
        return node;
    };
    const buttons = element("div", "log-buttons");
    buttons.append(
        button("open-claude", t("logs.preset.claude"), "folder", () => openPreset("claude"), presets.claude.exists),
        button("open-codex", t("logs.preset.codex"), "folder", () => openPreset("codex"), presets.codex.exists),
        button("open-folder", t("logs.open.folder"), "folder-open", chooseFolder),
        button("open-files", t("logs.open.files"), "open-file", chooseFiles),
    );
    const more = [buttons];
    if (recent.length) {
        const heading = element("h2", "log-muted", t("logs.recent.title"));
        const before = new List({ label: heading, selectable: false, maxRows: 12, items: recentItems(), onOpenItem: (item) => openSource(item.source) });
        before.root.dataset.name = "recent";
        const box = element("div", "log-recent");
        box.append(heading, before.mount());
        more.push(box);
    }
    showMessage(t("logs.empty.heading"), t("logs.empty.description"), { hasBar: false, more });
}

const nameOf = ({ paths, kind, label }) => label || (kind === "files" ? t("logs.source.files", { count: paths.length }) : paths[0]);
const recentItems = () =>
    recent.map((before, index) => ({
        value: index, label: nameOf(before), icon: before.kind === "folder" ? "folder" : "log", tooltip: before.paths.join("\n"), source: before,
    }));

// ---- open ----

async function openSource(next, { remember = true } = {}) {
    const mine = ++opening;
    list.stopLoading();
    source = next;
    path = [];
    if (remember) request("addRecent", { source: next }).then((answer) => (recent = answer.recent), () => {});
    if (next.kind === "file") return openSession(next.paths[0]);

    view.closeSession();
    setTitle(nameOf(next), next.paths.join("\n"));
    showOnly("bar", "summary", "listView");
    try {
        const count = await list.loadSessions(next.paths);
        if (mine === opening && count === 0) showMessage(t("logs.empty.noLogs", { paths: "" }).trim(), next.paths.join("\n"));
    } catch (error) {
        if (mine === opening) showMessage(t("logs.error.openList"), error.message, { tone: "danger" });
    }
}

/** `parents`: the sessions that the way back leads to. */
async function openSession(file, { parents = [], at = 0 } = {}) {
    const mine = ++opening;
    list.stopLoading();
    path = [...parents, { file, at }];
    setTitle(baseName(file), file);
    showOnly("bar", "sessionView");
    try {
        const header = await view.showSession(file, { at });
        if (!header || mine !== opening) return;
        setTitle(header.title || header.agentName || baseName(file), `${header.title}\n${file}`.trim());
    } catch (error) {
        if (mine === opening) showMessage(t("logs.error.openFile", { file: baseName(file), error: "" }).trim(), error.message, { tone: "danger" });
    }
}

const openPreset = (agent) =>
    openSource({ paths: [presets[agent].path], kind: "folder", label: t(`logs.preset.label.${agent}`, { path: presets[agent].path }) });

async function chooseFiles() {
    const chosen = await persephone.openFileDialog({
        title: t("logs.dialog.openFiles"),
        multiSelections: true,
        filters: [
            { name: t("logs.dialog.sessionLogs"), extensions: ["jsonl"] },
            { name: t("logs.dialog.allFiles"), extensions: ["*"] },
        ],
    });
    const paths = Array.isArray(chosen) ? chosen : chosen ? (chosen.filePaths ?? [chosen]) : [];
    if (paths.length) openSource({ paths, kind: paths.length === 1 ? "file" : "files" });
}

async function chooseFolder() {
    const chosen = await persephone.openFolderDialog({ title: t("logs.dialog.openFolder") });
    const folder = Array.isArray(chosen) ? chosen[0] : (chosen?.filePaths?.[0] ?? chosen);
    if (folder) openSource({ paths: [folder], kind: "folder" });
}

function goBack() {
    const parents = path.slice(0, -1);
    const parent = parents.pop();
    if (parent) return openSession(parent.file, { parents, at: parent.at });
    opening++;
    path = [];
    view.closeSession();
    setTitle(nameOf(source), source.paths.join("\n"));
    showOnly("bar", "summary", "listView");
    list.showAgain();
}

// ---- controls and keys ----

list.onOpenSession((file) => openSession(file));
view.onOpenLog((file) => {
    path.at(-1).at = view.currentTurn();
    openSession(file, { parents: path });
});

back.addEventListener("click", goBack);
byId("reload").addEventListener("click", () => {
    if (path.length) openSession(path.at(-1).file, { parents: path.slice(0, -1), at: view.currentTurn() });
    else if (source) openSource(source, { remember: false });
});
new Menu({
    button: byId("open"),
    placement: "bottom-end",
    items: () => [
        { label: t("logs.preset.claude"), name: "open-claude", icon: "folder", disabled: !presets.claude.exists, onClick: () => openPreset("claude") },
        { label: t("logs.preset.codex"), name: "open-codex", icon: "folder", disabled: !presets.codex.exists, onClick: () => openPreset("codex") },
        { label: t("logs.open.folder"), name: "open-folder", icon: "folder-open", onClick: chooseFolder },
        { label: t("logs.open.files"), name: "open-files", icon: "open-file", onClick: chooseFiles },
        ...recentItems().map((item, index) => ({ label: item.label, icon: item.icon, startGroup: index === 0, onClick: () => openSource(item.source) })),
    ],
});

// Before the list of turns gets the key, in which a letter goes to an item.
document.addEventListener(
    "keydown",
    (event) => {
        if (event.altKey || event.metaKey || event.target.closest?.("[role=dialog], [role=menu]")) return;
        const isInSession = !byId("sessionView").hidden;
        let isHandled = false;
        if (event.ctrlKey) {
            if (event.code !== "KeyF" || event.shiftKey || byId("bar").hidden) return;
            if (isInSession) view.focusFind();
            else if (!byId("listView").hidden) list.focusSearch();
            isHandled = true;
        } else if (isInSession && !event.target.closest?.("input, textarea")) {
            if (event.key === "Backspace" && !back.hidden) {
                goBack();
                isHandled = true;
            } else isHandled = view.handleKey(event.key);
        }
        if (!isHandled) return;
        event.preventDefault();
        event.stopPropagation();
    },
    true,
);

// ---- start ----

function setShowsCost(value) {
    list.setShowsCost(Boolean(value));
    view.setShowsCost(Boolean(value));
}

async function start() {
    try {
        setShowsCost(await persephone.settings.get("showCost"));
        persephone.settings.onChange(({ id, value }) => id === "showCost" && setShowsCost(value));
    } catch {
        // without settings the price stays hidden
    }
    try {
        await startServer((message) => notify(t("logs.error.serverStopped", { error: message }), { tone: "danger" }));
        ({ presets, recent = [] } = await request("hello"));
    } catch (error) {
        showMessage(t("logs.error.startReader", { error: "" }).trim(), error.message, { tone: "danger" });
        return;
    }
    const file = await persephone.getFilePath();
    if (file) openSource({ paths: [file], kind: "file" }, { remember: false });
    else showStart();
}

start();

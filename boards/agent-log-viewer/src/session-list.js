// Several sessions, of a folder or of some files: a grid, its numbers and the tokens of each day.
//
// The grid draws, and this module decides which rows it gets (externalFilter, externalSort): a grouped list has rows for
// the groups, which are no sessions, and which filters and sorting of the grid itself would take apart.

import { AVGrid, columnDisplayText, filterRows } from "../lib/ui-kit/av-grid.js";
import { notify, Select } from "../lib/ui-kit/core.js";
import { showChart } from "./chart.js";
import {
    agentElement, agentText, baseName, byId, costOf, element, formatBytes, formatCost, formatDate, formatDay, formatDuration,
    formatNumber, formatTokens, localDay, tokenParts, tokenTotal,
} from "./format.js";
import { t } from "./i18n.js";
import { request } from "./server.js";

const DEFAULT_SORT = { key: "start", direction: "desc" };
/** The title gets what the other columns leave, so a narrower window shows fewer of them: [below this width, only these]. */
const COLUMNS_BY_WIDTH = [
    [620, ["title", "start"]],
    [900, ["title", "start", "project", "tokens"]],
    [1200, ["title", "start", "project", "tokens", "agent", "turns", "errors", "cost"]],
].map(([width, keys]) => ({ query: matchMedia(`(width < ${width}px)`), keys }));

const search = byId("search");
const searchTexts = byId("searchTexts");
const searchBusy = byId("searchBusy");
const subagents = byId("showSub");
const scanText = byId("scanText");
const scanBar = byId("scanBar");

/** Opens a session; set by app.js. */
let openSession = () => {};
let showsCost = false;

/** One row for each session that was found, by its file. */
let sessions = new Map();
/** Where a text was found: file → { count, snippet }; null when nobody has searched in the texts. */
let hits = null;
let closedGroups = new Set();
/** A number for each scan and each search, so that an old one that still sends something is noticed. */
let scan = 0;
let textSearch = 0;

const isScanning = () => !scanBar.hidden;
const isInTexts = () => searchTexts.getAttribute("aria-pressed") === "true";

// ---- columns ----

const number = (key, width, format, more) => ({
    key, name: t(`logs.column.${key}`), width, dataType: "number", align: "right", filterType: "number",
    formatValue: (column, row) => (row[key] ? format(row[key]) : ""),
    ...more,
});

const columns = () => [
    {
        key: "title", name: t("logs.column.title"), width: "100%", hideable: false, filterType: "text",
        cellClass: ({ row }) => (row.isGroup ? undefined : row.error ? "log-danger" : "log-title-cell"),
        render: ({ row, highlight }) => {
            if (row.isGroup) return `<span class="pk-grid-cell-text">${highlight(row.title)} <span class="log-muted">${formatNumber(row.count)}</span></span>`;
            const hit = hits?.get(row.id);
            const found = hit ? ` <span class="log-muted">${highlight(t("logs.search.snippet", { count: hit.count, snippet: shortSnippet(hit.snippet) }))}</span>` : "";
            return `<span class="pk-grid-cell-text"><span class="log-title">${highlight(row.title)}</span>${found}</span>`;
        },
    },
    { key: "project", name: t("logs.column.project"), width: 135 },
    {
        key: "agent", name: t("logs.agent.title"), width: 125,
        formatValue: (column, row) => (row.isGroup ? "" : agentText(row.header)),
        render: ({ row }) => (row.isGroup ? undefined : agentElement(row.header, "pk-grid-cell-text")),
    },
    { key: "start", name: t("logs.column.started"), width: 190, filterType: "date", formatValue: (column, row) => (row.isGroup ? "" : formatDate(row.start)) },
    number("duration", 85, formatDuration),
    number("turns", 65, formatNumber),
    number("tools", 65, formatNumber),
    number("errors", 70, formatNumber, { cellClass: ({ row }) => (row.errors && !row.isGroup ? "log-danger" : undefined) }),
    number("tokens", 85, formatTokens),
    number("output", 85, formatTokens),
    ...(showsCost ? [number("cost", 100, formatCost)] : []),
    number("size", 75, formatBytes),
].map((column) => ({ ...column, hidden: isLeftOut(column.key) }));

function isLeftOut(key) {
    const shown = COLUMNS_BY_WIDTH.find(({ query }) => query.matches)?.keys;
    return (shown && !shown.includes(key)) || (key === "project" && groupBy.value === "project"); // the group says it already
}

/** The place where the text was found, near the beginning of what is shown: the column has no room for more. */
function shortSnippet(snippet) {
    const at = snippet.toLowerCase().indexOf(search.value.trim().toLowerCase());
    return at > 20 ? "…" + snippet.slice(at - 12) : snippet;
}

function rowOf(header) {
    return {
        id: header.file,
        header,
        error: header.error,
        title: header.error || header.title || header.agentName || t("logs.noPrompt"),
        project: baseName(header.cwd),
        agent: header.format,
        start: header.start || "",
        duration: header.durationMs || 0,
        turns: header.turns || 0,
        tools: header.toolCalls || 0,
        errors: header.errors || 0,
        tokens: tokenTotal(header.tokens),
        output: header.tokens?.output || 0,
        cost: costOf(header.tokensByModel),
        size: header.size || 0,
    };
}

// ---- the grid ----

const groupBy = new Select({
    label: t("logs.group.title"),
    value: "",
    items: [
        { value: "", label: t("logs.group.none") },
        { value: "project", label: t("logs.group.project") },
        { value: "day", label: t("logs.group.day") },
    ],
    onChange: () => {
        closedGroups = new Set();
        grid.applyColumnState([{ key: "project", hidden: isLeftOut("project") }]);
        showRows();
    },
});
byId("groupBy").append(groupBy.mount());
groupBy.root.classList.add("log-group-by");
groupBy.root.dataset.name = "group-by";

const grid = AVGrid.create("#grid", {
    name: "sessions",
    rows: [],
    columns: columns(),
    sort: DEFAULT_SORT,
    filterBar: true,
    externalFilter: true,
    externalSort: true,
    onFiltersChange: () => showRows(),
    onSortChange: () => showRows(),
    onGetOptions: (shown, filters, columnKey) => {
        const column = shown.find(({ key }) => key === columnKey);
        // A filter compares the text that a cell shows, so that is the value here too; the order is that of what is behind it.
        const values = new Map();
        for (const row of filterRows([...sessions.values()], shown, "", filters)) values.set(columnDisplayText(column, row), row[columnKey] ?? "");
        return [...values].sort(([, a], [, b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([text]) => ({ value: text, label: text }));
    },
    onTreeToggle: toggleGroup,
    onCellClick: ({ row }, event) => {
        if (row.isGroup) {
            if (!event.target.closest("button")) toggleGroup(row, closedGroups.has(row.id));
        } else if (event.target.closest(".log-title") && !event.ctrlKey && !event.shiftKey) openSession(row.id);
    },
    onCellDoubleClick: ({ row }) => !row.isGroup && openSession(row.id),
    rowClass: ({ row }) => (row.isGroup ? "log-group" : undefined),
});
AVGrid.createColumnsButton("#columns", { grid, name: "columns" });
for (const { query } of COLUMNS_BY_WIDTH) query.addEventListener("change", () => grid.setColumns(columns()));

grid.root.addEventListener("keydown", (event) => {
    const row = event.key === "Enter" && grid.getFocus() && grid.getSelection()?.rows[0];
    if (!row) return;
    event.preventDefault();
    if (row.isGroup) toggleGroup(row, closedGroups.has(row.id));
    else openSession(row.id);
});

function toggleGroup(row, isOpen) {
    if (isOpen) closedGroups.delete(row.id);
    else closedGroups.add(row.id);
    showRows();
}

/** In the order of a column; an array of rows, sessions or groups. */
function sorted(rows) {
    const { key, direction } = grid.getSort() ?? DEFAULT_SORT;
    const sign = direction === "asc" ? 1 : -1;
    const valueOf = (row) => (typeof row[key] === "string" ? row[key].toLowerCase() : (row[key] ?? -1));
    return [...rows].sort((a, b) => (valueOf(a) < valueOf(b) ? -sign : valueOf(a) > valueOf(b) ? sign : 0));
}

/** A row for each project or day, with the sums of its sessions, and below it the sessions while it is open. */
function grouped(rows) {
    const isByDay = groupBy.value === "day";
    const groups = new Map();
    for (const row of rows) {
        const key = isByDay ? localDay(row.start) : (row.header.cwd || "").toLowerCase();
        const title = isByDay ? formatDay(row.start) || t("logs.noDate") : row.header.cwd || t("logs.noProject");
        if (!groups.has(key)) {
            // `duration` stays 0: sessions beside each other would be counted twice.
            groups.set(key, {
                id: `group:${key}`, isGroup: true, title, members: [], count: 0, project: "", agent: "", start: "", duration: 0,
                turns: 0, tools: 0, errors: 0, tokens: 0, output: 0, cost: null, size: 0,
            });
        }
        const group = groups.get(key);
        group.members.push(row);
        group.count++;
        if (row.start > group.start) group.start = row.start;
        for (const part of ["turns", "tools", "errors", "tokens", "output", "size"]) group[part] += row[part];
        if (row.cost !== null) group.cost = (group.cost ?? 0) + row.cost;
    }
    return sorted(groups.values()).flatMap((group) => (closedGroups.has(group.id) ? [group] : [group, ...sorted(group.members)]));
}

/** The sessions that pass the search, the filters of the grid, and the button for subagents. */
function visibleSessions() {
    let rows = [...sessions.values()];
    if (subagents.getAttribute("aria-pressed") !== "true") rows = rows.filter((row) => !row.header.isSubagent);
    if (hits) rows = rows.filter((row) => hits.has(row.id));
    rows = filterRows(rows, grid.getColumns(), "", grid.getFilters());
    return isInTexts() ? rows : filterRows(rows, SEARCHED, search.value);
}
const SEARCHED = ["title", "cwd", "file"].map((part) => ({ key: part, formatValue: (column, row) => (part === "title" ? row.title : row.header[part] || "") }));

function showRows() {
    const rows = visibleSessions();
    const isGrouped = Boolean(groupBy.value);
    grid.update({
        rows: isGrouped ? grouped(rows) : sorted(rows),
        highlightString: search.value,
        treeColumn: isGrouped
            ? { key: "title", depth: (row) => (row.isGroup ? 0 : 1), hasChildren: (row) => row.isGroup, expanded: (row) => !closedGroups.has(row.id) }
            : undefined,
    });
    byId("noSessions").hidden = rows.length > 0 || isScanning();
    showTotals(rows);
    showChart(rows.map((row) => row.header));
}

function showTotals(rows) {
    const sum = (part) => rows.reduce((total, row) => total + (row[part] || 0), 0);
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const { header } of rows) for (const part in tokens) tokens[part] += header.tokens?.[part] || 0;
    const all = sessions.size;
    const values = [
        [t("logs.sessions"), formatNumber(rows.length), rows.length === all ? "" : t("logs.sessions.ofAll", { shown: formatNumber(rows.length), all: formatNumber(all) })],
        [t("logs.column.turns"), formatNumber(sum("turns"))],
        [t("logs.column.tools"), formatNumber(sum("tools"))],
        [t("logs.column.errors"), formatNumber(sum("errors"))],
        [t("logs.tokens.input"), formatTokens(tokens.input), formatNumber(tokens.input)],
        [t("logs.column.output"), formatTokens(tokens.output), formatNumber(tokens.output)],
        [t("logs.tokens.cacheRead"), formatTokens(tokens.cacheRead), formatNumber(tokens.cacheRead)],
        [t("logs.tokens.cacheWrite"), formatTokens(tokens.cacheWrite), formatNumber(tokens.cacheWrite)],
    ];
    if (showsCost) values.push([t("logs.column.cost"), rows.some((row) => row.cost !== null) ? formatCost(sum("cost")) : "—", t("logs.cost.estimated")]);
    byId("totals").replaceChildren(
        ...values.map(([label, value, tooltip]) => {
            const pair = element("div");
            pair.append(element("dt", "", label), element("dd", "", value));
            if (tooltip) pair.title = tooltip;
            return pair;
        }),
    );
}

// ---- reading a folder ----

/** Reads the sessions of files and folders. What is there already is shown while the rest is read. Resolves with their number, or null when another scan has begun. */
export async function loadSessions(paths) {
    const mine = ++scan;
    sessions = new Map();
    clearSearch();
    grid.clearFilters();
    showRows();
    showScan(0, 0);
    try {
        const answer = await request("scan", { sources: paths }, (event) => {
            if (mine !== scan) return;
            if (event.ev === "scanBatch") {
                for (const { header } of event.summaries) sessions.set(header.file, rowOf(header));
                showScan(event.done, event.total);
                showRows();
            } else if (event.total) scanBar.value = event.done / event.total;
        });
        return mine === scan && !answer.cancelled ? sessions.size : null;
    } finally {
        if (mine === scan) {
            scanBar.hidden = true;
            scanText.textContent = "";
            showRows();
        }
    }
}

function showScan(done, total) {
    scanBar.hidden = false;
    if (total) scanBar.value = done / total;
    else scanBar.removeAttribute("value");
    scanText.textContent = total ? t("logs.progress.sessions", { done: formatNumber(done), total: formatNumber(total) }) : t("logs.progress.reading");
}

/** Another thing is opened: a scan or a search that still runs is of no use any more. */
export function stopLoading() {
    if (!scanBar.hidden || !searchBusy.hidden) request("cancel").catch(() => {});
    scan++;
    textSearch++;
    scanBar.hidden = searchBusy.hidden = true;
    scanText.textContent = "";
}

// ---- search ----

/** By title, project and path with each key, or in the prompts and answers of all files with Enter. */
function showSearchMode() {
    search.placeholder = t(isInTexts() ? "logs.search.placeholder" : "logs.filter.placeholder");
    search.title = isInTexts() ? t("logs.search.title") : "";
    search.setAttribute("aria-label", search.placeholder);
}

function clearSearch() {
    search.value = "";
    hits = null;
    textSearch++;
    searchBusy.hidden = true;
}

async function searchInTexts() {
    const query = search.value.trim();
    const mine = ++textSearch;
    hits = null;
    if (!query) return showRows();
    searchBusy.hidden = false;
    try {
        const files = [...sessions.values()].filter((row) => !row.error).map((row) => row.id);
        const { results, cancelled } = await request("search", { files, query }, (event) => {
            if (mine === textSearch) scanText.textContent = t("logs.progress.files", { done: formatNumber(event.done), total: formatNumber(event.total) });
        });
        if (mine !== textSearch || cancelled) return;
        hits = new Map(results.map((result) => [result.file, result]));
        showRows();
    } catch (error) {
        if (mine === textSearch) notify(error.message, { tone: "danger" });
    } finally {
        if (mine === textSearch) {
            searchBusy.hidden = true;
            scanText.textContent = "";
        }
    }
}


search.addEventListener("input", () => {
    if (!isInTexts()) showRows();
    else if (!search.value) searchInTexts(); // nothing is searched: all sessions again
});
search.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && isInTexts() && !isScanning()) searchInTexts(); // the server does one of both at a time
});
searchTexts.addEventListener("click", () => {
    searchTexts.setAttribute("aria-pressed", String(!isInTexts()));
    showSearchMode();
    hits = null;
    textSearch++;
    searchBusy.hidden = true;
    showRows();
    search.focus();
});
subagents.addEventListener("click", () => {
    subagents.setAttribute("aria-pressed", String(subagents.getAttribute("aria-pressed") !== "true"));
    showRows();
});

// ---- for app.js ----

showSearchMode();

export const onOpenSession = (callback) => (openSession = callback);
export const focusSearch = () => search.select();

export function setShowsCost(value) {
    showsCost = value;
    grid.setColumns(columns());
    showRows();
}

/** The list is seen again after a session. Hidden, the grid draws nothing. */
export function showAgain() {
    showRows();
    grid.revalidate();
    grid.focus();
}

import { el, registerAction, report, run, state, t, visibleTab } from "./board-context.js";
import { closeTab, fitTerminal, openDefaultTab, openShellChoice, restartTab } from "./terminal-tab.js";
import { setPanelWidth } from "./page-state.js";
import { showRestart } from "./toolbar.js";

function createRow(tab, index) {
  const row = document.createElement("div");
  row.className = `tab-row${tab.id === state.selected ? " active" : ""}`;
  row.draggable = true;
  row.tabIndex = tab.id === state.selected ? 0 : -1;
  row.setAttribute("role", "option");
  row.setAttribute("aria-selected", String(tab.id === state.selected));
  row.dataset.id = tab.id;

  const icon = document.createElement("span");
  icon.className = "shell-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = "›_";

  const title = document.createElement("span");
  title.className = "tab-title";
  title.textContent = `${tab.title || tab.fallbackLabel || t("tab.terminal")}`
    + ((tab.pendingWaits || 0) > 0 || tab.runPending ? ` · ${t("agent.working")}` : "");
  title.title = title.textContent;

  const indicator = document.createElement("span");
  indicator.className = `tab-state ${tab.status}`;
  indicator.setAttribute("aria-label", tabStateLabel(tab.status));

  const close = document.createElement("button");
  close.className = "tab-close";
  close.type = "button";
  close.textContent = "×";
  close.setAttribute("aria-label", t("action.closeTab", { title: title.textContent }));
  close.addEventListener("click", (event) => {
    event.stopPropagation();
    void closeTab(tab.id);
  });

  row.append(icon, title, indicator, close);
  row.addEventListener("click", () => activateTab(tab.id));
  row.addEventListener("keydown", (event) => onRowKey(event, index));
  row.addEventListener("dragstart", (event) => {
    event.dataTransfer?.setData("text/plain", tab.id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  });
  row.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  });
  row.addEventListener("drop", (event) => {
    event.preventDefault();
    const from = state.tabs.findIndex((item) =>
      item.id === event.dataTransfer?.getData("text/plain"));
    if (from >= 0) reorder(from, index);
  });
  return row;
}

function tabStateLabel(status) {
  if (status === "ended") return t("state.ended");
  if (status === "running") return t("state.running");
  return t("state.starting");
}

export function renderTabs() {
  el.rows.replaceChildren();
  state.tabs.forEach((tab, index) => el.rows.append(createRow(tab, index)));
  el.empty.hidden = !state.binding || state.tabs.length > 0;
  const selected = visibleTab();
  showRestart(selected?.status === "ended");
}

export function renderApp() {
  run("renderBinding");
  renderTabs();
  for (const tab of state.tabs) {
    if (tab.host) tab.host.hidden = tab.id !== state.selected;
  }
  const selected = visibleTab();
  if (selected) tabVisible(selected);
}

function tabVisible(tab) {
  requestAnimationFrame(() => fitTerminal(tab));
}

export function activateTab(id) {
  state.selected = id;
  renderApp();
  const tab = visibleTab();
  if (tab) {
    if (!tab.term) {
      run("createRestoredTerminal", tab);
    }
    tabVisible(tab);
    tab.term?.focus();
  }
  void run("savePageState");
}

function reorder(from, to) {
  if (from === to || from < 0 || to < 0) return;
  const [tab] = state.tabs.splice(from, 1);
  state.tabs.splice(to, 0, tab);
  renderTabs();
  void run("savePageState");
}

function onRowKey(event, index) {
  if (event.ctrlKey && event.key === "ArrowUp" && index > 0) {
    event.preventDefault();
    reorder(index, index - 1);
    el.rows.children[index - 1]?.focus();
  } else if (event.ctrlKey && event.key === "ArrowDown" && index < state.tabs.length - 1) {
    event.preventDefault();
    reorder(index, index + 1);
    el.rows.children[index + 1]?.focus();
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    const next = (index + step + state.tabs.length) % state.tabs.length;
    activateTab(state.tabs[next].id);
    el.rows.children[next]?.focus();
  } else if (event.key === "Delete") {
    event.preventDefault();
    void closeTab(state.tabs[index].id);
  }
}

export function selectRelative(delta) {
  if (!state.tabs.length) return;
  const index = state.tabs.findIndex((tab) => tab.id === state.selected);
  const next = (index + delta + state.tabs.length) % state.tabs.length;
  activateTab(state.tabs[next].id);
}

export function connectTabListEvents() {
  el.newTab.addEventListener("click", () => void openDefaultTab());
  el.newTabMenu.addEventListener("click", () => void openShellChoice(el.newTabMenu));
  document.querySelector(".empty-new").addEventListener("click", () => void openDefaultTab());
  // Restart and Find are Persephone toolbar controls (toolbar.js); their actions arrive through run().
  registerAction("restartSelected", () => void restartTab(visibleTab()));
  registerAction("openSearch", openSearch);
  el.searchPrev.addEventListener("click", () => search("prev"));
  el.searchNext.addEventListener("click", () => search("next"));
  el.searchClose.addEventListener("click", closeSearch);
  el.searchInput.addEventListener("keydown", onSearchKey);
  document.addEventListener("keydown", onBoardKey);
  connectSplitter();
}

function openSearch() {
  el.search.hidden = false;
  el.searchInput.focus();
}

function closeSearch() {
  el.search.hidden = true;
  visibleTab()?.term?.focus();
}

function onSearchKey(event) {
  if (event.key === "Enter") search(event.shiftKey ? "prev" : "next");
  if (event.key === "Escape") closeSearch();
}

function onBoardKey(event) {
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "f") {
    event.preventDefault();
    openSearch();
  }
}

function search(direction) {
  const tab = visibleTab();
  if (!tab?.search) return;
  const query = el.searchInput.value;
  if (!query) return;
  const method = direction === "prev" ? "findPrevious" : "findNext";
  tab.search[method](query, { caseSensitive: false, regex: false });
}

function connectSplitter() {
  let drag = null;
  el.splitter.addEventListener("pointerdown", (event) => {
    drag = { x: event.clientX, width: state.width };
    el.splitter.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  el.splitter.addEventListener("pointermove", (event) => {
    if (drag) setPanelWidth(drag.width + event.clientX - drag.x);
  });
  el.splitter.addEventListener("pointerup", () => {
    if (!drag) return;
    drag = null;
    void run("savePageState");
  });
  el.splitter.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 12 : -12;
    setPanelWidth(state.width + direction);
    void run("savePageState");
  });
}

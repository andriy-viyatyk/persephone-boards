import { P, report, state, t } from "./board-context.js";

const STATE_KEY = "terminal-page-v1";

function validState(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.tabs) || value.tabs.length > 100) {
    return false;
  }
  if (value.width !== undefined
      && (!Number.isFinite(value.width) || value.width < 180 || value.width > 520)) {
    return false;
  }
  return value.tabs.every((tab) => tab
    && typeof tab.id === "string"
    && typeof tab.shellId === "string"
    && typeof tab.title === "string");
}

function snapshot() {
  return {
    version: 1,
    binding: state.binding ? { ...state.binding } : null,
    tabs: state.tabs.map((tab) => ({
      id: tab.id,
      shellId: tab.shellId || "",
      title: tab.title || tab.fallbackLabel || "",
      fallbackLabel: tab.fallbackLabel || "",
    })),
    selected: state.selected,
    width: state.width,
  };
}

export function savePageState() {
  const serialized = JSON.stringify(snapshot());
  state.writeState = state.writeState
    .catch(() => {})
    .then(() => P.pageState.set(STATE_KEY, serialized))
    .catch((error) => report(t("error.saveState", { detail: error.message }), "error"));
  return state.writeState;
}

export function setPanelWidth(width) {
  state.width = Math.max(180, Math.min(520, Math.round(width)));
  document.documentElement.style.setProperty("--panel-width", `${state.width}px`);
}

export async function restorePageState() {
  let raw;
  try {
    raw = await P.pageState.get(STATE_KEY);
  } catch {
    return;
  }
  if (!raw) return;

  try {
    const saved = JSON.parse(raw);
    if (!validState(saved)) throw new Error("invalid-shape");
    state.binding = saved.binding && typeof saved.binding.provider === "string"
      ? saved.binding
      : null;
    setPanelWidth(saved.width || 240);
    state.tabs = saved.tabs.map((tab) => ({
      id: tab.id,
      shellId: tab.shellId || "",
      title: tab.title || tab.fallbackLabel || t("tab.ended"),
      fallbackLabel: tab.fallbackLabel || tab.title || t("tab.ended"),
      status: "ended",
      generation: 0,
      opened: null,
      exitReceived: true,
      term: null,
      addons: [],
      channel: null,
      disposers: [],
      outstanding: 0,
      queuedInput: 0,
      flowPaused: false,
      writeQueue: Promise.resolve(),
      live: false,
    }));
    state.selected = state.tabs.some((tab) => tab.id === saved.selected)
      ? saved.selected
      : state.tabs[0]?.id || null;
  } catch {
    report(t("error.invalidState"), "error");
  }
}

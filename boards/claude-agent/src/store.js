// What the page knows: the engines and what they can do, the stored sessions, and the views that are open.
import { element, $ } from "./dom.js";

export const state = {
  setup: null,
  descriptions: new Map(),
  catalog: [],
  profiles: [],
  defaultProvider: "",
  description: null,
  models: [{ id: "", label: "Default", efforts: [] }],
  defaults: {},
  commands: [],
  sessions: [],
  allSessions: [],
  groupIndex: [],
  sessionsLoaded: false,
};

// ── Sessions of the list ───────────────────────────────────────────────────
export const sessionsByKey = new Map();
export const viewKey = (id, provider) => `${provider || ""}\u0000${id || ""}`;
export const sessionFor = (id, provider = "") =>
  provider ? sessionsByKey.get(viewKey(id, provider)) : state.sessions.find((item) => item.id === id);
export const groupOf = (mainSessionId) => state.groupIndex.find((group) => group.mainSessionId === mainSessionId);
export const participantSessionIds = () =>
  new Set(state.groupIndex.flatMap((group) => group.participants.map((participant) => participant.sessionId).filter(Boolean)));

// ── Session views ──────────────────────────────────────────────────────────
// Each session the page holds is a view: its own transcript, channel and turn state. Live views (the board runs
// their agent process) keep running while another view is shown, like terminal tabs. A view that is only being
// read is dropped when you leave it and reloaded from its transcript the next time it opens.
export const views = new Set();
export const viewsByKey = new Map();
/** The view on the screen. Other modules read it; only showView() changes it. */
export let current = null;
export function setCurrent(view) {
  current = view;
}

export function viewFor(id, provider = "") {
  if (!id) return null;
  return (provider ? viewsByKey.get(viewKey(id, provider)) : [...views].find((view) => view.id === id)) || null;
}

/** What a transcript needs, also that of a subagent: appendEntries() and receiveHistoryImage() use all of it. */
export function createTranscript() {
  const messages = element("div", "messages");
  messages.hidden = true;
  $("#views").append(messages);
  return {
    messages,
    viewers: new Map(),
    tools: new Map(),
    transcriptEntries: [],
    groupMessages: [],
    historyImages: new Map(),
    renderedUserMessages: new Map(),
    scrollTop: 0,
    follow: null,
  };
}

export function createView(item = {}) {
  const provider = item.provider || current?.provider || state.defaultProvider || "";
  const view = {
    ...createTranscript(),
    id: item.id || "",
    provider,
    description: state.descriptions.get(provider) || null,
    cwd: item.cwd || "",
    title: cleanSessionTitle(item.title),
    channel: null,
    live: false,
    busy: false,
    terminalPreparing: false,
    pendingPrompt: null,
    liveWaiters: [],
    controls: new Map(),
    approvals: new Map(),
    historyLoaded: !item.id,
    historyTask: null,
    promptTask: null,
    historyToken: 0,
    turnOutcome: null,
    replyAfterTool: false,
    turnReply: "",
    turnStartedAt: "",
    turnEndedAt: "",
    turnError: "",
    stream: null,
    lastText: "",
    thinkingNode: null,
    commandTurn: false,
    steers: new Map(),
    footer: null,
    usage: null,
    sessionCost: 0,
    statusText: "",
    statusBusy: false,
    error: "",
    draft: "",
    imageDraft: [],
    imageJobs: 0,
    imageTask: Promise.resolve(),
    imageGeneration: 0,
    outboundImages: new Map(),
    unread: false,
    stick: true,
    agents: [],
    agentsChannel: null,
    selectedAgentId: "",
    agentViews: new Map(),
    groupMain: false,
    groupMode: false,
    groupLoading: false,
    groupProfiles: [],
    groupParticipants: [],
    readOnlyParticipant: item.participant || null,
    model: item.model || "",
    effort: item.effort || "",
    mode: "",
    defaults: null,
  };
  views.add(view);
  if (view.id) viewsByKey.set(viewKey(view.id, view.provider), view);
  return view;
}

/** Only the shown view scrolls: the main chat, or the subagent chat selected in it. */
export function isShown(view) {
  if (!current) return false;
  return current.selectedAgentId ? current.agentViews.get(current.selectedAgentId) === view : view === current;
}
export const isLive = (view) => Boolean(view?.channel && view.live);

// ── Engines ────────────────────────────────────────────────────────────────
export function capabilities(view = current) {
  return view?.description?.capabilities || state.description?.capabilities || {};
}
export function providerDescription(view = current) {
  return view?.description || state.description || {};
}
export const engineName = (description) => description?.providerLabel || t(description?.providerLabelKey || "provider.claude");

/** An engine's icon (icons/<icon>.svg, drawn as a mask in its iconColor), or a dot when its description has none. */
export function engineIcon(description, { live = false, group = false } = {}) {
  const name = group ? "group" : /^[a-z0-9-]{1,40}$/.test(description?.icon || "") ? description.icon : "";
  const marker = element("span", name ? "engine-icon" : "pk-dot");
  if (live) marker.dataset.live = "";
  if (group) {
    marker.setAttribute("role", "img");
    marker.setAttribute("aria-label", t("group.iconLabel"));
  }
  if (name) marker.style.setProperty("--chat-engine-icon", `url("icons/${name}.svg")`);
  if (name && /^#[0-9a-f]{6}$/i.test(description?.iconColor || "")) marker.style.setProperty("--chat-engine-color", description.iconColor);
  return marker;
}

// ── Voice assistant instructions in a user message: shown apart from it, and left out of titles ──
export function splitAgentChatInstructions(text) {
  const value = String(text || "");
  const match = /^(<agent-chat-instructions(?:\s+[^>]*)?>[\s\S]*?<\/agent-chat-instructions>)\s*/.exec(value);
  if (!match) return { text: value, block: "", instructions: "" };
  const openingTag = match[1].slice(0, match[1].indexOf(">"));
  return { text: value.slice(match[0].length), block: match[1], instructions: /\brevoked="true"/.test(openingTag) ? "removed" : "added" };
}
export const stripAgentChatInstructions = (text) => splitAgentChatInstructions(text).text;
export function cleanSessionTitle(text) {
  const clean = stripAgentChatInstructions(text);
  return clean.startsWith("<agent-chat-instructions") ? "" : clean;
}

// The sidebar: folders with their sessions and the agents of a group chat, the search, and the subagents of the open chat.
import { List, Splitter, Tree, hasWords, icon, searchWords } from "../lib/ui-kit/core.js";
import { $, dot, element, folderKey, folderName, formatWhen, formatWhenExact, iconButton, spinner, textButton } from "./dom.js";
import { focusPrompt } from "./composer.js";
import { findInChat } from "./find.js";
import { showChat } from "./layout.js";
import { onPrefChange, prefs, prefsRestored } from "./prefs.js";
import { closeChannel, discovery } from "./service.js";
import { folderMenu, sessionMenu } from "./session-menus.js";
import {
  isDeleted,
  openParticipantSession,
  openStoredSession,
  showAgentTranscript,
  showMainTranscript,
  showNewSession,
} from "./sessions.js";
import { renderTitle, reportWorking, showError } from "./status.js";
import { renderAuthorIcons, removeParticipant } from "./transcript.js";
import {
  capabilities,
  cleanSessionTitle,
  current,
  engineIcon,
  engineName,
  groupOf,
  isLive,
  participantSessionIds,
  sessionsByKey,
  state,
  viewFor,
  viewKey,
  views,
} from "./store.js";
import { isWakeSession, syncWakeStatus } from "./wake.js";

// ── Width ──────────────────────────────────────────────────────────────────
const SIDEBAR_WIDTH = 280;
const SIDEBAR_MIN = 180;
const splitter = new Splitter({
  label: t("resizeSidebar"),
  size: prefs.read("sidebar-width", SIDEBAR_WIDTH),
  defaultSize: SIDEBAR_WIDTH,
  min: SIDEBAR_MIN,
  minOther: 320,
  onChange: (size) => prefs.write("sidebar-width", size),
});
$("#sidebar").after(splitter.mount());
void prefsRestored.then(() => splitter.update({ size: prefs.read("sidebar-width", SIDEBAR_WIDTH) }));
onPrefChange((name) => {
  if (name === "sidebar-width") splitter.update({ size: prefs.read(name, SIDEBAR_WIDTH) });
});

// ── Search ─────────────────────────────────────────────────────────────────
// The tree finds the words in the names of the sessions while the user types. With "Search in chats" the service also
// searches the stored messages; those sessions join the others when its answer comes. Nothing of it is remembered.
const SEARCH_DEBOUNCE_MS = 250;
const searchInput = $("#session-search");
const searchInChats = $("#session-search-chats");
const search = { inChats: false, matches: null, isPending: false, timer: 0, channel: null, seq: 0 };
const searchQuery = () => searchInput.value.trim();
export const isSearching = () => Boolean(searchQuery());

/** A spinner in the field while the chats are searched, and in place of “Nothing found” as long as that isn't sure. */
function showPending(isPending) {
  search.isPending = isPending;
  $("#search-progress").hidden = !isPending;
  showLoading();
}
function showLoading() {
  const words = searchWords(searchQuery());
  const isNamed = ({ title, cwd }) => hasWords(cleanSessionTitle(title), words) || hasWords(folderName(cwd), words);
  tree.update({ loading: !state.sessionsLoaded || (search.isPending && !state.sessions.some(isNamed)) });
}

/** `isSameText`: again, because the list has changed: the earlier answer stays until the new one is there. */
function scheduleChatSearch({ isSameText = false } = {}) {
  if (isSameText && search.isPending) return; // the first search of long chats may take half a minute: it goes on
  clearTimeout(search.timer);
  const seq = ++search.seq;
  closeChannel(search.channel);
  search.channel = null;
  if (!isSameText) search.matches = null;
  const query = searchQuery();
  const isPending = Boolean(search.inChats && query);
  showPending(isPending && !isSameText);
  if (isPending) search.timer = setTimeout(() => void runChatSearch(seq, query), SEARCH_DEBOUNCE_MS);
}
async function runChatSearch(seq, query) {
  const sessions = state.sessions.filter((item) => item.id).map((item) => ({ provider: item.provider, id: item.id }));
  const finish = () => {
    if (seq !== search.seq) return;
    showPending(false);
    tree.refresh();
  };
  let channel;
  try {
    channel = await persephone.service.openChannel({ type: "search-sessions", query, sessions });
  } catch (error) {
    finish();
    showError(error.message);
    return;
  }
  if (seq !== search.seq) {
    closeChannel(channel);
    return;
  }
  search.channel = channel;
  channel.onMessage((message) => {
    if (seq !== search.seq) return;
    if (message?.type === "search-results")
      search.matches = new Set((message.matches || []).map((match) => viewKey(match.id, match.provider)));
    else if (message?.type === "error") showError(message.message);
    finish();
  });
  channel.onClose(finish);
}
$("#search-progress").setAttribute("aria-label", t("search.searching"));
searchInput.addEventListener("input", () => scheduleChatSearch());
searchInChats.addEventListener("click", () => {
  search.inChats = !search.inChats;
  searchInChats.setAttribute("aria-pressed", String(search.inChats));
  searchInChats.title = t(search.inChats ? "search.inChatsOn" : "search.inChatsOff");
  searchInChats.setAttribute("aria-label", searchInChats.title);
  scheduleChatSearch();
  tree.refresh();
  searchInput.focus();
});

// ── Folders and sessions ───────────────────────────────────────────────────
// Items of the tree: { folder } for a working folder, { session } for a session, and { participant, session } for an
// agent of its group chat.
class SessionTree extends Tree {
  /** A folder isn't something to select: a click anywhere on it opens and closes it. */
  pick(index, event) {
    const item = this.shown[index];
    if (!item.folder) {
      const isOpenAlready = item.value === this.value;
      super.pick(index, event);
      if (isOpenAlready) openItem(item); // not a change, but it may lead back from a subagent, or to what was searched
    } else this.toggle(item);
  }
  /** Enter does the same for a folder, and the keyboard stays there. */
  handleKey(event) {
    const item = this.keyItem;
    if (event.key !== "Enter" || !item?.folder) return super.handleKey(event);
    this.toggle(item);
    return true;
  }
  /** A double click: a folder has had its two clicks, and a group chat doesn't hide its agents. */
  openItem() {}
  toggle(folder) {
    if (isSearching()) return; // what was found stays in view
    if (this.isOpen(folder)) this.collapse(folder.value);
    else this.expand(folder.value);
  }
  /** A search shows what it has found in a folder, also when that was found in the chats and not in the names. */
  isOpen(item) {
    return isSearching() && item.folder ? true : super.isOpen(item);
  }
  /** Besides the names, the sessions in whose messages the text was found. Returns the rows, so with their folders. */
  find(words) {
    const found = new Set(super.find(words));
    if (!search.inChats || !search.matches) return [...found];
    return this.props.items.flatMap((folder) => {
      const sessions = folder.items.filter((item) => found.has(item) || search.matches.has(item.value));
      const rows = sessions.flatMap((item) => [item, ...(item.items ?? []).filter((child) => found.has(child))]);
      return sessions.length || found.has(folder) ? [folder, ...rows] : [];
    });
  }
  showItem(row, item) {
    super.showItem(row, item);
    row.classList.toggle("session-unread", Boolean(item.isUnread));
    row.classList.toggle("session-left", Boolean(item.participant?.removed));
    row.classList.toggle("session-wake-folder", Boolean(item.holdsWakeSession));
  }
}

/** Folders that are open. Per page load: the most recent one begins open, the rest closed. */
let expandedFolders = null;
/** Group chats whose agents the user has hidden; those of all others are shown. */
const closedGroups = new Set();
export function expandFolder(cwd) {
  const key = folderKey(cwd);
  if (expandedFolders && !expandedFolders.includes(key)) expandedFolders = [...expandedFolders, key];
}

const tree = new SessionTree({
  label: t("narrow.showSessions"),
  search: searchInput,
  loading: true,
  onChange: (value, item) => openItem(item),
  onExpandedChange: (expanded) => {
    const branches = tree.props.items;
    expandedFolders = expanded.filter((value) => branches.some((folder) => folder.value === value));
    for (const { value } of branches.flatMap((folder) => groupChats(folder))) {
      if (expanded.includes(value)) closedGroups.delete(value);
      else closedGroups.add(value);
    }
  },
  menu: (item) => {
    if (item?.participant) return participantMenu(item);
    if (item?.session) return sessionMenu(item.session);
    return item?.folder ? folderMenu(item.folder) : [];
  },
});
$("#session-list").append(tree.mount());

const groupChats = (folder) => folder.items.filter((item) => item.items);
function openItem(item) {
  showChat();
  if (item.participant) {
    void openParticipantSession(item.session, item.participant, item.stored);
    return;
  }
  void openStoredSession(item.session).then(() => {
    if (search.inChats && search.matches?.has(item.value)) findInChat(searchQuery());
  });
}

/** Sessions by working folder: the folder with the newest session first, and in it the newest first. */
function sessionGroups(rows) {
  const groups = new Map();
  for (const item of rows) {
    const key = folderKey(item.cwd);
    if (!groups.has(key)) groups.set(key, { key, cwd: item.cwd, sessions: [] });
    groups.get(key).sessions.push(item);
  }
  const newest = (group) => String(group.sessions[0]?.updatedAt || "");
  for (const group of groups.values()) group.sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return [...groups.values()].sort((a, b) => newest(b).localeCompare(newest(a)) || folderName(a.cwd).localeCompare(folderName(b.cwd)));
}

const sessionState = (view) => t(view?.channel ? (view.busy ? "sessionWorking" : "sessionLive") : "sessionIdle");
/** Runs on this board: a green dot; the agent works: a spinner. */
const stateSign = (view) => (!view?.channel ? [] : [view.busy ? spinner(sessionState(view)) : dot("success", sessionState(view))]);

function wakeSign() {
  const sign = element("span", "wake-sign");
  sign.append(icon("transcript"));
  sign.title = t("wake.sessionBadge");
  sign.setAttribute("role", "img");
  sign.setAttribute("aria-label", sign.title);
  return sign;
}

function folderItem(group) {
  const open = group.sessions.map((item) => viewFor(item.id, item.provider)).filter((view) => view?.channel);
  return {
    value: group.key,
    folder: group,
    label: group.cwd ? folderName(group.cwd) : t("noFolder"),
    tooltip: group.cwd || t("noFolderHint"),
    icon: "folder",
    openIcon: "folder-open",
    holdsWakeSession: group.sessions.some(isWakeSession),
    items: group.sessions.map(sessionItem),
    trailing: () => {
      const end = element("span", "session-end");
      const add = iconButton(
        "plus",
        t("newSessionHere"),
        () => {
          showNewSession(group.cwd);
          focusPrompt();
        },
        { name: "new-session-here" },
      );
      // A closed folder still shows that one of its sessions runs.
      const sign = expandedFolders?.includes(group.key) ? [] : stateSign(open.find((view) => view.busy) || open[0]);
      end.append(add, ...sign, element("span", "session-count", String(group.sessions.length)));
      return end;
    },
  };
}
/** A Codex session without a name has its whole first message as its title: thousands of characters. */
const shortened = (title) => (title.length > 300 ? `${title.slice(0, 300).trimEnd()}…` : title);
function sessionItem(item) {
  const view = viewFor(item.id, item.provider);
  const description = state.descriptions.get(item.provider || "");
  const participants = groupOf(item.id)?.participants || [];
  const title = cleanSessionTitle(item.title);
  return {
    value: viewKey(item.id, item.provider),
    session: item,
    label: title || item.id,
    isUnread: view?.unread,
    icon: engineIcon(description, { live: Boolean(view?.channel), group: participants.some((participant) => !participant.removed) }),
    tooltip: [shortened(title), description && engineName(description), formatWhenExact(item.updatedAt), sessionState(view)]
      .filter(Boolean)
      .join("\n"),
    items: participants.length ? participants.map((participant) => participantItem(item, participant)) : undefined,
    trailing: () => {
      const end = element("span", "session-end");
      if (isWakeSession(item)) end.append(wakeSign());
      end.append(...stateSign(view), element("span", "session-when", formatWhen(item.updatedAt)));
      return end;
    },
  };
}
function participantItem(session, participant) {
  const stored = state.allSessions.find((candidate) => candidate.id === participant.sessionId);
  return {
    value: participantValue(participant.sessionId),
    session,
    participant,
    stored,
    label: [participant.name, participant.roleTitle, participant.removed && t("group.leftState")].filter(Boolean).join(" · "),
    icon: engineIcon(state.descriptions.get(participant.provider || "")),
    tooltip: participant.removed
      ? t("group.participantLeft")
      : t("group.participantHistory", { name: participant.name, role: participant.roleTitle }),
    trailing: formatWhen(stored?.updatedAt || ""),
  };
}
const participantValue = (sessionId) => `participant ${sessionId}`;

function participantMenu({ session, participant }) {
  if (participant.removed) return [];
  return [
    {
      label: t("group.removeFromChat"),
      danger: true,
      onClick: () => {
        const parentView = viewFor(session.id, session.provider);
        if (!parentView?.channel) {
          showError(t("group.openMainToRemove"));
          return;
        }
        void removeParticipant(parentView, participant).catch((error) => showError(error.message));
      },
    },
  ];
}

function selectedValue() {
  if (current?.readOnlyParticipant) return participantValue(current.readOnlyParticipant.sessionId);
  return current?.id ? viewKey(current.id, current.provider) : null;
}

export function renderSessions() {
  reportWorking();
  renderTitle();
  syncWakeStatus();
  renderAgents();
  if (!state.sessionsLoaded) return;
  const hidden = participantSessionIds();
  const rows = capabilities().sessionStore ? state.sessions.filter((item) => !hidden.has(item.id)) : [];
  const groups = sessionGroups(rows);
  if (!expandedFolders && groups.length) expandedFolders = [groups[0].key];
  const items = groups.map(folderItem);
  const openGroups = items
    .flatMap(groupChats)
    .map((item) => item.value)
    .filter((value) => !closedGroups.has(value));
  showLoading();
  tree.update({
    items,
    expanded: [...(expandedFolders ?? []), ...openGroups],
    value: selectedValue(),
    empty: state.setup ? t(state.setup.ready ? "noSessions" : "consentRequired") : "",
  });
}

// ── Reading the list ───────────────────────────────────────────────────────
// Refreshes can overlap (watcher, Refresh, a description change); only the newest listing is applied, so an older
// answer that arrives late never replaces a newer one.
let sessionsRequest = 0;
export async function refreshSessions() {
  if (!capabilities().sessionStore) {
    state.sessionsLoaded = true;
    renderSessions();
    return;
  }
  const request = ++sessionsRequest;
  const [{ message }, hasIndex] = await Promise.all([discovery({ type: "list-sessions", provider: null }), loadGroupIndex()]);
  if (request !== sessionsRequest) return;
  state.sessionsLoaded = true;
  if (message?.type === "sessions") takeSessions(message.sessions);
  else if (message?.type === "error") showError(`${message.code}: ${message.message}`);
  if (hasIndex)
    for (const group of state.groupIndex)
      group.provider ||= state.allSessions.find((item) => item.id === group.mainSessionId)?.provider || "";
  for (const view of views) renderAuthorIcons(view);
  renderSessions();
}
function takeSessions(sessions) {
  state.allSessions = sessions.filter((item) => !isDeleted(item));
  const hidden = participantSessionIds();
  state.sessions = state.allSessions
    .filter((item) => !hidden.has(item.id))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  sessionsByKey.clear();
  for (const item of state.sessions) {
    sessionsByKey.set(viewKey(item.id, item.provider), item);
    const view = viewFor(item.id, item.provider);
    if (!view) continue;
    view.title = cleanSessionTitle(item.title);
    if (isLive(view)) continue;
    view.model = item.model || view.model;
    view.effort = item.effort || view.effort;
  }
  // New messages or sessions may now match the search in the chats.
  if (search.inChats && searchQuery()) scheduleChatSearch({ isSameText: true });
}
const GROUP_INDEX_MAX_PAGES = 1000;
async function loadGroupIndex() {
  const groups = [];
  let offset = 0;
  for (let page = 0; page < GROUP_INDEX_MAX_PAGES; page++) {
    const { message } = await discovery({ type: "group-index", offset });
    if (message?.type !== "group-index") return false;
    groups.push(...(message.groups || []));
    if (message.done) {
      state.groupIndex = groups;
      return true;
    }
    if (!Number.isSafeInteger(message.offset) || message.offset <= offset) return false;
    offset = message.offset;
  }
  return false;
}

// The list refreshes itself when a stored transcript changes (the service throttles the notices).
let refreshing = false,
  refreshAgain = false;
async function refreshFromWatch() {
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = true;
  try {
    do {
      refreshAgain = false;
      await refreshSessions();
    } while (refreshAgain);
  } finally {
    refreshing = false;
  }
}
export async function watchSessionList() {
  if (!capabilities().sessionStore || !capabilities().transcriptFollow) return;
  const provider = current?.provider || state.defaultProvider;
  const channel = await persephone.service.openChannel({ type: "watch-sessions", ...(provider ? { provider } : {}) });
  channel.onMessage((message) => {
    if (message.type === "sessions-changed") void refreshFromWatch();
  });
}

// ── Subagents of the open chat ─────────────────────────────────────────────
/** Inactive agents untouched for this long aren't listed; the lines of their tool calls still open them. */
const AGENT_LIST_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAIN_CHAT = "main chat";
const agentsPanel = $("#agents-panel");
const agentList = new List({
  label: $("#agents-title"),
  maxRows: 8,
  onChange: (value) => {
    showChat();
    if (value === MAIN_CHAT) showMainTranscript(current);
    else void showAgentTranscript(current, value);
  },
});
const agentsToggle = textButton(
  "",
  () => {
    current.showInactiveAgents = !current.showInactiveAgents;
    renderAgents();
  },
  { variant: "quiet", size: "small" },
);
$("#agents-list").append(agentList.mount(), agentsToggle);
// The panel begins closed; its header says how many agents run, so one sees them work.
const openAgentsPanel = () => {
  agentsPanel.open = prefs.read("agents-expanded", false) === true;
};
openAgentsPanel();
void prefsRestored.then(openAgentsPanel);
agentsPanel.addEventListener("toggle", () => {
  if (!agentsPanel.hidden) prefs.write("agents-expanded", agentsPanel.open);
});

function renderAgents() {
  // Running agents always show; recent inactive ones after a click; the one on the screen stays until you leave it.
  const isRunning = (agent) => agent.running && !agent.finished;
  const isSelected = (agent) => agent.id === current.selectedAgentId;
  const isRecent = (agent) => Date.now() - (agent.mtime || 0) <= AGENT_LIST_MAX_AGE_MS;
  const agents =
    capabilities(current).subagents && current?.id
      ? (current.agents || []).filter((agent) => isRunning(agent) || isSelected(agent) || isRecent(agent))
      : [];
  agentsPanel.hidden = !agents.length;
  if (!agents.length) return;
  $("#agents-count").textContent = `${agents.filter(isRunning).length}/${agents.length}`;
  const inactive = agents.filter((agent) => !isRunning(agent) && !isSelected(agent));
  const shown = current.showInactiveAgents ? agents : agents.filter((agent) => !inactive.includes(agent));
  agentList.update({
    items: [
      { value: MAIN_CHAT, label: current.title || current.id, icon: engineIcon(current.description, { live: Boolean(current.channel) }) },
      ...shown.map((agent) => ({
        value: agent.id,
        label: agent.description,
        trailing: agent.agentType,
        tooltip: `${agent.description}\n${agent.agentType}`,
        icon: isRunning(agent) ? spinner() : icon("check"),
      })),
    ],
    value: current.selectedAgentId || MAIN_CHAT,
  });
  agentsToggle.hidden = !inactive.length;
  agentsToggle.textContent = t(current.showInactiveAgents ? "agents.hideInactive" : "agents.showInactive", { count: inactive.length });
}

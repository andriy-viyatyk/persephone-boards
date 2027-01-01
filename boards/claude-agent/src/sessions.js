// The life of a session view: opening, following, connecting, disconnecting, and the New session form.
import { $ } from "./dom.js";
import { cancelVoiceOf, stopVoiceOf } from "./voice.js";
import { focusPrompt, promptText, setPrompt, showReadOnly, updateControls } from "./composer.js";
import { refreshDefaults, renderChips, viewEffort, viewMode, viewModel } from "./engine.js";
import { expireApprovals } from "./approvals.js";
import { handleEvent } from "./events.js";
import { renderFooter } from "./footer.js";
import { restoreOutboundImages, restorePendingPrompt, settleFollowUps } from "./sending.js";
import { closeChannel, control, discovery, openViewChannel } from "./service.js";
import { expandFolder, refreshSessions, renderSessions } from "./session-list.js";
import { setStatus, setViewError, setViewStatus, showError } from "./status.js";
import { appendEntries, clearTranscript, endStream, nearBottom, receiveHistoryImage, transcript, updateWorking } from "./transcript.js";
import {
  capabilities,
  createTranscript,
  createView,
  current,
  groupOf,
  isLive,
  providerDescription,
  sessionFor,
  sessionsByKey,
  setCurrent,
  state,
  stripAgentChatInstructions,
  viewFor,
  viewKey,
  views,
  viewsByKey,
} from "./store.js";
import { isWakeSession, markWakeSession, wakeTurnEnded } from "./wake.js";

// ── Showing a view ─────────────────────────────────────────────────────────
/** Shows a view. The one it replaces keeps running if it is live; otherwise it is dropped. */
export function showView(view) {
  if (current === view) return;
  const previous = current;
  if (previous) leaveView(previous);
  setCurrent(view);
  view.selectedAgentId = "";
  view.messages.hidden = false;
  view.unread = false;
  setPrompt(view.draft, { focus: false });
  showReadOnly(Boolean(view.readOnlyParticipant));
  showError(view.error);
  setStatus(view.statusText, view.statusBusy);
  renderFooter(view);
  // The first view (the form shown at load) must not overwrite the session the page is about to restore.
  if (previous) rememberSession();
  updateControls();
  renderSessions();
  updateWorking();
  transcript.scrollTop = view.stick ? transcript.scrollHeight : view.scrollTop;
}
function leaveView(view) {
  stopVoiceOf(view);
  if (view.selectedAgentId) {
    hideAgentTranscript(view);
    view.selectedAgentId = "";
  } else {
    view.stick = nearBottom();
    view.scrollTop = transcript.scrollTop;
  }
  stopAgentWatch(view);
  view.draft = promptText();
  view.messages.hidden = true;
  stopFollow(view);
  if (!view.channel && !view.draft && !view.imageDraft.length && !view.imageJobs) dropView(view);
}
function dropView(view) {
  cancelVoiceOf(view);
  stopAgentWatch(view);
  for (const child of view.agentViews.values()) {
    closeChannel(child.follow);
    clearTranscript(child);
    child.messages.remove();
  }
  view.agentViews.clear();
  stopFollow(view);
  const { channel } = view;
  view.channel = null;
  view.historyToken++;
  view.imageGeneration++;
  view.imageDraft = [];
  for (const images of [view.historyImages, view.renderedUserMessages, view.outboundImages]) images.clear();
  endStream(view);
  endLive(view);
  closeChannel(channel);
  forgetView(view);
}
function forgetView(view) {
  clearTranscript(view);
  view.messages.remove();
  views.delete(view);
  viewsByKey.delete(viewKey(view.id, view.provider));
}

/** The shown session is restorable page state, so the page reopens it after a reload, a restart, or a move to another window. */
export function rememberSession() {
  const session = current && {
    ...(current.id ? { id: current.id } : {}),
    provider: current.provider,
    cwd: current.cwd || $("#cwd").value.trim(),
  };
  persephone.state.merge({ session: session || null });
}

// ── New session ────────────────────────────────────────────────────────────
function resetEngine(view, provider) {
  view.provider = provider;
  view.description = state.descriptions.get(provider) || null;
  view.model = "";
  view.effort = "";
}
/**
 * Shows the New session form. From a folder (its + button, /clear) it only shows the folder; from the toolbar it asks
 * for one. A new chat starts on the default engine, whichever chat was shown before; a form that is open already, or
 * one with a draft, is used again, but it too returns to the default engine, model, effort and mode.
 */
export function showNewSession(cwd = "", provider = state.defaultProvider) {
  const draftView = [...views].find((view) => !view.id && !view.channel && (view.draft || view.imageDraft.length || view.imageJobs));
  if (!current || current.id || current.channel) showView(draftView || createView({ provider }));
  if (provider && current.provider !== provider) resetEngine(current, provider);
  current.mode = "";
  renderChips();
  if (cwd) $("#cwd").value = cwd;
  $("#cwd-field").hidden = Boolean(cwd);
  $("#intro-folder").hidden = !cwd;
  $("#intro-folder-path").textContent = cwd;
  $("#start-hint").textContent = t(cwd ? "startHintFolder" : "startHint");
  void refreshDefaults(current).catch(() => {});
  if (cwd) focusPrompt();
  else $("#cwd").focus();
}
/**
 * /clear: the terminal starts a fresh conversation in place; here, a new session in the same folder, engine, model and
 * effort. The chat it replaces is deleted (its process ended first), so the list doesn't keep it.
 */
export function clearSession() {
  const old = current;
  if (!old.id || old.readOnlyParticipant) {
    showNewSession(old.cwd);
    focusPrompt();
    return;
  }
  // The picked alias ("haiku") over the full id a running session reports, which the chip cannot label.
  const model = old.model || viewModel(old),
    effort = old.effort || viewEffort(old);
  showNewSession(old.cwd, old.provider);
  Object.assign(current, { model, effort });
  renderChips();
  void removeSession(sessionFor(old.id, old.provider) || { id: old.id, provider: old.provider, cwd: old.cwd, title: old.title });
  focusPrompt();
}

const TITLE_MAX_WORDS = 6;
const TITLE_MAX_LENGTH = 48;
/** A new session is named after the first words of its first message, or the time it started. */
function sessionTitle(text, imageCount = 0) {
  const words = stripAgentChatInstructions(text).replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  let title = "";
  for (const word of words.slice(0, TITLE_MAX_WORDS)) {
    if (title && title.length + word.length >= TITLE_MAX_LENGTH) break;
    title = title ? `${title} ${word}` : word.slice(0, TITLE_MAX_LENGTH);
  }
  if (title) return title.split(" ").length < words.length ? `${title}…` : title;
  if (imageCount) return t("images.imageOnlyTitle");
  const now = new Date(),
    pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

// ── Stored sessions ────────────────────────────────────────────────────────
// Sessions deleted on this page, in flight or done. A list refresh must never bring one back: a listing read while a
// delete was still removing files can arrive after that delete finished. A failed delete leaves the set.
const pendingDeletes = new Set();
export const isDeleted = (item) => pendingDeletes.has(viewKey(item.id, item.provider));

/** Returns true, or with `quiet` what went wrong instead of showing it. */
export async function manageSession(item, action, title, { quiet = false } = {}) {
  if (!capabilities(viewFor(item.id, item.provider) || current).sessionStore) return quiet ? t("error") : false;
  try {
    const { message } = await discovery({
      type: "manage-session",
      ...(item.provider ? { provider: item.provider } : {}),
      action,
      sessionId: item.id,
      cwd: item.cwd,
      ...(title ? { title } : {}),
    });
    if (message?.type === "session-updated") return true;
    const error = message?.type === "error" ? `${message.code}: ${message.message}` : t("error");
    if (quiet) return error;
    showError(error);
    return false;
  } catch (error) {
    if (quiet) return error?.message || t("error");
    throw error;
  }
}
export async function removeSession(item, { quiet = false } = {}) {
  const view = viewFor(item.id, item.provider);
  if (view) {
    if (view === current) showNewSession();
    if (views.has(view)) dropView(view);
  }
  // The row goes at once: the service may first have to end a running session (up to ~2 s) or start
  // an engine's discovery server. If the delete fails, the row comes back and the error shows.
  const key = viewKey(item.id, item.provider);
  const isOther = (row) => viewKey(row.id, row.provider) !== key;
  pendingDeletes.add(key);
  state.sessions = state.sessions.filter(isOther);
  sessionsByKey.delete(key);
  renderSessions();
  const result = await manageSession(item, "delete", undefined, { quiet });
  if (result === true) {
    state.allSessions = state.allSessions.filter(isOther);
    if (isWakeSession(item)) markWakeSession(null);
    return true;
  }
  pendingDeletes.delete(key);
  state.sessions = [...state.sessions.filter(isOther), item];
  sessionsByKey.set(key, item);
  renderSessions();
  return quiet ? result : false;
}

async function describeEngine(item) {
  const known = state.descriptions.get(item.provider || "");
  if (known) return known;
  const { message } = await discovery({
    type: "describe",
    ...(item.provider ? { provider: item.provider } : {}),
    ...(item.cwd ? { cwd: item.cwd } : {}),
  });
  if (message?.type !== "description") return undefined;
  state.descriptions.set(message.provider || "", message);
  return message;
}

/** Selecting a session shows it live; the board resumes it (with a process of its own) only when you send from here. */
export async function openStoredSession(item) {
  if (!(await describeEngine(item))?.capabilities?.sessionStore) return;
  const existing = viewFor(item.id, item.provider);
  if (existing) {
    if (item.participant) existing.readOnlyParticipant = item.participant;
    if (existing === current) {
      showMainTranscript(existing);
      return;
    }
    showView(existing);
    if (!existing.readOnlyParticipant) {
      startAgentWatch(existing);
      if (!existing.channel) await startFollow(existing);
    }
    return;
  }
  const view = createView(item);
  expandFolder(item.cwd);
  showView(view);
  if (!view.readOnlyParticipant) startAgentWatch(view);
  if (!(await loadHistory(view))) return;
  if (view.readOnlyParticipant) await startParticipantObserver(view, view.readOnlyParticipant);
  else await startFollow(view);
}

/** Only one load at a time: a second caller waits for the first. */
export async function loadHistory(view) {
  if (view.historyLoaded) return true;
  if (view.historyTask) return view.historyTask;
  const task = loadHistoryOnce(view);
  view.historyTask = task;
  try {
    return await task;
  } finally {
    if (view.historyTask === task) view.historyTask = null;
  }
}
async function loadHistoryOnce(view) {
  if (!capabilities(view).sessionStore) return false;
  const token = ++view.historyToken;
  let hasFailed = false;
  setViewStatus(view, t("loadingHistory"), true);
  const channel = await openViewChannel(view, { type: "session-history", sessionId: view.id, cwd: view.cwd });
  await new Promise((resolve) => {
    channel.onMessage((message) => {
      if (token !== view.historyToken) return;
      if (message.type === "error") {
        hasFailed = true;
        setViewError(view, `${message.code}: ${message.message}`);
      } else if (message.type === "history") appendEntries(view, message.entries);
      else if (message.type === "history-image") receiveHistoryImage(view, message);
    });
    channel.onClose(resolve);
  });
  if (token !== view.historyToken) return false;
  setViewStatus(view);
  if (hasFailed) return false;
  view.historyLoaded = true;
  view.stick = true;
  if (view === current && !view.selectedAgentId) transcript.scrollTop = transcript.scrollHeight;
  return true;
}

// ── Following: while the board doesn't run the shown session, turns that another process (a terminal Claude Code,
// another board) appends to its transcript are shown. Connecting stops it; the board's own channel brings them instead.
function stopFollow(view) {
  const channel = view.follow;
  view.follow = null;
  closeChannel(channel);
}
async function startFollow(view) {
  stopFollow(view);
  if (!capabilities(view).transcriptFollow || !view.id || view.channel || view !== current) return;
  const channel = await openViewChannel(view, { type: "follow-session", sessionId: view.id, cwd: view.cwd });
  if (view !== current || view.channel || view.follow || !views.has(view)) {
    closeChannel(channel);
    return;
  }
  view.follow = channel;
  channel.onMessage((message) => {
    if (view.follow !== channel) return;
    if (message.type === "history") appendEntries(view, message.entries);
    else if (message.type === "history-image") receiveHistoryImage(view, message);
  });
  channel.onClose((reason) => {
    if (view.follow !== channel) return;
    view.follow = null;
    if (reason?.code === "session-deleted") void refreshSessions();
  });
}

// ── Subagents ──────────────────────────────────────────────────────────────
function stopAgentWatch(view) {
  const channel = view.agentsChannel;
  view.agentsChannel = null;
  closeChannel(channel);
}
export function startAgentWatch(view) {
  stopAgentWatch(view);
  if (!capabilities(view).subagents || !view.id || view !== current) return;
  void openViewChannel(view, { type: "watch-subagents", sessionId: view.id, cwd: view.cwd })
    .then((channel) => {
      if (view !== current || view.agentsChannel) {
        closeChannel(channel);
        return;
      }
      view.agentsChannel = channel;
      channel.onMessage((message) => {
        if (view.agentsChannel !== channel || message.type !== "subagents") return;
        view.agents = message.agents || [];
        renderSessions();
      });
    })
    .catch((error) => setViewError(view, error.message));
}

/** Takes the subagent's transcript off the screen, and remembers its place. */
function hideAgentTranscript(view) {
  const child = view.agentViews.get(view.selectedAgentId);
  if (!child) return;
  child.scrollTop = transcript.scrollTop;
  child.messages.hidden = true;
  closeChannel(child.follow);
  child.follow = null;
}
export function showMainTranscript(view) {
  if (!view?.selectedAgentId) return;
  hideAgentTranscript(view);
  view.selectedAgentId = "";
  view.messages.hidden = false;
  showReadOnly(Boolean(view.readOnlyParticipant));
  renderSessions();
  updateControls();
  updateWorking();
  transcript.scrollTop = view.scrollTop;
}
export async function showAgentTranscript(view, agentId) {
  if (!view || view !== current || !capabilities(view).subagents || !view.agents.some((agent) => agent.id === agentId)) return;
  if (view.selectedAgentId) hideAgentTranscript(view);
  else {
    view.scrollTop = transcript.scrollTop;
    view.messages.hidden = true;
  }
  const known = view.agentViews.get(agentId);
  const child = known || createTranscript();
  if (known) {
    clearTranscript(child);
    Object.assign(child, { transcriptEntries: [], groupMessages: [] });
    for (const collection of [child.tools, child.historyImages, child.renderedUserMessages]) collection.clear();
  } else view.agentViews.set(agentId, child);
  view.selectedAgentId = agentId;
  child.messages.hidden = false;
  showReadOnly(true);
  renderSessions();
  updateControls();
  updateWorking();
  const channel = await openViewChannel(view, { type: "subagent-history", sessionId: view.id, agentId, cwd: view.cwd });
  if (view !== current || view.selectedAgentId !== agentId) {
    closeChannel(channel);
    return;
  }
  child.follow = channel;
  channel.onMessage((message) => {
    if (child.follow !== channel) return;
    if (message.type === "history") {
      appendEntries(child, message.entries);
      // The first time at the newest turns; later where you left it.
      if (message.done) transcript.scrollTop = known ? child.scrollTop : transcript.scrollHeight;
    } else if (message.type === "history-image") receiveHistoryImage(child, message);
    else if (message.type === "error") setViewError(view, `${message.code}: ${message.message}`);
  });
  channel.onClose(() => {
    if (child.follow === channel) child.follow = null;
  });
}
$("#back-to-main").addEventListener("click", () => {
  if (!current?.readOnlyParticipant) {
    showMainTranscript(current);
    return;
  }
  const parent = state.sessions.find((item) => item.id === groupOf(current.readOnlyParticipant.mainSessionId)?.mainSessionId);
  if (parent) void openStoredSession(parent);
});
// The line of a tool call that has started a subagent opens its transcript.
$("#transcript").addEventListener("click", (event) => {
  const line = event.target.closest(".tool[data-call-id]");
  if (!line || !current || current.selectedAgentId) return;
  const agent = current.agents.find((item) => item.toolUseId && item.toolUseId === line.dataset.callId);
  if (agent) void showAgentTranscript(current, agent.id);
});

// ── Agents of a group chat: their transcripts are read-only ────────────────
export async function openParticipantSession(parent, participant, session) {
  if (!participant.sessionId || !session) {
    showError(t("group.participantHistoryUnavailable"));
    return;
  }
  await openStoredSession({ ...session, participant: { ...participant, mainSessionId: parent.id, mainProvider: parent.provider } });
}
async function startParticipantObserver(view, participant) {
  const group = groupOf(participant.mainSessionId);
  const parent = group && viewFor(group.mainSessionId, group.provider);
  if (!parent?.channel || !parent.groupMain) return;
  const channel = await persephone.service.openChannel({
    type: "participant-observer",
    mainSessionId: participant.mainSessionId,
    sessionId: participant.sessionId,
  });
  view.follow = channel;
  channel.onMessage((event) => {
    if (view.follow === channel && !["observer-ready", "observer-unavailable"].includes(event.type)) handleEvent(view, event);
  });
  channel.onClose(() => {
    if (view.follow === channel) view.follow = null;
  });
}

// ── Live sessions: the board runs their agent process ──────────────────────
/** Ends the board's process for this view; the transcript stays on screen and is followed again. */
export function disconnect(view) {
  const { channel } = view;
  view.channel = null;
  view.busy = false;
  restorePendingPrompt(view);
  settleFollowUps(view, "cancelled");
  endStream(view);
  endLive(view);
  closeChannel(channel);
  expireApprovals(view);
  setViewStatus(view);
  if (view === current) {
    updateControls();
    void startFollow(view);
  } else dropView(view);
  renderSessions();
}
function endLive(view) {
  if (view.turnOutcome && !view.turnOutcome.done) {
    view.turnError ||= "Session disconnected before the turn ended.";
    Object.assign(view.turnOutcome, { done: true, reply: view.turnReply, error: view.turnError });
  }
  view.live = false;
  for (const resolve of view.liveWaiters.splice(0)) resolve(false);
  for (const pending of view.controls.values()) {
    clearTimeout(pending.timer);
    pending.reject(new Error(t("closed")));
  }
  view.controls.clear();
}

/** A shown stored session that isn't running can be resumed without sending anything. */
export const canConnect = (view) => Boolean(view?.id && !view.channel && !view.readOnlyParticipant && capabilities(view).sessionStore);
/** Resumes the session and asks for its context fill, so the chips show what the session actually runs with. */
export async function connectSession(view) {
  try {
    if (!(await ensureLive(view))) {
      setViewStatus(view);
      return;
    }
    if (capabilities(view).contextUsage) await control(view, "context").catch(() => {});
  } finally {
    if (view === current) updateControls();
  }
}
export async function connectStoredSession(item) {
  if (viewFor(item.id, item.provider) !== current) await openStoredSession(item);
  const view = viewFor(item.id, item.provider);
  if (view && view === current && canConnect(view)) await connectSession(view);
}
/** Waits until the board runs the session: a stored one is resumed, the New session form starts one. */
export async function ensureLive(view) {
  if (isLive(view)) return true;
  if (!view.channel) {
    try {
      if (!(await connect(view))) return false;
    } catch (error) {
      setViewError(view, error.message);
      return false;
    }
  }
  return new Promise((resolve) => view.liveWaiters.push(resolve));
}
export async function connect(view) {
  if (view.connectTask) return view.connectTask;
  const task = connectView(view);
  view.connectTask = task;
  try {
    return await task;
  } finally {
    if (view.connectTask === task) view.connectTask = null;
  }
}
function canStart(view) {
  const engines = state.catalog.length ? state.catalog : [providerDescription(view)];
  const hasCli = engines.some((engine) =>
    engine.provider === "claude" ? engine.cliAvailable === true : engine.provider === "codex" && engine.available === true,
  );
  const needsSetup = capabilities(view).providerSetup && !providerDescription(view).setup?.ready;
  if (hasCli && !needsSetup) return true;
  $("#consent").hidden = !hasCli;
  setViewError(view, t(hasCli ? "consentRequired" : "cli.required"));
  return false;
}
async function connectView(view) {
  setViewError(view, "");
  const resume = view.id || undefined;
  const cwd = resume ? view.cwd : $("#cwd").value.trim();
  if (!cwd) {
    setViewError(view, t("cwdRequired"));
    return false;
  }
  if (!canStart(view) || (resume && !capabilities(view).sessionStore)) return false;
  stopFollow(view);
  view.groupLoading = true;
  const title = resume ? "" : sessionTitle(view.pendingPrompt?.text || "", view.pendingPrompt?.attachments?.length || 0);
  if (!resume) view.title = title;
  setViewStatus(view, t("connecting"), true);
  const channel = await persephone.service.openChannel({
    type: "open",
    contractVersion: 1,
    ...(view.provider ? { provider: view.provider } : {}),
    model: view.model,
    cwd,
    groupChat: { position: "main" },
    // Required by the agent.session contract; the service runs local page sessions unrestricted and takes
    // Claude Code's own mode from `mode`.
    permissionMode: "full-auto",
    mode: viewMode(view),
    mcp: { persephone: true },
    ...(view.effort ? { effort: view.effort } : {}),
    ...(title ? { title } : {}),
    ...(resume ? { resume } : {}),
  });
  Object.assign(view, { channel, cwd });
  channel.onMessage((event) => {
    if (view.channel === channel) handleEvent(view, event);
  });
  channel.onClose((reason) => {
    if (view.channel === channel) sessionClosed(view, reason?.code || "channel-closed");
  });
  updateControls();
  renderSessions();
  return true;
}
/** The process of a running session has ended without the page having asked for it. */
function sessionClosed(view, code) {
  if (view.busy || view.wakePending) {
    view.turnError = `Session channel closed: ${code}`;
    if (view.turnOutcome && !view.turnOutcome.done)
      Object.assign(view.turnOutcome, { done: true, reply: view.turnReply, error: view.turnError });
  }
  Object.assign(view, { channel: null, busy: false, wakePending: false, groupLoading: false });
  restorePendingPrompt(view);
  for (const id of [...view.outboundImages.keys()]) restoreOutboundImages(view, id);
  wakeTurnEnded(view);
  // Resuming continues in the mode the session last ran in.
  const lastMode = view.footer?.mode;
  if (providerDescription(view).chatOptions?.permissionModes?.some((mode) => mode.id === lastMode)) view.mode = lastMode;
  endStream(view);
  endLive(view);
  expireApprovals(view);
  settleFollowUps(view, "cancelled");
  updateWorking();
  setViewStatus(view, `${t("closed")}: ${code}`);
  if (view === current) {
    updateControls();
    void startFollow(view);
  } else view.unread = true;
  renderSessions();
}

const GROUP_READY_TIMEOUT_MS = 10000;
/** Prepares a stored view without selecting it in the page, for the wake session and for agents. */
export async function resolveSession(marker, { connectLive = true } = {}) {
  if (!marker?.id) return null;
  const item =
    sessionFor(marker.id, marker.provider) ||
    state.allSessions.find((entry) => entry.id === marker.id && (!marker.provider || entry.provider === marker.provider));
  let view = viewFor(marker.id, marker.provider);
  if (!view && !item) return null;
  if (!view) {
    if (!(await describeEngine(item))?.capabilities?.sessionStore) return null;
    view = createView(item);
    if (!(await loadHistory(view))) {
      forgetView(view);
      if (view.error) throw new Error(view.error);
      return null;
    }
  }
  if (!connectLive) return view;
  if (view.readOnlyParticipant || !(await ensureLive(view))) return null;
  const deadline = Date.now() + GROUP_READY_TIMEOUT_MS;
  while (view.groupLoading && view.channel && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  return view.groupLoading || !view.channel ? null : view;
}

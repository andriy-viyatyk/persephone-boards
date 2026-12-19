"use strict";
applyI18n();

function applyThemeMode(theme = window.persephone?.getTheme?.()) {
  if (typeof theme?.isDark === "boolean") document.documentElement.dataset.mode = theme.isDark ? "dark" : "light";
}
applyThemeMode();
window.persephone?.onThemeChange?.(applyThemeMode);

const $ = (selector) => document.querySelector(selector);
const state = { setup: null, capabilities: {}, descriptions: new Map(), catalog: [], profiles: [], defaultProvider: "", description: null, models: [{ id: "", label: "Default", efforts: [] }], defaults: {}, settingsOff: null, sessions: [], allSessions: [], groupIndex: [], sessionsLoaded: false };
let voiceProviders = [];
const voiceCapture = { request: null, descriptions: new Map(), describing: new Map(), selected: "" };
let voiceAutoStopSilenceMs = 0;
let voiceTypingOff = null;
// Live dictation tuning: RMS windows and checks are capture-relative; threshold matches Persephone's pooled baseline.
const VOICE_RMS_WINDOW_SAMPLES = 1600;
const VOICE_LEVEL_CHECK_MS = 150;
const VOICE_THRESHOLD_FACTOR = 0.2;
const VOICE_THRESHOLD_FLOOR = 0.005;
const VOICE_LEVEL_RETENTION_MS = 60000;
// Keep attachment limits aligned with scripts/agent-session-protocol.mjs. Source guards cap decode memory.
const IMAGE_DRAFT_LIMITS = Object.freeze({ count: 5, decodedBytes: 700 * 1024, longSide: 1568, sourceBytes: 20 * 1024 * 1024, sourcePixels: 40_000_000, jpegQualities: [0.88, 0.78, 0.68, 0.58] });
const sessionsByKey = new Map();
// Sessions deleted on this page, in flight or done (viewKey). A list refresh must never bring one back: a listing
// read while a delete was still removing files can arrive after that delete finished. A failed delete leaves the set.
const pendingDeletes = new Set();
// Master's "nothing to add" reply in a group chat; the service never shares it and history skips it.
const GROUP_PASS = "[[pass]]";
const sessionFor = (id, provider = "") => provider ? sessionsByKey.get(viewKey(id, provider)) : state.sessions.find((item) => item.id === id);
const showError = (message) => { $("#error-text").textContent = message; $("#error").classList.toggle("hidden", !message); };
// Dismissing also clears the chat's stored error, so switching back to it does not bring the message back.
$("#error-close").addEventListener("click", () => { if (current) current.error = ""; showError(""); });
// Transient state line above the prompt; empty (hidden) while the session is ready.
const setStatus = (text = "", busy = false) => { const node = $("#status"); node.textContent = text; node.classList.toggle("busy", busy); node.classList.toggle("hidden", !text); };

// ── Session views ──────────────────────────────────────────────────────────
// Each session the page holds is a view: its own transcript, channel and turn state. Live views (the board runs
// their Claude process) keep running while another view is shown, like terminal tabs. A view that is only being
// read is dropped when you leave it and reloaded from its transcript the next time it opens.
const views = new Set();
const viewsByKey = new Map();
const viewKey = (id, provider) => `${provider || ""}\u0000${id || ""}`;
const participantSessionIds = () => new Set((state.groupIndex || []).flatMap((group) => group.participants.map((participant) => participant.sessionId).filter(Boolean)));
let current = null;
function createView(item = {}) {
  const provider = item.provider || current?.provider || state.defaultProvider || "";
  const view = {
    id: item.id || "", provider, description: state.descriptions.get(provider) || null, cwd: item.cwd || "", title: cleanSessionTitle(item.title), messages: element("div", "messages hidden"),
    channel: null, follow: null, live: false, busy: false, terminalPreparing: false, pendingPrompt: null, liveWaiters: [], controls: new Map(), approvals: new Map(),
    transcriptEntries: [], historyLoaded: !item.id, historyTask: null, promptTask: null, turnOutcome: null, replyAfterTool: false, turnReply: "", turnStartedAt: "", turnEndedAt: "", turnError: "", stream: null, lastText: "", thinkingNode: null, tools: new Map(), commandTurn: false, historyToken: 0, steers: new Map(),
    footer: null, usage: null, sessionCost: 0, statusText: "", statusBusy: false, error: "",
    draft: "", imageDraft: [], imageJobs: 0, imageTask: Promise.resolve(), imageGeneration: 0, historyImages: new Map(), renderedUserMessages: new Map(), outboundImages: new Map(), unread: false, stick: true, scrollTop: 0,
    agents: [], agentsChannel: null, selectedAgentId: "", agentViews: new Map(), groupMain: false, groupMode: false, groupLoading: false, groupProfiles: [], groupParticipants: [], groupMessages: [], readOnlyParticipant: item.participant || null,
    model: item.model || "", effort: item.effort || "", defaults: null,
  };
  $("#views").append(view.messages);
  views.add(view);
  if (view.id) viewsByKey.set(viewKey(view.id, view.provider), view);
  return view;
}
const viewFor = (id, provider = "") => id ? (provider ? viewsByKey.get(viewKey(id, provider)) : [...views].find((view) => view.id === id)) || null : null;
function setViewStatus(view, text = "", busy = false) {
  view.statusText = text; view.statusBusy = busy;
  if (view === current) setStatus(text, busy);
}
function setViewError(view, message) {
  view.error = message;
  if (view === current) showError(message);
}
function restorePendingPrompt(view) {
  const pending = view?.pendingPrompt;
  if (!pending) return;
  view.pendingPrompt = null;
  view.imageDraft = [...(pending.attachments || []), ...view.imageDraft];
  if (view === current) { const existing = promptText(); if (pending.text) setPrompt(existing ? `${pending.text}\n\n${existing}` : pending.text); renderAttachmentPreview(); }
  else view.draft = view.draft ? `${pending.text}\n\n${view.draft}` : (pending.text || "");
}
function restoreOutboundImages(view, id) {
  const pending = view?.outboundImages.get(id);
  if (!pending) return;
  view.outboundImages.delete(id);
  view.steers.delete(id);
  pending.node?.remove(); view.renderedUserMessages.delete(id);
  const index = view.transcriptEntries.indexOf(pending.entry);
  if (index >= 0) view.transcriptEntries.splice(index, 1);
  view.imageDraft = [...pending.attachments, ...view.imageDraft];
  if (view === current) { const existing = promptText(); if (pending.text) setPrompt(existing ? `${pending.text}\n\n${existing}` : pending.text); renderAttachmentPreview(); }
  else view.draft = view.draft ? `${pending.text}\n\n${view.draft}` : pending.text;
}

// ── Transcript rendering ────────────────────────────────────────────────────
const transcript = $("#transcript");
const nearBottom = () => transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
// Only the shown view scrolls (the main chat, or the subagent chat selected in it); a hidden one restores its position when it is shown again.
const isShown = (view) => Boolean(current) && (current.selectedAgentId ? current.agentViews.get(current.selectedAgentId) === view : view === current);
const sticks = (view) => isShown(view) && nearBottom();
const scrollToEnd = (stick) => { if (stick) transcript.scrollTop = transcript.scrollHeight; };
function appendMessage(view, node, forceScroll = false) {
  const stick = isShown(view) && (forceScroll || nearBottom());
  view.messages.append(node);
  scrollToEnd(stick);
  return node;
}
const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
// The text each message was made from; the message copy and open buttons use it.
const messageSources = new WeakMap();
// Agent text is Markdown; raw HTML in it is sanitized, never trusted.
function renderMarkdown(node, text) {
  messageSources.set(node, text || "");
  node.innerHTML = window.DOMPurify.sanitize(window.marked.parse(text || "", { gfm: true, breaks: false }));
  // A code block scrolls sideways, so its copy button sits on a wrapper that does not scroll.
  for (const pre of node.querySelectorAll("pre")) { const block = element("div", "code-block"); pre.replaceWith(block); block.append(pre); }
  // A table scrolls sideways too, so its Copy and Open buttons sit on a wrapper as well.
  for (const table of node.querySelectorAll("table")) { const block = element("div", "table-block"); table.replaceWith(block); block.append(table); }
}
function splitAgentChatInstructions(text) {
  const value = String(text || "");
  const match = /^(<agent-chat-instructions(?:\s+[^>]*)?>[\s\S]*?<\/agent-chat-instructions>)\s*/.exec(value);
  if (!match) return { text: value, block: "", instructions: "" };
  return { text: value.slice(match[0].length), block: match[1], instructions: /\brevoked="true"/.test(match[1].slice(0, match[1].indexOf(">"))) ? "removed" : "added" };
}
const stripAgentChatInstructions = (text) => splitAgentChatInstructions(text).text;
const cleanSessionTitle = (text) => { const clean = stripAgentChatInstructions(text); return clean.startsWith("<agent-chat-instructions") ? "" : clean; };
function addUserMessage(view, text, forceScroll = true) {
  text = stripAgentChatInstructions(text);
  const node = element("div", "msg user", text);
  messageSources.set(node, text);
  return appendMessage(view, node, forceScroll);
}
function imagePayload(images) { return images.map(({ id, dataUrl, ...image }) => ({ type: "image", mediaType: image.mediaType, data: image.data })); }
function addMessageImages(node, images = [], expectedCount = 0) {
  if (!images.length && !expectedCount) return;
  const strip = element("div", "msg-images");
  const count = Math.max(expectedCount, images.length);
  for (let index = 0; index < count; index++) {
    const image = images[index];
    if (!image) strip.append(element("span", "image-placeholder", t("images.unavailable")));
    else { const img = document.createElement("img"); img.src = image.dataUrl || ("data:" + image.mediaType + ";base64," + image.data); img.alt = t("images.placeholder"); strip.append(img); }
  }
  node.append(strip);
}
function receiveHistoryImage(view, event) {
  if (typeof event.entryId !== "string" || !Number.isSafeInteger(event.imageIndex) || event.imageIndex < 0 || !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(event.mediaType) || typeof event.data !== "string" || event.data.length > Math.ceil(700 * 1024 * 4 / 3) + 8 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(event.data)) return;
  const bubble = view.renderedUserMessages.get(event.entryId);
  const images = view.historyImages.get(event.entryId) || bubble?.images || [];
  images[event.imageIndex] = { mediaType: event.mediaType, data: event.data };
  view.historyImages.set(event.entryId, images);
  if (bubble) { bubble.images = images; bubble.node.querySelector(".msg-images")?.remove(); addMessageImages(bubble.node, images, bubble.expectedCount); view.historyImages.delete(event.entryId); }
}
function addUserMessageWithImages(view, text, images = [], { id = "", expectedCount = images.length, forceScroll = true } = {}) {
  const node = addUserMessage(view, text, forceScroll); addMessageImages(node, images, expectedCount);
  if (id) view.renderedUserMessages.set(id, { node, images, expectedCount });
  return node;
}
function renderAttachmentPreview() {
  const strip = $("#attachment-preview"), warning = $("#group-image-warning");
  strip.replaceChildren();
  const images = current?.imageDraft?.length ? current.imageDraft : current?.pendingPrompt?.attachments || [];
  strip.classList.toggle("hidden", !images.length);
  warning.classList.toggle("hidden", !images.length || !current?.groupMode);
  for (const image of images) {
    const card = element("div", "attachment-card");
    const preview = document.createElement("img"); preview.src = image.dataUrl; preview.alt = t("images.placeholder");
    const remove = element("button", "", "×"); remove.type = "button"; remove.title = t("images.remove"); remove.setAttribute("aria-label", t("images.remove"));
    remove.addEventListener("click", () => { const view = current; if (!view) return; view.imageDraft = view.imageDraft.filter((entry) => entry.id !== image.id); renderAttachmentPreview(); updateControls(); });
    card.append(preview, remove); strip.append(card);
  }
}
function addAgentMessage(view, text) {
  const node = element("div", "msg agent markdown-body");
  renderMarkdown(node, text);
  return appendMessage(view, node);
}
function parseAuthorHeader(text) {
  const lines = String(text || "").split("\n"), messages = [];
  let author = null, body = [];
  const flush = () => { if (body.length) messages.push({ author, text: body.join("\n") }); body = []; };
  for (const line of lines) {
    const match = /^\[\[from: ([^\]\r\n]{1,80}?)(?: \| role: ([^\]\r\n]{1,80}?))?\]\]$/.exec(line);
    if (match) { flush(); author = { name: match[1], role: match[2] || "" }; }
    else body.push(line);
  }
  flush();
  return messages.length ? messages : [{ author: null, text: String(text || "") }];
}
function addAuthorBadge(node, author, provider = "") {
  if (!author || author.kind === "user") return;
  const badge = element("div", "author-badge");
  badge.dataset.authorName = author.name;
  badge.append(engineIcon(state.descriptions.get(provider), ""), element("span", "", [author.name, author.roleTitle || author.role].filter(Boolean).join(" · ")));
  node.append(badge);
}
// A join notice names the agent's model and effort, e.g. "gpt-6-luna · high".
const FOLDER_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 4a1 1 0 0 1 1-1h3.6l1.5 1.5h5.9a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z"/></svg>';
// A joined agent with its own working folder (BT-102) also shows where it works.
const ownAgentFolder = (agent, mainCwd) => agent?.cwd && folderKey(agent.cwd) !== folderKey(mainCwd || "") ? agent.cwd : "";
const noticeDetail = (agent, mainCwd) => {
  const folder = ownAgentFolder(agent, mainCwd);
  return [agent?.model, agent?.effort, folder ? t("profiles.worksIn", { folder: folderName(folder) }) : ""].filter(Boolean).join(" · ");
};
async function removeParticipant(view, participant) {
  const answer = await askDialog({ title: t("group.removeTitle"), message: t("group.removeConfirm", { name: participant.name }), confirmLabel: t("group.remove"), danger: true });
  if (answer !== null) { await channelSend(view.channel, { type: "group", action: "remove", participantId: participant.id }); await refreshSessions(); }
}
// In the main chat a joined agent's name opens a menu to remove it; the participant is looked up on click, so
// history rendered before the chat connected still works once it is live.
function addParticipantMenu(view, node, author) {
  const badge = node.querySelector(".author-badge");
  if (!badge || view.readOnlyParticipant || !author?.name || author.name === "Master" || author.kind === "user") return;
  badge.classList.add("participant-menu");
  badge.addEventListener("click", () => {
    const participant = view.groupParticipants.find((item) => item.name === author.name);
    openChoiceMenu(badge, [{ label: t("group.removeFromChat"), disabled: !participant || !view.channel, reason: participant ? t("group.openMainToRemove") : t("group.participantLeft"), run: () => removeParticipant(view, participant) }]);
  });
}
function addGroupMessage(view, text, author, options = {}) {
  const node = element("div", `msg ${author?.kind === "user" ? "user" : "agent markdown-body"}${options.notice ? " group-notice" : ""}`);
  if (author?.profileId) {
    node.dataset.agentProfile = author.profileId;
    node.dataset.agentColor = state.profiles.find((profile) => profile.id === author.profileId)?.color || "none";
  }
  addAuthorBadge(node, author, author?.provider || author?.engine || "");
  addParticipantMenu(view, node, author);
  if (author?.kind === "user") {
    const displayText = String(text || "").split("\n").map((line) => line.startsWith("\\[[from:") ? line.slice(1) : line).join("\n");
    const body = element("div", "group-message-body", displayText);
    node.append(body);
    messageSources.set(node, text);
    addMessageImages(node, options.images || [], options.imageCount ?? options.images?.length ?? 0);
  } else {
    const body = element("div", "markdown-body");
    renderMarkdown(body, text);
    node.append(body);
    messageSources.set(node, text);
  }
  if (options.detail) node.append(element("div", "group-notice-detail", options.detail));
  if (options.summary) {
    const details = element("details", "");
    details.append(element("summary", "", t("group.summaryDisclosure")), element("div", "summary", `${options.summary}${options.reminder ? `\n\n${options.reminder}` : ""}`));
    node.append(details);
  }
  return appendMessage(view, node, options.forceScroll === true);
}
// Tool inputs arrive as a bounded JSON summary string; show its fields as "key: value" lines.
const describeInput = (input) => {
  const raw = typeof input === "string" ? input : input?.summary;
  try {
    const fields = JSON.parse(raw);
    return Object.entries(fields).filter(([key]) => key !== "kind").map(([key, value]) => `${key}: ${value}`).join("\n");
  } catch { return raw || ""; }
};
// A run of tool calls between messages collapses into one "Tool calls: N" line; expanding it lists the calls.
// While a group is the newest item, other activity lines (thinking, notices) join it so they do not split the run.
const openToolGroup = (view) => {
  const last = view.messages.lastElementChild;
  return last?.classList.contains("tool-group") && !last.classList.contains("voice-instructions") ? last : null;
};
function addToolGroup(view) {
  const group = element("details", "tool-group");
  const summary = element("summary");
  summary.append(element("span", "label"), element("span", "fail"));
  group.append(summary, element("div", "tool-list"));
  return appendMessage(view, group);
}
// Use the tool disclosure's markup and styling, but keep this as a separate transcript item.
function addInstructionDisclosure(view, text) {
  const parsed = splitAgentChatInstructions(text);
  if (!parsed.block) return null;
  const details = element("details", "tool-group activity voice-instructions");
  const summary = element("summary");
  summary.append(element("span", "label", t(parsed.instructions === "removed" ? "wake.instructionsRemoved" : "wake.instructionsAdded")));
  const body = element("div", "tool-list");
  body.append(element("pre", "", parsed.block));
  details.append(summary, body);
  return appendMessage(view, details);
}
function updateToolGroup(group) {
  if (!group) return;
  const calls = group.querySelectorAll(":scope > .tool-list > .activity.tool");
  const failed = [...calls].filter((call) => call.querySelector("summary .fail")).length;
  group.querySelector(":scope > summary .label").textContent = t("toolCalls", { count: calls.length });
  group.querySelector(":scope > summary .fail").textContent = failed ? ` · ${t("toolsFailed", { count: failed })}` : "";
}
function addActivity(view, label, body, className = "", group = openToolGroup(view)) {
  const details = element("details", `activity ${className}`.trim());
  const summary = element("summary");
  summary.append(element("span", "label", label));
  details.append(summary, element("pre", "", body || ""));
  if (!group) return appendMessage(view, details);
  const stick = sticks(view);
  group.querySelector(":scope > .tool-list").append(details);
  scrollToEnd(stick);
  return details;
}
function addToolCall(view, name, input, callId) {
  const body = describeInput(input);
  const firstLine = body.split("\n")[0] || "";
  const group = openToolGroup(view) || addToolGroup(view);
  const node = addActivity(view, `${t("tool")} · ${name}${firstLine ? ` — ${firstLine}` : ""}`, body, "tool", group);
  updateToolGroup(group);
  if (callId) view.tools.set(callId, node);
  if (callId) node.dataset.callId = callId;
  return node;
}
// A finished background task: one "Task · summary" line like a tool call; expanding it shows the notification.
// It stays on its own line rather than folding into a "Tool calls: N" group, as the terminal shows it.
const addTaskNotice = (view, summary, detail) => addActivity(view, `${t("task")} · ${summary}`, detail || summary, "task", null);
const addDivider = (view, text, className = "") => appendMessage(view, element("div", `divider ${className}`.trim(), text));
// Slash-command output: Markdown reports (/context) render as Markdown, plain text keeps its line layout.
function addCommandOutput(view, text) {
  const node = element("div", "msg command-output");
  if (/^#{1,6} |\n\|/m.test(text)) { node.classList.add("markdown-body"); renderMarkdown(node, text); }
  else { node.append(element("pre", "plain", text)); messageSources.set(node, text); }
  return appendMessage(view, node);
}
const addCommandMessage = (view, text, forceScroll) => { const node = addUserMessage(view, text, forceScroll); node.classList.add("command"); return node; };
const formatTokens = (value) => value >= 1e6 ? `${+(value / 1e6).toFixed(1)}M` : value >= 1000 ? `${+(value / 1000).toFixed(1)}k` : String(value);
function addCompacted(view, event = {}) {
  const text = Number.isFinite(event.preTokens) && Number.isFinite(event.postTokens) ? t("compactedTokens", { before: formatTokens(event.preTokens), after: formatTokens(event.postTokens) }) : t("compacted");
  addDivider(view, text, "compacted");
}
// The summary the session continues from; collapsed, since it is long and rarely read.
function addCompactSummary(view, text) {
  if (!view.messages.lastElementChild?.classList.contains("compacted")) addCompacted(view);
  addActivity(view, t("compactSummary"), text, "compact-summary", null);
}

// Typing dots: a reply bubble with three dots lit in turn and a Cancel button while the shown session works. While
// reply text streams (or an approval card waits) the dots and bubble hide and only Cancel stays. One node, placed
// after the shown view's messages, so it never counts as the last message (tool calls group with the message before them).
const typing = element("div", "msg agent typing");
const typingDots = element("span", "typing-dots");
typingDots.setAttribute("role", "status"); typingDots.setAttribute("aria-label", t("working"));
typingDots.append(element("span"), element("span"), element("span"));
const typingCancel = element("button", "typing-cancel", t("cancel"));
typingCancel.type = "button";
typingCancel.addEventListener("click", () => {
  if (!current?.channel || !current.busy) return;
  typingCancel.disabled = true;
  void channelSend(current.channel, { type: "interrupt" });
});
typing.append(typingDots, typingCancel);
function updateTyping() {
  const view = current;
  if (!view || view.selectedAgentId || view.readOnlyParticipant || !view.busy || !view.channel) { typing.remove(); typingCancel.disabled = false; return; }
  typing.classList.toggle("quiet", Boolean(view.stream || view.approvals.size));
  if (typing.previousElementSibling === view.messages) return;
  const stick = nearBottom();
  view.messages.after(typing);
  scrollToEnd(stick);
}

function startStream(view) {
  view.stream = { node: addAgentMessage(view, ""), text: "", frame: 0 };
  view.stream.node.classList.add("streaming");
  updateTyping();
  return view.stream;
}
function renderStream(view) {
  const stream = view.stream;
  if (!stream || stream.frame) return;
  stream.frame = requestAnimationFrame(() => {
    stream.frame = 0;
    const stick = sticks(view);
    renderMarkdown(stream.node, stream.text);
    scrollToEnd(stick);
  });
}
function endStream(view) {
  const stream = view.stream;
  if (!stream) return;
  if (stream.frame) cancelAnimationFrame(stream.frame);
  renderMarkdown(stream.node, stream.text);
  stream.node.classList.remove("streaming");
  if (!stream.text.trim()) stream.node.remove();
  view.stream = null;
  updateTyping();
}

// Links in rendered Markdown: web links are routed by the host; local paths open as Persephone pages.
$("#views").addEventListener("click", (event) => {
  const link = event.target.closest?.("a[href]");
  if (!link) return;
  const href = link.getAttribute("href") || "";
  if (/^(https?:|mailto:)/i.test(href) || href.startsWith("#")) return;
  event.preventDefault();
  let target = href.replace(/^file:\/\/\/?/i, "");
  try { target = decodeURI(target); } catch { /* keep the raw href */ }
  const absolute = /^[a-z]:[\\/]/i.test(target) || target.startsWith("\\\\") || target.startsWith("/");
  if (!absolute && current?.cwd) target = `${current.cwd.replace(/[\\/]+$/, "")}\\${target.replace(/\//g, "\\")}`;
  void Promise.resolve(persephone.openRawLink(target)).catch((error) => showError(error.message));
});

// Copy and open buttons for the hovered message. One toolbar moves into whichever message the pointer is over, so
// re-rendering a streaming message never leaves a stale copy behind.
const ICONS = {
  copy: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5"/></svg>',
  copied: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7"/></svg>',
  open: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8.5 2.5h5v5M13.5 2.5L7 9M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3"/></svg>',
};
const messageActions = element("div", "msg-actions");
for (const [action, label] of [["copy", "message.copy"], ["open", "message.open"]]) {
  const button = element("button", "msg-action");
  button.type = "button"; button.dataset.action = action; button.title = t(label); button.setAttribute("aria-label", t(label));
  button.innerHTML = ICONS[action];
  messageActions.append(button);
}
// One copy button for code blocks, moved into whichever block the pointer is over, like the message toolbar.
const codeCopy = element("button", "msg-action code-copy");
codeCopy.type = "button"; codeCopy.title = t("code.copy"); codeCopy.setAttribute("aria-label", t("code.copy"));
codeCopy.innerHTML = ICONS.copy;
$("#views").addEventListener("mouseover", (event) => {
  const message = event.target.closest?.(".msg");
  if (message && messageSources.has(message) && messageActions.parentNode !== message) message.append(messageActions);
  const block = event.target.closest?.(".code-block");
  if (block && codeCopy.parentNode !== block) block.append(codeCopy);
  const tableBlock = event.target.closest?.(".table-block");
  if (tableBlock && tableActions.parentNode !== tableBlock) tableBlock.append(tableActions);
});
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); } catch { await persephone.clipboard.writeText(text); }
}
codeCopy.addEventListener("click", (event) => {
  event.stopPropagation();
  const pre = codeCopy.parentNode?.querySelector("pre");
  if (!pre) return;
  // marked ends every fenced block with a newline; the copy leaves it out.
  void copyText(pre.textContent.replace(/\n$/, "")).then(() => {
    codeCopy.innerHTML = ICONS.copied;
    setTimeout(() => { codeCopy.innerHTML = ICONS.copy; }, 1200);
  }, (error) => showError(error.message));
});
// Copy and Open for tables, moved into whichever table the pointer is over, like the code-block button.
const tableActions = element("div", "msg-actions table-actions");
for (const [action, label] of [["copy", "table.copy"], ["open", "table.open"]]) {
  const button = element("button", "msg-action");
  button.type = "button"; button.dataset.action = action; button.title = t(label); button.setAttribute("aria-label", t(label));
  button.innerHTML = ICONS[action];
  tableActions.append(button);
}
const tableRows = (table) => Array.from(table.rows, (row) => Array.from(row.cells, (cell) => cell.innerText.replace(/\s*\n\s*/g, " ").trim()));
const csvValue = (value) => /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
// Standalone markup with inline borders: Word, Teams and Outlook have none of the board's styles.
function tableHtml(table) {
  const copy = table.cloneNode(true);
  for (const node of [copy, ...copy.querySelectorAll("*")]) {
    const align = node.getAttribute("align") || node.style?.textAlign;
    for (const name of node.getAttributeNames()) if (!["href", "colspan", "rowspan", "align"].includes(name)) node.removeAttribute(name);
    if (node.matches("th, td")) node.setAttribute("style", `border:1px solid #999;padding:4px 8px;vertical-align:top${align ? `;text-align:${align}` : ""}`);
  }
  copy.setAttribute("style", "border-collapse:collapse");
  return copy.outerHTML;
}
async function copyTable(table, button) {
  // Tab-separated plain text: Excel splits it into cells, where comma-separated text would stay in one column.
  const text = tableRows(table).map((cells) => cells.map((cell) => cell.replace(/\t/g, " ")).join("\t")).join("\r\n");
  try {
    const blob = (value, type) => new Blob([value], { type });
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob(text, "text/plain"), "text/html": blob(tableHtml(table), "text/html") })]);
  } catch {
    await persephone.clipboard.writeText(text);
  }
  button.innerHTML = ICONS.copied;
  setTimeout(() => { button.innerHTML = ICONS.copy; }, 1200);
}
tableActions.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  const table = tableActions.parentNode?.querySelector("table");
  if (!button || !table) return;
  event.stopPropagation();
  const csv = tableRows(table).map((cells) => cells.map(csvValue).join(",")).join("\r\n");
  const action = button.dataset.action === "copy" ? copyTable(table, button)
    : persephone.openContent({ editor: "grid-csv", language: "csv", title: "table.csv", content: csv, csvHeaderRow: true });
  void Promise.resolve(action).catch((error) => showError(error.message));
});
const escapeHtml = (text) => text.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
// Rendered HTML of a message without the toolbar, so formatted text pastes into apps like Teams.
function messageHtml(message) {
  if (!message.classList.contains("markdown-body")) return `<div style="white-space:pre-wrap">${escapeHtml(messageSources.get(message))}</div>`;
  const copy = message.cloneNode(true);
  copy.querySelector(".msg-actions")?.remove();
  copy.querySelector(".code-copy")?.remove();
  copy.querySelector(".table-actions")?.remove();
  return copy.innerHTML;
}
async function copyMessage(message, button) {
  const text = messageSources.get(message);
  try {
    const blob = (value, type) => new Blob([value], { type });
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob(text, "text/plain"), "text/html": blob(messageHtml(message), "text/html") })]);
  } catch {
    await persephone.clipboard.writeText(text);
  }
  button.innerHTML = ICONS.copied;
  setTimeout(() => { button.innerHTML = ICONS.copy; }, 1200);
}
// The page title is the message's first line without Markdown markers.
const messageTitle = (text, imageCount = 0) => (text.split("\n").map((line) => line.replace(/^[#>*\-\s`]+|[*_`]+/g, "").trim()).find(Boolean) || (imageCount ? t("images.imageOnlyTitle") : t("message.untitled"))).slice(0, 60);
messageActions.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  const message = messageActions.parentNode;
  if (!button || !messageSources.has(message)) return;
  event.stopPropagation();
  const text = messageSources.get(message);
  const action = button.dataset.action === "copy" ? copyMessage(message, button)
    : persephone.openContent({ editor: "md-view", language: "markdown", title: messageTitle(text), content: text });
  void Promise.resolve(action).catch((error) => showError(error.message));
});

const formatUsage = (usage) => {
  if (!usage) return "";
  const parts = [];
  if (Number.isFinite(usage.inputTokens)) parts.push(`in ${usage.inputTokens}`);
  if (Number.isFinite(usage.outputTokens)) parts.push(`out ${usage.outputTokens}`);
  if (usage.cachedTokens) parts.push(`cached ${usage.cachedTokens}`);
  if (Number.isFinite(usage.costUsd)) parts.push(`$${usage.costUsd.toFixed(4)}`);
  return parts.join(" · ");
};

// ── Footer status bar: plain text separated by thin dividers (the host caps the catalog at eight items) ──
// Model, effort and context fill show under the message box instead. The host has no divider item, and plain
// text in its start group stretches, so the two usage limits share one start item; the end group interleaves
// divider items, each shown only while both of its neighbours are.
const DIVIDER = "│";
const FOOTER_END = ["tokens", "turnCost", "sessionCost"];
const statusBar = persephone.statusBar;
const footerText = new Map();
const setChip = (id, text, patch = {}) => { footerText.set(id, text || ""); statusBar?.update(id, { text: text || "", hidden: !text, ...patch }); };
function updateDividers() {
  const shown = FOOTER_END.filter((id) => footerText.get(id));
  FOOTER_END.slice(0, -1).forEach((id, index) => statusBar?.update(`divider${index}`, { hidden: !shown.includes(id) || shown.at(-1) === id }));
}
function resetFooter() {
  footerText.clear();
  statusBar?.set([
    { id: "limits", type: "text", text: "", hidden: true },
    ...FOOTER_END.flatMap((id, index) => [
      ...(index ? [{ id: `divider${index - 1}`, type: "text", text: DIVIDER, tone: "muted", align: "end", hidden: true }] : []),
      { id, type: "text", text: "", tone: "muted", align: "end", hidden: true },
    ]),
  ]);
}
const percentTone = (percent) => percent >= 90 ? "error" : percent >= 70 ? "accent" : "normal";
const resetsTitle = (label, resetsAt) => resetsAt ? `${label} — ${t("resets")} ${new Date(resetsAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : label;
// Both limits in one item, toned by the fuller one; the tooltip lists each reset time.
function updateFooter(status, view = current) {
  if (!capabilities(view).rateLimits) { setChip("limits", ""); return; }
  const limits = [["limit5h", "fiveHour", "5h"], ["limit7d", "sevenDay", "7d"]]
    .map(([id, key, label]) => ({ id, label, limit: status.limits?.[key] })).filter((entry) => entry.limit);
  setChip("limits", limits.map(({ label, limit }) => `${label} ${limit.percent}%`).join(`  ${DIVIDER}  `), {
    tone: percentTone(Math.max(0, ...limits.map(({ limit }) => limit.percent))),
    title: limits.map(({ id, limit }) => resetsTitle(t(id), limit.resetsAt)).join("\n"),
  });
}
function updateFooterUsage(usage, sessionCost, view = current) {
  if (!usage) return;
  setChip("tokens", capabilities(view).tokenUsage ? formatUsage({ ...usage, costUsd: undefined }) : "", { title: t("lastTurnTokens") });
  setChip("turnCost", capabilities(view).costUsage && Number.isFinite(usage.costUsd) ? `$${usage.costUsd.toFixed(4)}` : "", { title: t("lastTurnCost") });
  setChip("sessionCost", capabilities(view).costUsage && sessionCost ? `${t("session")} $${sessionCost.toFixed(2)}` : "", { title: t("sessionCost") });
  updateDividers();
}
// The footer shows the view on screen; each view keeps its last status and usage.
function renderFooter(view) {
  resetFooter();
  if (view.footer) updateFooter(view.footer, view);
  updateFooterUsage(view.usage, view.sessionCost, view);
}

// ── Service channels ───────────────────────────────────────────────────────
const channelSend = async (channel, message) => {
  if (!channel.writable) await channel.whenWritable();
  channel.send(message);
};
// A session's state marker: the engine icon its description names (icons/<icon>.svg, drawn as a mask so CSS colors it)
// in the engine's iconColor, or the plain dot when the description has no icon.
function engineIcon(description, stateClass, group = false) {
  const icon = group ? "group" : /^[a-z0-9-]{1,40}$/.test(description?.icon || "") ? description.icon : "";
  const marker = element("span", `${icon ? "engine-icon" : "session-dot"} ${stateClass}`.trim());
  if (group) { marker.setAttribute("role", "img"); marker.setAttribute("aria-label", t("group.iconLabel")); }
  if (icon) marker.style.setProperty("--engine-icon", `url("icons/${icon}.svg")`);
  if (icon && /^#[0-9a-f]{6}$/i.test(description.iconColor || "")) marker.style.setProperty("--engine-color", description.iconColor);
  return marker;
}
// A request with provider: null goes to the service unrouted (list-sessions then merges every engine).
async function discovery(request) {
  const { provider, ...rest } = request;
  const routed = provider === null ? null : provider || current?.provider || state.defaultProvider;
  const channel = await persephone.service.openChannel({ ...rest, ...(routed ? { provider: routed } : {}) });
  return new Promise((resolve) => {
    channel.onMessage((message) => resolve({ message, channel }));
    channel.onClose(() => resolve({ message: null, channel }));
  });
}
function applyDescription(message, view = null) {
  const provider = message.provider || "";
  state.descriptions.set(provider, message);
  if (Array.isArray(message.catalog)) {
    state.catalog = message.catalog;
    for (const item of state.catalog) if (item?.provider) state.descriptions.set(item.provider, item);
  }
  state.defaultProvider ||= provider;
  if (view) view.description = message; else state.description = message;
  state.capabilities = message.capabilities || {};
  state.setup = message.setup || { required: false, ready: true };
  if (message.models?.length) state.models = message.models;
  if (view) view.defaults = message.defaults || null;
  else if (message.defaults) state.defaults = message.defaults;
  renderChips();
}
const openViewChannel = (view, request) => persephone.service.openChannel({ ...request, ...(view?.provider ? { provider: view.provider } : {}) });
async function refreshDescription() {
  const { message } = await discovery({ type: "describe", ...(current?.provider ? { provider: current.provider } : {}) });
  if (message?.type === "description") {
    applyDescription(message, current?.provider ? current : null);
    if (current && !current.id && !current.channel && !current.provider) {
      current.provider = state.defaultProvider;
      current.description = state.descriptions.get(current.provider) || message;
    }
  }
  const caps = capabilities();
  $("#consent").classList.toggle("hidden", !caps.providerSetup || state.setup?.ready !== false);
  if (caps.sessionStore && !state.sessions.length) await refreshSessions();
  // No session store, or no description at all: nothing more will load, so drop the spinner.
  else if (!state.sessionsLoaded && (!caps.sessionStore || message?.type !== "description")) { state.sessionsLoaded = true; renderSessions(); }
}
// Defaults depend on the folder (its project and local Claude settings), so a view not yet running asks for its own.
async function refreshDefaults(view) {
  const cwd = view.cwd || (view.id ? "" : $("#cwd").value.trim());
  const { message } = await discovery({ type: "describe", ...(view.provider ? { provider: view.provider } : {}), ...(cwd ? { cwd } : {}) });
  if (message?.type === "description") applyDescription(message, view);
}
function capabilities(view = current) { return view?.description?.capabilities || state.description?.capabilities || {}; }
function providerDescription(view = current) { return view?.description || state.description || {}; }

// ── Model and effort chips under the composer ──────────────────────────────
// A view uses the model and effort picked for it, or else the defaults the service reports (the board settings,
// then Claude Code's own settings, then Opus at medium effort). A session the board runs reports what it uses.
const isLive = (view) => Boolean(view?.channel && view.live);
// Listed ids show their display names; a full model id such as "claude-opus-5-5" shows as "Opus 5.5".
function modelLabel(id, models = state.models) {
  const listed = models.find((model) => model.id === id);
  if (listed?.label) return listed.label.replace(/\s*\(CLI alias\)$/, "");
  return id || t("default");
}
const viewDefaults = (view) => view.defaults || providerDescription(view).defaults || state.defaults;
const viewModel = (view) => (isLive(view) && view.footer?.model) || view.model || viewDefaults(view).model || "";
const viewEffort = (view) => (isLive(view) && view.footer?.effort) || view.effort || viewDefaults(view).effort || "";
// Permission modes the page offers, as the terminal names them; a running session reports its own (which may be
// another one, such as "default" after a typed command). Every new chat starts in Auto; the last pick is not kept.
const modeDescriptors = (view = current) => providerDescription(view).chatOptions?.permissionModes || [];
const modeDescriptor = (id, view = current) => modeDescriptors(view).find((mode) => mode.id === id);
const viewMode = (view) => (isLive(view) && view.footer?.mode) || view.mode || viewDefaults(view).mode || modeDescriptors(view)[0]?.id || "";
function renderChips() {
  const view = current;
  $("#composer-meta").classList.toggle("hidden", !view || Boolean(view.selectedAgentId));
  if (!view) return;
  const mode = viewMode(view), selectedMode = modeDescriptor(mode, view);
  $("#mode-chip").textContent = selectedMode?.labelKey ? t(selectedMode.labelKey) : "";
  $("#mode-chip").dataset.mode = mode;
  const models = providerDescription(view).models || state.models;
  const engine = $("#engine-chip");
  engine.textContent = providerDescription(view).providerLabel || t(providerDescription(view).providerLabelKey || "provider.claude");
  engine.classList.toggle("hidden", Boolean(view.id || view.channel) || state.catalog.length < 2);
  $("#model-chip").textContent = (isLive(view) && view.footer?.modelLabel) || modelLabel(viewModel(view), models);
  $("#model-chip").classList.toggle("hidden", !capabilities().modelSelection);
  $("#effort-chip").classList.toggle("hidden", !capabilities().effortSelection);
  $("#mode-chip").classList.toggle("hidden", !capabilities().permissionModes);
  $("#effort-chip").textContent = viewEffort(view) || t("defaultEffort");
  // Context fill, from the session's last status; it highlights at 70% and 90% like the footer's limit chips.
  const status = view.footer || {};
  const chip = $("#context-chip");
  chip.textContent = capabilities(view).contextUsage ? Number.isFinite(status.contextPercent) ? `${t("context")} ${status.contextPercent}%` : Number.isFinite(status.contextTokens) ? `${t("context")} ${formatTokens(status.contextTokens)}` : "" : "";
  chip.classList.toggle("hidden", !chip.textContent);
  chip.dataset.tone = percentTone(status.contextPercent || 0);
  chip.title = capabilities(view).contextUsage && status.contextWindow ? `${(status.contextTokens || 0).toLocaleString()} / ${status.contextWindow.toLocaleString()} ${t("tokens")}` : t("context");
  const canInvite = Boolean(view && !view.selectedAgentId && !view.readOnlyParticipant);
  $("#group-invite").classList.toggle("hidden", !canInvite);
  $("#group-stop").classList.toggle("hidden", !view.groupMain || !view.channel || view.groupLoading || !view.groupParticipants.length);
}
function groupProfiles(view = current) { return view?.groupProfiles ?? state.profiles ?? []; }
function profileAvailability(profile) {
  const description = state.descriptions.get(profile.provider);
  if (!description || description.available === false || (profile.provider === "claude" && !description.setup?.ready)) return { available: false, reason: t("profiles.providerUnavailable") };
  if (!(description.models || []).some((model) => model.id === profile.model)) return { available: false, reason: t("profiles.modelUnavailable") };
  return { available: true, reason: "" };
}
function renderParticipantBadges(view = current) {
  for (const badge of view?.messages.querySelectorAll(".author-badge[data-author-name]") || []) {
    const participant = state.groupIndex.find((group) => group.mainSessionId === (view.readOnlyParticipant?.mainSessionId || view.id))?.participants.find((item) => item.name === badge.dataset.authorName);
    const provider = badge.dataset.authorName === "Master" ? view.provider : participant?.provider;
    if (!provider) continue;
    const label = badge.querySelector("span:last-child")?.textContent || badge.dataset.authorName;
    badge.replaceChildren(engineIcon(state.descriptions.get(provider), ""), element("span", "", label));
  }
}
async function ensureGroupChannel(view) {
  if (view.channel && view.groupMain && !view.groupLoading) return true;
  if (!view.cwd && !view.id) view.cwd = $("#cwd").value.trim();
  if (!view.cwd && !view.id) { setViewError(view, t("cwdRequired")); return false; }
  if (!view.channel) {
    view.groupLoading = true;
    const ready = new Promise((resolve) => view.liveWaiters.push(resolve));
    if (!(await connect(view))) return false;
    if (!(await ready)) return false;
  }
  if (view.groupLoading) await new Promise((resolve) => (view.groupDataWaiters ||= []).push(resolve));
  return Boolean(view.channel && view.groupMain);
}
async function inviteProfile(view, profile) {
  if (!(await ensureGroupChannel(view))) return;
  const historyText = view.groupMessages.map((item) => `${authorHeaderForUi(item.author)}\n${item.text}`).join("\n\n");
  await channelSend(view.channel, { type: "group", action: "invite", profileId: profile.id, historyText });
}
function authorHeaderForUi(author) { return author?.roleTitle || author?.role ? `[[from: ${author.name} | role: ${author.roleTitle || author.role}]]` : `[[from: ${author?.name || "user"}]]`; }
async function openInviteMenu() {
  if (!current) return;
  await refreshProfileCatalog();
  const view = current, profiles = groupProfiles(view);
  // A history-only chat has no live roster yet; the sidebar index knows who already joined.
  const participants = view.groupParticipants?.length ? view.groupParticipants : (state.groupIndex.find((group) => group.mainSessionId === view.id)?.participants || []).filter((item) => !item.removed);
  const items = profiles.map((profile) => {
    const duplicate = participants.some((item) => item.profileId === profile.id || item.name.toLowerCase() === profile.name.toLowerCase());
    const availability = profileAvailability(profile);
    const reason = duplicate ? t("profiles.alreadyJoined") : availability.reason;
    const folder = ownAgentFolder(profile, view.cwd || $("#cwd").value.trim());
    const desc = reason || (folder ? t("profiles.worksIn", { folder: folderName(folder) }) : "");
    return { label: `${profile.name} (${profile.roleTitle})`, desc, disabled: Boolean(reason), reason, run: () => inviteProfile(view, profile) };
  });
  items.push({ label: t("profiles.editAgents"), run: () => openConfig("profiles") });
  openChoiceMenu($("#group-invite"), items);
}
$("#group-invite").addEventListener("click", () => void openInviteMenu().catch((error) => showError(error.message || t("profiles.error"))));
$("#group-stop").addEventListener("click", () => current?.channel && void channelSend(current.channel, { type: "group", action: "stop-all" }));
$("#group-stop").addEventListener("click", () => void refreshSessions());
const choiceMenu = $("#choice-menu");
let choiceAnchor = null;
function closeChoiceMenu() { choiceMenu.classList.add("hidden"); choiceAnchor?.classList.remove("open"); choiceAnchor = null; }
// A small menu above a chip; each item is { label, desc, current, disabled, run }.
function openChoiceMenu(anchor, items, note = "") {
  closeChoiceMenu();
  choiceMenu.replaceChildren(...items.map((item) => {
    const button = element("button", item.current ? "current" : "");
    button.type = "button"; button.disabled = Boolean(item.disabled);
    if (item.disabled && item.reason) button.title = item.reason;
    button.setAttribute("role", "menuitemradio"); button.setAttribute("aria-checked", String(Boolean(item.current)));
    button.append(element("span", "label", item.label));
    if (item.desc) button.append(element("span", "desc", item.desc));
    button.addEventListener("click", () => { closeChoiceMenu(); if (!item.current) void Promise.resolve(item.run()).catch((error) => showError(error.message)); });
    return button;
  }));
  if (note) choiceMenu.append(element("p", "note", note));
  choiceMenu.classList.remove("hidden");
  const rect = anchor.getBoundingClientRect();
  choiceMenu.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - choiceMenu.offsetWidth - 4))}px`;
  choiceMenu.style.top = `${Math.max(4, rect.top - choiceMenu.offsetHeight - 4)}px`;
  anchor.classList.add("open"); choiceAnchor = anchor;
}
function changeEngine(view, description) {
  if (!view || !description?.provider || view.id || view.channel) return;
  view.provider = description.provider;
  view.description = description;
  view.model = "";
  view.effort = "";
  view.mode = description.defaults?.mode || "";
  view.defaults = description.defaults || {};
  rememberSession();
  renderChips();
  void refreshDefaults(view).catch(() => {});
}
function showEngineMenu() {
  const view = current, anchor = $("#engine-chip");
  if (!view || view.id || view.channel || state.catalog.length < 2) return;
  if (choiceAnchor === anchor) { closeChoiceMenu(); return; }
  const items = state.catalog.map((description) => ({
    label: description.providerLabel || t(description.providerLabelKey || "provider.claude"),
    desc: description.available === false ? t(description.unavailableReasonKey || "providerUnavailable") : "",
    current: description.provider === view.provider,
    disabled: description.available === false,
    run: () => changeEngine(view, description),
  }));
  openChoiceMenu(anchor, items);
}
document.addEventListener("mousedown", (event) => { if (choiceAnchor && !choiceMenu.contains(event.target) && !choiceAnchor.contains(event.target)) closeChoiceMenu(); });
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && choiceAnchor) closeChoiceMenu(); });
// A running session lists its own models and answers which one it uses; a view that is not running uses the
// service's listing and applies the choice when the session starts or resumes.
async function modelListing(view) {
  if (isLive(view)) { const result = await control(view, "models"); return { models: result.models || [], selected: result.current }; }
  await refreshDefaults(view);
  return { models: providerDescription(view).models || state.models, selected: viewModel(view) };
}
// Like the terminal, a running session changes model or effort only between turns.
async function showModelMenu() {
  if (!capabilities().modelSelection) return;
  const view = current, anchor = $("#model-chip");
  if (choiceAnchor === anchor) { closeChoiceMenu(); return; }
  const live = isLive(view);
  const { models, selected } = await modelListing(view);
  if (view !== current) return;
  // Only the engine the view uses (the engine chip picks it for a new chat): its models, without other engines'.
  const description = providerDescription(view);
  const items = description.available === false
    ? [{ label: description.providerLabel || t(description.providerLabelKey || "provider.claude"), desc: t(description.unavailableReasonKey || "providerUnavailable"), disabled: true, run: () => {} }]
    : models.filter((model) => model.id && model.id !== "default").map((model) => ({
    label: modelLabel(model.id, models), desc: model.description || "", current: model.id === selected, disabled: live && view.busy,
    run: async () => {
      if (live) { await control(view, "set-model", { model: model.id }); addDivider(view, t("modelSet", { model: modelLabel(model.id, models) })); return; }
      view.model = model.id;
      const efforts = model.efforts || [];
      if (efforts.length && !efforts.includes(viewEffort(view))) view.effort = efforts.includes("medium") ? "medium" : efforts[0];
      renderChips();
    },
  }));
  openChoiceMenu(anchor, items, live ? t(view.busy ? "changeBusy" : "modelSwitchNote") : "");
}
async function showEffortMenu() {
  if (!capabilities().effortSelection) return;
  const view = current, anchor = $("#effort-chip");
  if (choiceAnchor === anchor) { closeChoiceMenu(); return; }
  const live = isLive(view);
  const { models, selected } = await modelListing(view);
  if (view !== current) return;
  if (!capabilities(view).effortSelection) return;
  const efforts = models.find((model) => model.id === selected)?.efforts || [];
  const effort = viewEffort(view);
  if (!efforts.length) return;
  openChoiceMenu(anchor, efforts.map((level) => ({
    label: level, current: level === effort, disabled: live && view.busy,
    run: async () => {
      // The CLI applies /effort to the running session only and answers with a confirmation line.
      if (live) {
        if (capabilities(view).slashCommands) await sendPrompt(view, `/effort ${level}`);
        else await control(view, "set-effort", { effort: level });
        return;
      }
      view.effort = level; renderChips();
    },
  })), live && view.busy ? t("changeBusy") : "");
}
// Unlike model and effort, the terminal switches modes mid-turn too (Shift+Tab), so the menu never waits.
function showModeMenu() {
  const view = current, anchor = $("#mode-chip");
  if (choiceAnchor === anchor) { closeChoiceMenu(); return; }
  const live = isLive(view), mode = viewMode(view);
  if (!capabilities(view).permissionModes) return;
  openChoiceMenu(anchor, modeDescriptors(view).map((descriptor) => ({
    label: t(descriptor.labelKey), desc: t(descriptor.descriptionKey), current: descriptor.id === mode,
    run: async () => {
      if (live) { await control(view, "set-mode", { mode: descriptor.id }); return; }
      view.mode = descriptor.id; renderChips();
    },
  })), live ? t("modeNote") : "");
}
$("#mode-chip").addEventListener("click", () => showModeMenu());
$("#engine-chip").addEventListener("click", () => showEngineMenu());
$("#context-chip").addEventListener("click", () => void showContextPanel().catch((error) => showError(error.message)));
$("#model-chip").addEventListener("click", () => void showModelMenu().catch((error) => showError(error.message)));
$("#effort-chip").addEventListener("click", () => void showEffortMenu().catch((error) => showError(error.message)));
$("#cwd").addEventListener("change", () => { if (current && !current.id) void refreshDefaults(current).catch(() => {}); });
// Persephone's own Select Folder dialog, reached through the app scripting the board already holds. The dialog waits
// for the user, so the call gets an hour instead of the bridge's 30-second default.
$("#cwd-browse").innerHTML = FOLDER_ICON;
$("#cwd-browse").addEventListener("click", async () => {
  const input = $("#cwd");
  try {
    const folders = await persephone.call("fs.showFolderDialog", { args: [{ title: t("cwd"), ...(input.value.trim() ? { defaultPath: input.value.trim() } : {}) }], timeoutMs: 3_600_000 });
    if (!folders?.length) return;
    input.value = folders[0];
    input.dispatchEvent(new Event("change"));
    prompt.focus();
  } catch (error) { showError(error.message); }
});

async function consentSdk(accept) {
  $("#accept").disabled = true;
  if (!accept) { $("#consent").classList.add("hidden"); $("#accept").disabled = false; return; }
  const provider = current?.provider || state.defaultProvider;
  const channel = await persephone.service.openChannel({ type: "provider-setup", action: "install", ...(provider ? { provider } : {}) });
  channel.onMessage(async (message) => {
    if (message.type === "provider-setup") {
      if (message.ready === false) { showError(message.error || t("error")); $("#accept").disabled = false; return; }
      $("#consent").classList.add("hidden"); await refreshDescription();
    }
  });
}

// ── Sidebar: recent sessions ───────────────────────────────────────────────
// Relative to today by calendar day: today, yesterday, -N days, then whole months, then whole years.
function formatWhen(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(date.getFullYear(), date.getMonth(), date.getDate())) / 864e5);
  if (days <= 0) return t("whenToday");
  if (days === 1) return t("whenYesterday");
  const months = (now.getFullYear() - date.getFullYear()) * 12 + now.getMonth() - date.getMonth() - (now.getDate() < date.getDate() ? 1 : 0);
  if (months < 1) return t("whenDays", { count: days });
  if (months < 12) return t(months === 1 ? "whenMonth" : "whenMonths", { count: months });
  const years = Math.floor(months / 12);
  return t(years === 1 ? "whenYear" : "whenYears", { count: years });
}
const formatWhenExact = (iso) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
};
const folderName = (dir) => (dir || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || dir || "";
// Windows paths compare case-insensitively and with either slash.
const folderKey = (dir) => (dir || "").replace(/\//g, "\\").replace(/[\\]+$/, "").toLowerCase();

// Board preferences (Wake mode, the wake session, microphone and thresholds, sidebar width...).
// Boards run in a non-persistent browser session, so localStorage is empty after every Persephone
// restart. Each preference is also saved in the board's persistent storage (persephone.storage, key
// "pref:<name>") and copied back into localStorage at load; localStorage stays the synchronous cache
// that the rest of the board reads.
const PREF_STORAGE_PREFIX = "pref:";
const prefsWritten = new Set(); // written since load: newer than the stored copy, never overwritten by restore
const prefsRestored = (async () => {
  try {
    const keys = (await persephone.storage.keys()).filter((key) => key.startsWith(PREF_STORAGE_PREFIX));
    // First run with persistent preferences: save what this session's localStorage already holds.
    if (!keys.length) {
      for (const item of Object.keys(localStorage).filter((key) => key.startsWith("claude-agent:"))) {
        try { await persephone.storage.set(`${PREF_STORAGE_PREFIX}${item.slice(13)}`, JSON.parse(localStorage.getItem(item))); } catch { /* not JSON */ }
      }
      return;
    }
    for (const key of keys) {
      const name = key.slice(PREF_STORAGE_PREFIX.length);
      const value = await persephone.storage.get(key);
      if (value === undefined || prefsWritten.has(name)) continue;
      try { localStorage.setItem(`claude-agent:${name}`, JSON.stringify(value)); } catch { /* storage unavailable */ }
    }
  } catch (error) { console.warn("Restoring preferences failed:", error); }
})();
const prefs = {
  read(key, fallback) { try { const value = localStorage.getItem(`claude-agent:${key}`); return value === null ? fallback : JSON.parse(value); } catch { return fallback; } },
  write(key, value) {
    prefsWritten.add(key);
    try { localStorage.setItem(`claude-agent:${key}`, JSON.stringify(value)); } catch { /* storage unavailable */ }
    void prefsRestored
      .then(() => persephone.storage.set(`${PREF_STORAGE_PREFIX}${key}`, value ?? null))
      .catch((error) => console.warn(`Saving preference ${key} failed:`, error));
  },
};
const isWakeSession = (item) => {
  const marker = prefs.read("wake-session", null);
  return Boolean(item?.id && marker?.id === item.id && marker.provider === item.provider);
};
// The routine wake states belong to the marked wake session (its badge and accent folder already show
// where it is), so they are shown only while that session is open. Error and occupied still need the
// user's action, possibly before any session is marked, so they show on every session.
let wakeStatusState = "off";
function syncWakeStatusVisibility() {
  const attention = wakeStatusState === "error" || wakeStatusState === "occupied";
  $("#wake-status").classList.toggle("hidden", !attention && !isWakeSession(current));
}
const wakeAssistant = window.createWakeAssistant({
  preferences: prefs,
  message: (key) => t(`wake.message.${key}`),
  lookupSession: (marker) => sessionFor(marker.id, marker.provider) || viewFor(marker.id, marker.provider),
  markedView: () => {
    const marker = prefs.read("wake-session", null);
    return marker ? viewFor(marker.id, marker.provider) : null;
  },
  selectProvider: (providers) =>
    providers?.find((item) => item.version === 1 && item.provider === voiceCapture.selected) ||
    providers?.find((item) => item.version === 1),
  resolveSession: resolveWakeSession,
  interruptSession: (view) => {
    if (!view.channel?.writable) throw new Error(t("wake.message.backpressure"));
    view.channel.send({ type: "interrupt" });
  },
  waitForIdle: async (view, timeout) => {
    const deadline = Date.now() + timeout;
    while (view.busy && view.channel && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return Boolean(view.channel && !view.busy);
  },
  async send(view, person, text) {
    if (!view.channel || view.busy) throw new Error(t("wake.sessionBusy"));
    const speaker = person.replace(/[\r\n]+/g, " ").trim();
    setViewError(view, "");
    view.wakePending = true;
    await sendPrompt(view, `[Speaker: ${speaker}]\n${text}`);
    if (view.error) {
      view.wakePending = false;
      throw new Error(view.error);
    }
    if (view.wakePending) view.busy = true;
    if (view !== current) {
      view.unread = true;
      renderSessions();
    }
  },
  render(state, detail, text) {
    wakeStatusState = state;
    $("#wake-status-text").textContent = t(`wake.state.${state}`) + (detail ? `: ${detail}` : "");
    $("#wake-request-text").textContent = text || "";
    // The state drives the styling: only error and occupied are called out, and they are the same two
    // that offer Retry, so the highlight and the action always appear together.
    $("#wake-status").dataset.state = state;
    $("#wake-retry").classList.toggle("hidden", state !== "occupied" && state !== "error");
    syncWakeStatusVisibility();
  },
});
$("#wake-retry").addEventListener("click", () => void wakeAssistant.setEnabled(prefs.read("wake-mode", false)));
window.addEventListener("unload", () => wakeAssistant.dispose());
window.addEventListener("storage", (event) => {
  if (!event.key?.startsWith("claude-agent:")) return;
  if (event.key === "claude-agent:wake-mode") {
    persephone.toolbar.update([{ id: "wake-mode", value: prefs.read("wake-mode", false) }]);
    void wakeAssistant.setEnabled(prefs.read("wake-mode", false));
  }
  if (event.key === "claude-agent:wake-session") { wakeAssistant.cancelListeningRequest(); renderSessions(); wakeAssistant.refresh(); }
  if (["claude-agent:wake-threshold", "claude-agent:wake-silence", "claude-agent:wake-device"].includes(event.key)) {
    if ($("#config-dialog").open && !wakeSettingsDirty()) loadWakeSettings();
    if (prefs.read("wake-mode", false)) void wakeAssistant.setEnabled(true);
  }
});
// Folder expansion is per page load: the most recent folder starts open, the rest collapsed.
const expandedFolders = new Set();
let folderTreeSeeded = false;

// ── Sidebar search ─────────────────────────────────────────────────────────
// Typing filters the list by session name at once. With the "Search in chats" toggle on the service also searches the stored
// messages (debounced); those matches join the name matches when they arrive. Neither the text nor the toggle is
// saved: a reloaded board starts unfiltered. While a search is active every folder with a match is open, and the
// folders collapsed during it are tracked apart from the normal expansion.
const SEARCH_DEBOUNCE_MS = 250;
const sessionSearch = { query: "", inChats: false, matches: null, pending: false, collapsed: new Set() };
let searchTimer = 0, searchChannel = null, searchSeq = 0;
const searchQuery = () => sessionSearch.query.trim();
function matchesSearch(item) {
  const query = searchQuery().toLowerCase();
  if (!query) return true;
  if (cleanSessionTitle(item.title).toLowerCase().includes(query)) return true;
  return Boolean(sessionSearch.inChats && sessionSearch.matches?.has(viewKey(item.id, item.provider)));
}
// keepMatches: the query is unchanged (the list refreshed), so the earlier answer stays until the new one arrives.
function scheduleChatSearch({ keepMatches = false } = {}) {
  clearTimeout(searchTimer);
  const seq = ++searchSeq;
  closeChannel(searchChannel); searchChannel = null;
  const query = searchQuery();
  if (!keepMatches) sessionSearch.matches = null;
  sessionSearch.pending = Boolean(sessionSearch.inChats && query);
  if (sessionSearch.pending) searchTimer = setTimeout(() => void runChatSearch(seq, query), SEARCH_DEBOUNCE_MS);
}
async function runChatSearch(seq, query) {
  const sessions = state.sessions.filter((item) => item.id).map((item) => ({ provider: item.provider, id: item.id }));
  const finish = () => { if (seq === searchSeq) { sessionSearch.pending = false; renderSessions(); } };
  let channel;
  try { channel = await persephone.service.openChannel({ type: "search-sessions", query, sessions }); }
  catch (error) { finish(); showError(error.message); return; }
  if (seq !== searchSeq) { closeChannel(channel); return; }
  searchChannel = channel;
  channel.onMessage((message) => {
    if (seq !== searchSeq) return;
    if (message?.type === "search-results") sessionSearch.matches = new Set((message.matches || []).map((match) => viewKey(match.id, match.provider)));
    else if (message?.type === "error") showError(message.message);
    finish();
  });
  channel.onClose(finish);
}
// The searched text is marked in session names, and (with "Search in chats") in the open chat's messages.
// A text whose lowercase form changes length cannot be mapped back to offsets, so it stays unmarked.
function highlightedText(className, text) {
  const span = element("span", className);
  const query = searchQuery().toLowerCase(), lower = text.toLowerCase();
  if (!query || lower.length !== text.length) { span.textContent = text; return span; }
  let at = 0;
  for (let hit = lower.indexOf(query); hit >= 0; hit = lower.indexOf(query, at)) {
    span.append(text.slice(at, hit), element("mark", "search-hit", text.slice(hit, hit + query.length)));
    at = hit + query.length;
  }
  span.append(text.slice(at));
  return span;
}
// The chat is painted with the CSS Custom Highlight API, so rendered messages are never rewritten. It is redone
// after the query, the shown chat or its messages change; a match split across formatting is not marked.
const CHAT_HIGHLIGHT_DELAY_MS = 150;
const chatHighlight = typeof Highlight === "function" && globalThis.CSS?.highlights ? new Highlight() : null;
let chatHighlightTimer = 0;
function scheduleChatHighlight() {
  if (!chatHighlight) return;
  clearTimeout(chatHighlightTimer);
  chatHighlightTimer = setTimeout(updateChatHighlight, CHAT_HIGHLIGHT_DELAY_MS);
}
function updateChatHighlight() {
  chatHighlight.clear();
  const query = searchQuery().toLowerCase();
  if (!query || !sessionSearch.inChats) return;
  for (const message of document.querySelectorAll("#views > .messages:not(.hidden) :is(.msg.user, .msg.agent)")) {
    const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const lower = node.data.toLowerCase();
      if (lower.length !== node.data.length) continue;
      for (let hit = lower.indexOf(query); hit >= 0; hit = lower.indexOf(query, hit + query.length)) {
        const range = new Range();
        range.setStart(node, hit); range.setEnd(node, hit + query.length);
        chatHighlight.add(range);
      }
    }
  }
}
if (chatHighlight) {
  CSS.highlights.set("chat-search", chatHighlight);
  new MutationObserver(() => { if (chatHighlight.size || (sessionSearch.inChats && searchQuery())) scheduleChatHighlight(); })
    .observe($("#views"), { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class"] });
}
const searchInput = $("#session-search"), searchInChats = $("#session-search-chats");
searchInput.addEventListener("input", () => {
  sessionSearch.query = searchInput.value;
  sessionSearch.collapsed.clear();
  scheduleChatSearch();
  scheduleChatHighlight();
  renderSessions();
});
searchInput.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !searchInput.value) return;
  event.stopPropagation();
  searchInput.value = "";
  searchInput.dispatchEvent(new Event("input"));
});
searchInChats.addEventListener("click", () => {
  sessionSearch.inChats = !sessionSearch.inChats;
  searchInChats.setAttribute("aria-pressed", String(sessionSearch.inChats));
  searchInChats.title = t(sessionSearch.inChats ? "search.inChatsOn" : "search.inChatsOff");
  scheduleChatSearch();
  scheduleChatHighlight();
  renderSessions();
});

// Sessions grouped by working folder; folders ordered by their most recent session, sessions newest first.
function sessionGroups(rows) {
  const groups = new Map();
  for (const item of rows) {
    const key = folderKey(item.cwd);
    if (!groups.has(key)) groups.set(key, { key, cwd: item.cwd, sessions: [] });
    groups.get(key).sessions.push(item);
  }
  const newest = (group) => group.sessions[0]?.updatedAt || "";
  for (const group of groups.values()) group.sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return [...groups.values()].sort((a, b) => String(newest(b)).localeCompare(String(newest(a))) || folderName(a.cwd).localeCompare(folderName(b.cwd)));
}
// Tells Persephone whether the selected session's agent is working, so the page tab animates even while this
// page is hidden (Persephone 5.0.16+, bridge 1.45; older versions have no setWorking and show nothing).
let reportedWorking = false;
function reportWorking() {
  const working = Boolean(current?.channel && current.busy);
  if (working === reportedWorking || typeof persephone.setWorking !== "function") return;
  reportedWorking = working;
  persephone.setWorking(working);
}
// The list is rebuilt on every change, which would drop keyboard focus from the clicked row; keep it on the selected
// row so the selection shows its focused look, like Persephone's file tree.
function renderSessions() {
  const list = $("#session-list");
  const hadFocus = list.contains(document.activeElement);
  renderSessionRows();
  syncWakeStatusVisibility();
  if (hadFocus && !list.contains(document.activeElement)) list.querySelector(".session-item.active")?.focus({ preventScroll: true });
}
function renderSessionRows() {
  reportWorking();
  const list = $("#session-list");
  const hiddenParticipants = participantSessionIds();
  const allRows = state.sessions.filter((item) => !hiddenParticipants.has(item.id));
  const searching = Boolean(searchQuery());
  const rows = searching ? allRows.filter(matchesSearch) : allRows;
  list.replaceChildren();
  // Until the first listing arrives (the service starts and every engine answers), show a spinner, not an empty panel.
  if (!state.sessionsLoaded) {
    const loading = element("div", "loading");
    loading.append(element("span", "spinner"), element("span", "", t("loadingSessions")));
    list.append(loading);
    return;
  }
  if (!capabilities().sessionStore) { renderAgents(); return; }
  if (!rows.length) {
    if (searching && allRows.length) { if (!sessionSearch.pending) list.append(element("div", "empty", t("search.noMatches"))); }
    else if (state.setup) list.append(element("div", "empty", t(state.setup.ready ? "noSessions" : "consentRequired")));
    appendSearchProgress(list);
    renderAgents();
    return;
  }
  const groups = sessionGroups(rows);
  if (!folderTreeSeeded && !searching) { folderTreeSeeded = true; expandedFolders.add(groups[0].key); }
  for (const group of groups) {
    const expanded = searching ? !sessionSearch.collapsed.has(group.key) : expandedFolders.has(group.key);
    const folder = element("div", `folder${expanded ? " expanded" : ""}`);
    const head = element("div", "folder-head");
    // A transcript with no messages (only metadata lines) records no working directory; its folder says so.
    head.title = group.cwd || t("noFolderHint");
    const toggle = element("button", "folder-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", String(expanded));
    // The folder holding the wake session is drawn in the accent colour, so it is easy to find.
    const wakeFolder = group.sessions.some(isWakeSession);
    toggle.append(element("span", "caret"), element("span", `folder-name${group.cwd ? "" : " no-folder"}${wakeFolder ? " wake-folder" : ""}`, group.cwd ? folderName(group.cwd) : t("noFolder")));
    // A collapsed folder still shows that one of its sessions is running.
    const running = group.sessions.map((item) => viewFor(item.id, item.provider)).filter((view) => view?.channel);
    if (running.length && !expanded) toggle.append(element("span", `session-dot live${running.some((view) => view.busy) ? " busy" : ""}`));
    toggle.addEventListener("click", () => {
      const folders = searchQuery() ? sessionSearch.collapsed : expandedFolders;
      if (folders.has(group.key)) folders.delete(group.key); else folders.add(group.key);
      renderSessions();
    });
    // The plus is drawn in CSS: a "+" glyph sits low in its line box and never centers.
    const add = element("button", "folder-new");
    add.type = "button";
    add.title = t("newSessionHere");
    add.setAttribute("aria-label", add.title);
    add.addEventListener("click", () => { showNewSession(group.cwd); prompt.focus(); });
    // The count comes last so the + button sits just before it.
    head.append(toggle, add, element("span", "count", String(group.sessions.length)));
    head.addEventListener("contextmenu", (event) => {
      if (!group.cwd && !canDeleteFolderSessions()) return;
      event.preventDefault();
      openFolderMenu(group, event.clientX, event.clientY);
    });
    folder.append(head);
    if (expanded) {
      for (const item of group.sessions) {
        const view = viewFor(item.id, item.provider);
        const button = element("button", `session-item${item.id && item.id === current?.id ? " active" : ""}${view?.unread ? " unread" : ""}`);
        button.type = "button";
        // The engine's icon, muted when not running, full color when the board runs it.
        const dotState = view?.channel ? (view.busy ? "live busy" : "live") : "";
        const providerInfo = state.descriptions.get(item.provider || "");
        const engine = providerInfo ? providerInfo.providerLabel || t(providerInfo.providerLabelKey) : "";
        button.title = [cleanSessionTitle(item.title), engine, formatWhenExact(item.updatedAt), t(view?.channel ? (view.busy ? "sessionWorking" : "sessionLive") : "sessionIdle")].filter(Boolean).join("\n");
        const group = state.groupIndex.find((entry) => entry.mainSessionId === item.id);
        const hasParticipants = Boolean(group?.participants.some((participant) => !participant.removed));
        // A connected session also gets a thin ring around the icon, with a light orbiting it while the agent works;
        // both are drawn outside the row's layout, so the row keeps its spacing.
        const marker = element("span", `session-marker ${dotState}`.trim());
        marker.append(engineIcon(providerInfo, dotState, hasParticipants));
        button.append(marker, highlightedText("title", cleanSessionTitle(item.title)));
        if (isWakeSession(item)) button.append(element("span", "wake-badge", t("wake.sessionBadge")));
        button.append(element("span", "when", formatWhen(item.updatedAt)));
        button.addEventListener("click", () => void openStoredSession(item));
        button.addEventListener("contextmenu", (event) => { event.preventDefault(); openSessionMenu(item, event.clientX, event.clientY); });
        folder.append(button);
        if (group) for (const participant of group.participants) {
          const session = state.allSessions.find((candidate) => candidate.id === participant.sessionId);
          const child = element("button", `session-item participant-item${participant.removed ? " removed" : ""}${current?.readOnlyParticipant?.sessionId === participant.sessionId ? " active" : ""}`);
          child.type = "button"; child.title = participant.removed ? t("group.participantLeft") : t("group.participantHistory", { name: participant.name, role: participant.roleTitle });
          const provider = state.descriptions.get(participant.provider || "");
          child.append(engineIcon(provider, "", false), element("span", "title", `${participant.name} · ${participant.roleTitle}${participant.removed ? ` · ${t("group.leftState")}` : ""}`), element("span", "when", formatWhen(session?.updatedAt || "")));
          child.addEventListener("click", () => void openParticipantSession(item, participant, session));
          child.addEventListener("contextmenu", (event) => {
            if (participant.removed) return;
            event.preventDefault();
            const parentView = viewFor(item.id, item.provider);
            if (!parentView?.channel) { showError(t("group.openMainToRemove")); return; }
            void removeParticipant(parentView, participant).catch((error) => showError(error.message));
          });
          folder.append(child);
        }
      }
    }
    list.append(folder);
  }
  appendSearchProgress(list);
  renderAgents();
}
// Shown below the name matches while the chat search runs; its matches are added when it answers.
function appendSearchProgress(list) {
  // A re-search after the list refreshed keeps its earlier matches and runs silently.
  if (!searchQuery() || !sessionSearch.pending || sessionSearch.matches) return;
  const loading = element("div", "loading");
  loading.append(element("span", "spinner"), element("span", "", t("search.searching")));
  list.append(loading);
}

// Inactive agents untouched for this long are not listed at all; their Agent tool-call rows still open them.
const AGENT_LIST_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// The panel starts folded; its header counts running/listed agents, so a folded panel still shows that agents work.
const agentsExpanded = () => prefs.read("agents-expanded", false) === true;
$("#agents-toggle").addEventListener("click", () => { prefs.write("agents-expanded", !agentsExpanded()); renderAgents(); });
function renderAgents() {
  const panel = $("#agents-panel"), list = $("#agents-list");
  list.replaceChildren();
  if (!capabilities(current).subagents) { panel.classList.add("hidden"); return; }
  // Running agents always show; recent inactive ones sit behind a toggle; the shown one stays until you switch away.
  const isRunning = (agent) => agent.running && !agent.finished;
  const isSelected = (agent) => agent.id === current.selectedAgentId;
  const recent = (agent) => Date.now() - (agent.mtime || 0) <= AGENT_LIST_MAX_AGE_MS;
  const agents = current?.id ? (current.agents || []).filter((agent) => isRunning(agent) || isSelected(agent) || recent(agent)) : [];
  panel.classList.toggle("hidden", !agents.length);
  if (!agents.length) return;
  const expanded = agentsExpanded();
  panel.classList.toggle("collapsed", !expanded);
  $("#agents-toggle").setAttribute("aria-expanded", String(expanded));
  $("#agents-count").textContent = `${agents.filter(isRunning).length}/${agents.length}`;
  const root = element("button", `agent-item agent-root${current.selectedAgentId ? "" : " active"}`);
  root.type = "button";
  root.append(element("span", `session-dot ${current.channel ? (current.busy ? "live busy" : "live") : ""}`.trim()), element("span", "agent-label", current.title || current.id));
  root.addEventListener("click", () => showMainTranscript(current));
  list.append(root);
  const inactive = agents.filter((agent) => !isRunning(agent) && !isSelected(agent)).length;
  for (const agent of agents) {
    const running = isRunning(agent);
    if (!running && !isSelected(agent) && !current.showInactiveAgents) continue;
    const row = element("button", `agent-item agent-child${isSelected(agent) ? " active" : ""}`);
    row.type = "button";
    row.title = `${agent.description} · ${agent.agentType}`;
    row.append(element("span", `session-dot ${running ? "live busy" : ""}`.trim()), element("span", "agent-label", agent.description), element("span", "agent-type", agent.agentType));
    row.addEventListener("click", () => void showAgentTranscript(current, agent.id));
    list.append(row);
  }
  if (inactive) {
    const toggle = element("button", "agent-toggle", t(current.showInactiveAgents ? "agents.hideInactive" : "agents.showInactive", { count: inactive }));
    toggle.type = "button";
    toggle.addEventListener("click", () => { current.showInactiveAgents = !current.showInactiveAgents; renderAgents(); });
    list.append(toggle);
  }
}

// ── Session context menu: Rename / Delete ──────────────────────────────────
const sessionMenu = $("#session-menu");
const folderMenu = $("#folder-menu");
let menuItem = null;
let menuFolder = null;
const bulkDeleteFolders = new Set();
function openSessionMenu(item, x, y) {
  closeFolderMenu();
  menuItem = item;
  const view = viewFor(item.id, item.provider);
  const live = Boolean(view?.channel);
  sessionMenu.querySelector("[data-action=disconnect]").classList.toggle("hidden", !live);
  sessionMenu.querySelector("[data-action=connect]").classList.toggle("hidden", live || Boolean(item.participant) || !capabilities(view).sessionStore);
  sessionMenu.querySelectorAll("[data-action=rename], [data-action=delete]").forEach((button) => button.classList.toggle("hidden", !capabilities(view).sessionStore));
  const terminalButton = sessionMenu.querySelector("[data-action=open-terminal]");
  const providerDescription = state.descriptions.get(item.provider || "");
  const canOpenTerminal = typeof persephone.openTerminal === "function" && providerDescription?.capabilities?.resumeInTerminal === true && Boolean(item.id && item.cwd) && !item.participant && !participantSessionIds().has(item.id);
  terminalButton.classList.toggle("hidden", !canOpenTerminal);
  terminalButton.disabled = Boolean(view?.terminalPreparing || item.terminalPreparing);
  const wakeButton = sessionMenu.querySelector("[data-action=wake]");
  wakeButton.classList.toggle("hidden", !item.id || Boolean(item.participant));
  wakeButton.textContent = t(isWakeSession(item) ? "wake.unmark" : "wake.mark");
  sessionMenu.classList.remove("hidden");
  const { width, height } = sessionMenu.getBoundingClientRect();
  sessionMenu.style.left = `${Math.min(x, window.innerWidth - width - 4)}px`;
  sessionMenu.style.top = `${Math.min(y, window.innerHeight - height - 4)}px`;
  sessionMenu.querySelector("button").focus();
}
const closeSessionMenu = () => { sessionMenu.classList.add("hidden"); menuItem = null; };
const closeFolderMenu = () => { folderMenu.classList.add("hidden"); menuFolder = null; };
const closeContextMenus = () => { closeSessionMenu(); closeFolderMenu(); };
window.addEventListener("pointerdown", (event) => {
  if (!sessionMenu.contains(event.target)) closeSessionMenu();
  if (!folderMenu.contains(event.target)) closeFolderMenu();
});
window.addEventListener("keydown", (event) => { if (event.key === "Escape") closeContextMenus(); });
window.addEventListener("blur", closeContextMenus);
$("#session-list").addEventListener("scroll", closeContextMenus);
sessionMenu.addEventListener("click", (event) => {
  const action = event.target.closest("button")?.dataset.action;
  const item = menuItem;
  closeSessionMenu();
  if (item && action === "rename") void renameSession(item);
  if (item && action === "delete") void deleteSession(item);
  if (item && action === "wake") { prefs.write("wake-session", isWakeSession(item) ? null : { provider: item.provider, id: item.id }); wakeAssistant.cancelListeningRequest(); renderSessions(); wakeAssistant.refresh(); }
  if (item && action === "disconnect") { const view = viewFor(item.id, item.provider); if (view) disconnect(view); }
  if (item && action === "connect") void connectStoredSession(item);
  if (item && action === "open-terminal") void openSessionInTerminal(item);
});

function folderDeleteTargets(group, action) {
  const candidates = action === "delete-older" ? group.sessions.slice(1) : group.sessions;
  const targets = candidates.filter((item) => !isWakeSession(item));
  return { targets, wakeKept: targets.length !== candidates.length };
}
// Bulk delete works on the full folder list, so it is offered only when no search filters it.
const canDeleteFolderSessions = () => !searchQuery() && Boolean(capabilities().sessionStore);
function openFolderMenu(group, x, y) {
  closeSessionMenu();
  menuFolder = group;
  // "No folder" groups sessions without a working directory, so there is nothing to open.
  const canOpen = Boolean(group.cwd);
  const canDelete = canDeleteFolderSessions();
  folderMenu.querySelector("[data-action=open-folder]").classList.toggle("hidden", !canOpen);
  folderMenu.querySelector(".menu-separator").classList.toggle("hidden", !canOpen || !canDelete);
  for (const action of ["delete-all", "delete-older"]) {
    const button = folderMenu.querySelector(`[data-action="${action}"]`);
    const { targets } = folderDeleteTargets(group, action);
    button.classList.toggle("hidden", !canDelete);
    button.disabled = !targets.length || bulkDeleteFolders.has(group.key);
  }
  folderMenu.classList.remove("hidden");
  const { width, height } = folderMenu.getBoundingClientRect();
  folderMenu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - width - 4))}px`;
  folderMenu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - height - 4))}px`;
  folderMenu.querySelector("button:not(.hidden):not(:disabled)")?.focus();
}
folderMenu.addEventListener("click", (event) => {
  const action = event.target.closest("button")?.dataset.action;
  const group = menuFolder;
  closeFolderMenu();
  // A folder path opens as a new Persephone page with the File Explorer rooted at that folder.
  if (group?.cwd && action === "open-folder") void Promise.resolve(persephone.openRawLink(group.cwd)).catch((error) => showError(error.message));
  if (group && (action === "delete-all" || action === "delete-older")) void deleteFolderSessions(group, action);
});
async function deleteFolderSessions(group, action) {
  if (bulkDeleteFolders.has(group.key) || searchQuery() || !capabilities().sessionStore) return;
  const { targets, wakeKept } = folderDeleteTargets(group, action);
  if (!targets.length) return;
  bulkDeleteFolders.add(group.key);
  folderMenu.querySelectorAll("button.danger").forEach((button) => { button.disabled = true; });
  try {
    const folder = group.cwd ? folderName(group.cwd) : t("noFolder");
    const message = t(targets.length === 1 ? "folder.deleteConfirmOne" : "folder.deleteConfirm", { count: targets.length, folder })
      + (wakeKept ? ` ${t("folder.wakeKept")}` : "");
    if (await askDialog({ title: t("folder.deleteTitle"), message, confirmLabel: t("delete"), danger: true }) === null) return;
    let deleted = 0;
    let firstError = "";
    for (const item of targets) {
      const error = await removeSession(item, { quiet: true });
      if (error === true) deleted++;
      else if (!firstError) firstError = typeof error === "string" ? error : t("error");
    }
    if (deleted !== targets.length) showError(t("folder.deletePartial", { deleted, total: targets.length, reason: firstError }));
  } finally {
    bulkDeleteFolders.delete(group.key);
  }
}

async function openSessionInTerminal(item) {
  const view = viewFor(item.id, item.provider);
  if (view?.terminalPreparing || item.terminalPreparing) return;
  if (view) view.terminalPreparing = true;
  item.terminalPreparing = true;
  try {
    if (typeof persephone.openTerminal !== "function") throw new Error(t("openTerminalUnavailable"));
    const { message } = await discovery({ type: "prepare-terminal", provider: item.provider, sessionId: item.id, cwd: item.cwd });
    if (message?.type !== "terminal-prepared") throw new Error(message?.message || t("error"));
    // The service has acknowledged that its process (and any group participants) have exited.
    // Keep the selected transcript on its normal follow path before handing the session to Claude Code.
    if (view?.channel) disconnect(view);
    await persephone.openTerminal({ cwd: message.cwd, argv: message.argv });
  } catch (error) {
    showError(t("openTerminalError", { message: error?.message || t("error") }));
  } finally {
    if (view) view.terminalPreparing = false;
    item.terminalPreparing = false;
  }
}

// Modal dialog; resolves with the input text (or "" without one) on confirm, null on cancel.
function askDialog({ title, message = "", value = null, confirmLabel, danger = false }) {
  const dialog = $("#dialog"), input = $("#dialog-input"), confirm = $("#dialog-confirm");
  $("#dialog-title").textContent = title;
  $("#dialog-message").textContent = message;
  $("#dialog-message").classList.toggle("hidden", !message);
  input.classList.toggle("hidden", value === null);
  input.value = value ?? "";
  confirm.textContent = confirmLabel;
  confirm.classList.toggle("danger", danger);
  confirm.classList.toggle("primary", !danger);
  dialog.returnValue = "";
  dialog.showModal();
  if (value !== null) input.select(); else confirm.focus();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm" ? input.value.trim() : null), { once: true });
  });
}
let profileEditor = { records: [], expanded: new Set() };
async function profileRequest(action, fields = {}) {
  const channel = await persephone.service.openChannel({ type: "manage-profiles", action, ...fields });
  return new Promise((resolve, reject) => {
    let settled = false;
    channel.onMessage((message) => {
      if (settled) return;
      if (message.type === "profile-data") { settled = true; resolve(message); }
      else if (message.type === "profile-error" || message.type === "error") { settled = true; const error = new Error(t("profiles.error")); error.detail = message.message || error.message; reject(error); }
    });
    channel.onClose(() => { if (!settled) { settled = true; const error = new Error(t("profiles.error")); error.detail = "The profile service closed before replying."; reject(error); } });
  });
}
async function profileAgentRequest(action, fields = {}) {
  try { return await profileRequest(action, fields); }
  catch (error) { const detail = new Error(error.detail || error.message); detail.cause = error; throw detail; }
}
function applyProfileResponse(response, { render = false } = {}) {
  state.profiles = response.profiles || [];
  for (const description of response.descriptions || []) {
    state.descriptions.set(description.provider, description);
    const index = state.catalog.findIndex((item) => item.provider === description.provider);
    if (index < 0) state.catalog.push(description); else state.catalog[index] = description;
  }
  if (current) current.groupProfiles = state.profiles;
  for (const view of views) for (const node of view.messages.querySelectorAll(".msg[data-agent-profile]")) {
    node.dataset.agentColor = state.profiles.find((profile) => profile.id === node.dataset.agentProfile)?.color || "none";
  }
  if ($("#config-dialog").open || profileEditor.records.length) {
    // Rendered cards hold their record objects, so an unchanged profile keeps its record: replacing it behind an
    // open card made that card's edits mark a detached record dirty while Save stayed disabled.
    const existing = new Map(profileEditor.records.map((record) => [record.draft.id, record]));
    let replaced = false;
    const next = state.profiles.map((profile) => {
      const record = existing.get(profile.id);
      if (record?.dirty) return record;
      if (record && JSON.stringify(record.base) === JSON.stringify(profile)) return record;
      replaced = true;
      return makeProfileRecord(profile);
    });
    for (const record of profileEditor.records) {
      if (record.dirty && !state.profiles.some((profile) => profile.id === record.draft.id)) next.push(record);
    }
    if (next.length !== profileEditor.records.length) replaced = true;
    profileEditor.records = next;
    if ((render || replaced) && $("#config-dialog").open) renderProfileEditor();
  }
  refreshProfileShape();
  return state.profiles;
}
async function refreshProfileCatalog() {
  const response = await profileRequest("get");
  applyProfileResponse(response);
}
const PROFILE_KEYS = ["name", "roleTitle", "instructions", "summary", "provider", "model", "effort", "permissionMode", "color", "cwd"];
const PROFILE_COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"];
const PROFILE_MODES = [
  { id: "read-only", summary: "Permits read-classified tools and denies other actions." },
  { id: "ask", summary: "Requests approval for non-read actions." },
  { id: "auto-edit", summary: "Allows file writes inside the working directory and requests approval for other non-read actions." },
  { id: "full-auto", summary: "Allows all classified actions." },
];
const profileItem = (profile) => profile && Object.fromEntries(["id", ...PROFILE_KEYS].map((key) => [key, profile[key]]));
const profileItemDescriptor = {
  kind: "AgentProfile",
  summary: "A saved Agent Chat profile. id is its stable service key; permissionMode controls the invited agent's classified actions.",
  members: [
    ...["id", ...PROFILE_KEYS].map((name) => ({ name, kind: "property", summary: name === "permissionMode" ? "Permission preset: read-only permits read-classified tools; ask requests approval for non-read actions; auto-edit allows working-directory file writes and requests approval for other non-read actions; full-auto allows all classified actions." : name === "color" ? "Joined-agent main-chat message background color: red, orange, yellow, green, teal, blue, purple, pink, or empty for none." : name === "cwd" ? "Working folder for the invited agent: an absolute existing folder, or empty to share the chat's folder. A folder lets a chat in one project invite an agent that works in another project, with that project's CLAUDE.md / AGENTS.md." : `Saved profile ${name}.` })),
  ],
  summarize: () => ({}),
};
const profileNode = (profile) => {
  const get = () => state.profiles.find((item) => item.id === profile.id);
  const node = { aiVision: { ...profileItemDescriptor, summarize: () => profileItem(get()) } };
  for (const key of ["id", ...PROFILE_KEYS]) Object.defineProperty(node, key, { enumerable: true, get: () => get()?.[key] });
  return node;
};
const profilesNode = {
  aiVision: {
    kind: "AgentProfiles",
    summary: "Saved Agent Chat profiles, indexed by zero-based position or stable profile id.",
    members: [{ name: "count", kind: "property", summary: "Number of saved profiles." }],
    index: (key) => {
      const profile = typeof key === "number" ? state.profiles[key] : state.profiles.find((item) => item.id === String(key));
      return profile ? profileNode(profile) : undefined;
    },
    summarize: () => ({ count: state.profiles.length, profiles: state.profiles.map(({ id, name, roleTitle }) => ({ id, name, roleTitle })) }),
  },
  get count() { return state.profiles.length; },
};
let profileModelRemote = null, profileModelShape = null;
function refreshProfileShape() {
  const next = String(state.profiles.length > 0);
  if (profileModelShape === null) { profileModelShape = next; return; }
  if (next !== profileModelShape) { profileModelShape = next; profileModelRemote?.refresh(); }
}
async function currentProfileData() {
  const response = await profileAgentRequest("get");
  applyProfileResponse(response, { render: true });
  return response;
}
function requireProfileFields(value, label, allowId = false) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  const unknown = Object.keys(value).filter((key) => !PROFILE_KEYS.includes(key) && !(allowId && key === "id"));
  if (unknown.length) throw new Error(`Unknown profile field${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}.`);
}
function savedProfile(response, id) {
  const profile = response.profiles?.find((item) => item.id === (response.selectedId || id));
  if (!profile) throw new Error("The profile service did not return the saved profile.");
  return profileItem(profile);
}
async function createProfile(fields) {
  requireProfileFields(fields, "fields");
  const profile = { id: crypto.randomUUID(), name: "", roleTitle: "", instructions: "", summary: "", provider: "claude", model: "opus", effort: "medium", permissionMode: "read-only", color: "", cwd: "", ...fields };
  if (![profile.name, profile.roleTitle, profile.instructions, profile.summary].every((value) => typeof value === "string" && value.trim())) throw new Error("name, roleTitle, instructions, and summary are required.");
  const response = await profileAgentRequest("save", { profile });
  applyProfileResponse(response, { selectedId: response.selectedId, render: true });
  return savedProfile(response, profile.id);
}
async function updateProfile(id, patch) {
  if (typeof id !== "string" || !id) throw new Error("id must be a non-empty profile id.");
  requireProfileFields(patch, "patch", true);
  if (Object.hasOwn(patch, "id")) throw new Error("Profile id cannot be changed.");
  const latest = await currentProfileData(), original = latest.profiles?.find((profile) => profile.id === id);
  if (!original) throw new Error(`Profile '${id}' is unavailable.`);
  const response = await profileAgentRequest("save", { profile: { ...original, ...patch, id } });
  applyProfileResponse(response, { selectedId: id, render: true });
  return savedProfile(response, id);
}
async function duplicateProfile(id) {
  if (typeof id !== "string" || !id) throw new Error("id must be a non-empty profile id.");
  const response = await profileAgentRequest("duplicate", { profileId: id });
  applyProfileResponse(response, { selectedId: response.selectedId, render: true });
  return savedProfile(response, response.selectedId);
}
async function deleteProfile(id) {
  if (typeof id !== "string" || !id) throw new Error("id must be a non-empty profile id.");
  const latest = await currentProfileData();
  if (!latest.profiles?.some((profile) => profile.id === id)) throw new Error(`Profile '${id}' is unavailable.`);
  const response = await profileAgentRequest("delete", { profileId: id });
  applyProfileResponse(response, { selectedId: profileEditor.selectedId, render: true });
  return id;
}
const sessionSends = new Set();
function knownSession(id, provider) {
  if (typeof id !== "string" || !id) throw new Error("sessionId must be a non-empty string.");
  const matches = [...state.allSessions, ...views].filter((item) => item.id === id && (!provider || item.provider === provider));
  const providers = new Set(matches.map((item) => item.provider));
  if (!matches.length) throw new Error(`Session '${id}' is unavailable.`);
  if (providers.size > 1) throw new Error(`Session '${id}' is ambiguous; specify options.provider.`);
  return matches[0];
}
function sessionTimeout(value) {
  if (value === undefined) return 300000;
  if (!Number.isFinite(value) || value < 0) throw new Error("timeoutMs must be a non-negative number.");
  return value;
}
async function waitSession(view, timeout) {
  const deadline = Date.now() + sessionTimeout(timeout);
  while (view?.channel && (view.busy || view.wakePending) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  if (view && (view.busy || view.wakePending)) return { status: "timeout", reply: view.turnReply || "" };
  if (view?.turnError) return { status: "error", reply: view.turnReply || "", error: view.turnError };
  return { status: "idle", reply: view?.turnReply || "" };
}
async function waitTurn(outcome, timeout) {
  const deadline = Date.now() + timeout;
  while (!outcome.done && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  if (!outcome.done) return { status: "timeout", reply: outcome.reply || "" };
  return outcome.error ? { status: "error", reply: outcome.reply || "", error: outcome.error } : { status: "idle", reply: outcome.reply || "" };
}
async function sendSession(id, text, options = {}) {
  await prefsRestored;
  if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("options must be an object.");
  if (typeof text !== "string" || !text.trim()) throw new Error("text must be a non-empty string.");
  if (options.speaker !== undefined && typeof options.speaker !== "string") throw new Error("speaker must be a string.");
  if (options.wait !== undefined && typeof options.wait !== "boolean") throw new Error("wait must be a boolean.");
  const timeout = sessionTimeout(options.timeoutMs), item = knownSession(id, options.provider), key = viewKey(id, item.provider);
  if (sessionSends.has(key)) throw new Error("Another send is already preparing this session.");
  sessionSends.add(key);
  let view, outcome;
  try {
    view = await resolveWakeSession(item);
    if (!view) throw new Error(`Could not connect session '${id}'. ${viewFor(id, item.provider)?.error || ""}`);
    const idle = await waitSession(view, timeout);
    if (idle.status === "timeout") throw new Error(`Session '${id}' is still busy after ${timeout} ms.`);
    if (!view.channel) throw new Error(`Session '${id}' is disconnected.`);
      setViewError(view, ""); view.turnError = ""; view.turnReply = ""; view.wakePending = true;
    outcome = view.turnOutcome = { done: false, reply: "", error: "" };
    const speaker = options.speaker?.replace(/[\r\n]+/g, " ").trim();
    await sendPrompt(view, options.speaker !== undefined ? `[Speaker: ${speaker}]\n${text}` : text);
    if (view.error) { view.wakePending = false; throw new Error(view.error); }
    if (view.wakePending) view.busy = true;
    if (view !== current) { view.unread = true; renderSessions(); }
  } finally { sessionSends.delete(key); }
  return options.wait === false ? { status: "sent", reply: "" } : waitTurn(outcome, timeout);
}
async function readSessionMessages(id, options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("options must be an object.");
  const limit = options.limit === undefined ? 20 : options.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("limit must be an integer from 1 to 200.");
  const item = knownSession(id, options.provider);
  const view = await resolveWakeSession(item, false);
  if (!view) throw new Error(`Could not read session '${id}'.`);
  const entries = view.transcriptEntries.slice(-limit).map((entry) => {
    const short = (value, max) => String(value ?? "").slice(0, max);
    const displayText = entry.role === "user" ? stripAgentChatInstructions(entry.text) : entry.text;
    const imageText = entry.attachments?.length ? t(entry.attachments.length === 1 ? "images.placeholder" : "images.placeholders", { count: entry.attachments.length }) : "";
    const text = imageText ? displayText ? `${displayText}\n${imageText}` : imageText : displayText;
    const result = { role: entry.role, text: short(text, 4000) };
    if (entry.role === "user") { const { instructions } = splitAgentChatInstructions(entry.text); if (instructions) result.instructions = instructions; }
    if (entry.role === "tool") { result.name = short(entry.name, 120); result.args = short(typeof entry.input === "string" ? entry.input : JSON.stringify(entry.input ?? {}), 500); }
    for (const key of ["timestamp", "startedAt", "endedAt"]) if (entry[key]) result[key] = entry[key];
    return result;
  });
  return entries;
}
async function waitSessionIdle(id, timeoutMs) {
  const item = knownSession(id);
  return waitSession(viewFor(id, item.provider), timeoutMs);
}
function listModelSessions() {
  const items = new Map();
  for (const item of [...state.allSessions, ...views]) if (item.id) {
    const key = viewKey(item.id, item.provider), previous = items.get(key) || {};
    const view = viewFor(item.id, item.provider);
    items.set(key, { id: item.id, provider: item.provider, title: cleanSessionTitle(item.title || previous.title || ""), cwd: item.cwd || previous.cwd || "", live: Boolean(view?.channel), busy: Boolean(view?.busy || view?.wakePending), wake: isWakeSession(item) });
  }
  return [...items.values()];
}
const permissionModes = PROFILE_MODES.map((mode) => ({ ...mode }));
const profileApp = {
  aiVision: {
    kind: "AgentChat",
    summary: "Inspect Agent Chat sessions and transcripts, send messages, and manage agent profiles.",
    overview: "List sessions, read messages, wait for idle, or send a message to a session. Also manage saved profiles and inspect provider choices.",
    help: "sessions lists known sessions. messages(sessionId, {provider, limit}) reads transcript entries; waitIdle(sessionId, timeoutMs) waits without connecting. send(sessionId, text, {provider, speaker, wait, timeoutMs}) resumes a session without selecting it, waits for idle, and sends. wait defaults true and timeoutMs defaults 300000. A speaker prefixes [Speaker: name] and a newline. Increase the MCP call timeout for long turns. Profile writes use Agent Chat's existing local manage-profiles service and its profiles.json store. create requires name, roleTitle, instructions, and summary; provider, model, effort, permissionMode, and color default to claude, opus, medium, read-only, and no color. color accepts red, orange, yellow, green, teal, blue, purple, pink, or an empty string for none. cwd is the invited agent's working folder: an absolute existing folder, or an empty string to share the chat's folder; it lets a chat in one project invite an agent that works in another project. Joined agents' main-chat messages and join/leave notices use the current profile color, including history. update merges a partial patch into the latest saved profile. Permission presets: read-only permits read-classified tools and denies other actions; ask requests approval for non-read actions; auto-edit allows file writes inside the working directory and requests approval for other non-read actions; full-auto allows all classified actions. Existing participants keep their invite-time profile snapshot.",
    members: [
      { name: "sessions", kind: "property", summary: "Known sessions: id, provider, title, cwd, live, busy, wake. Use the id with send, messages, or waitIdle." },
      { name: "send", kind: "method", signature: "send(sessionId: string, text: string, options?: { provider?: string, speaker?: string, wait?: boolean, timeoutMs?: number })", summary: "Resume without selecting, wait for idle, send, and by default wait for the turn. Returns { status, reply, error? }; wait:false returns { status: sent, reply: empty string } immediately.; default timeout 300000 ms. Speaker adds [Speaker: name] followed by a newline." },
      { name: "messages", kind: "method", signature: "messages(sessionId: string, options?: { provider?: string, limit?: number })", summary: "Read last transcript entries (default 20, maximum 200), including compact tool calls and available timestamps." },
      { name: "waitIdle", kind: "method", signature: "waitIdle(sessionId: string, timeoutMs?: number)", summary: "Wait for a known session to become idle without connecting it. Returns { status: idle|timeout|error, reply, error? }; default timeout 300000 ms." },
      { name: "profiles", kind: "property", node: true, indexable: true, summary: "Read-only saved profiles, indexed by zero-based position or stable id." },
      { name: "providers", kind: "property", summary: "Current provider ids, availability, model ids, and each model's supported effort choices." },
      { name: "colors", kind: "property", summary: "Valid color ids: red, orange, yellow, green, teal, blue, purple, pink. The empty string means no color." },
      { name: "permissionModes", kind: "property", summary: "Valid permission presets: read-only permits read-classified tools and denies other actions; ask requests approval for non-read actions; auto-edit allows working-directory file writes and requests approval for other non-read actions; full-auto allows all classified actions." },
      { name: "create", kind: "method", signature: "create(fields: object)", summary: "Create a profile. Requires name, roleTitle, instructions, and summary; defaults provider/model/effort/permissionMode/color to claude/opus/medium/read-only/empty." },
      { name: "update", kind: "method", signature: "update(id: string, patch: object)", summary: "Merge a partial patch into the latest saved profile. id is stable and cannot be changed." },
      { name: "duplicate", kind: "method", signature: "duplicate(id: string)", summary: "Duplicate a saved profile with the service-generated unique name and id." },
      { name: "delete", kind: "method", signature: "delete(id: string)", summary: "Delete a saved profile and return its id.", caution: "Deletes immediately without a confirmation dialog or undo." },
      { name: "wakeLog", kind: "property", summary: "Debug: the last 300 Wake mode events, oldest first (detections, request start/end with reason, transcription drafts/segments as lengths, level stats every 500 ms, cancels, failures). In memory only." },
    ],
    summarize: () => ({ sessions: listModelSessions().length, profiles: state.profiles.length, providers: state.catalog.length }),
  },
  get sessions() { return listModelSessions(); },
  send: sendSession,
  messages: readSessionMessages,
  waitIdle: waitSessionIdle,
  get profiles() { return profilesNode; },
  get providers() { return state.catalog.map((provider) => ({ id: provider.provider, available: provider.available !== false, models: (provider.models || []).filter((model) => model.id).map((model) => ({ id: model.id, efforts: [...(model.efforts || [])] })) })); },
  get colors() { return [...PROFILE_COLORS]; },
  get permissionModes() { return permissionModes.map((mode) => ({ ...mode })); },
  get wakeLog() { return wakeAssistant.log(); },
  create: createProfile,
  update: updateProfile,
  duplicate: duplicateProfile,
  delete: deleteProfile,
};
const pageAiVision = window.persephone?.aiVision;
if (pageAiVision) profileModelRemote = pageAiVision.expose(profileApp);
profileModelShape = String(state.profiles.length > 0);
function makeProfileRecord(profile, isNew = false) { return { base: isNew ? null : structuredClone(profile), draft: structuredClone(profile), dirty: isNew, isNew, error: "" }; }
function profileRecord(id) { return profileEditor.records.find((record) => record.draft.id === id); }
function setProfileDirty(record) { record.dirty = record.isNew || JSON.stringify(record.draft) !== JSON.stringify(record.base); record.error = ""; updateProfileHeader(record); updateConfigSave(); }
function updateProfileHeader(record) {
  const card = $(`[data-profile-id="${CSS.escape(record.draft.id)}"]`); if (!card) return;
  const p = record.draft;
  card.querySelector(".profile-color-dot").dataset.agentColor = p.color || "none";
  card.querySelector(".profile-header").dataset.agentColor = p.color || "none";
  card.querySelector(".profile-header-name").textContent = p.name || t("profiles.unnamed");
  card.querySelector(".profile-role").textContent = p.roleTitle || "—";
  card.querySelector(".profile-model-label").textContent = p.model || "—";
  card.querySelector(".profile-effort-label").textContent = p.effort || "—";
  card.querySelector(".profile-permission-label").textContent = t(`profiles.permission.${({ "read-only":"readOnly", ask:"ask", "auto-edit":"autoEdit", "full-auto":"fullAuto" })[p.permissionMode] || "readOnly"}`);
  card.querySelector(".profile-unsaved").textContent = record.dirty ? t("profiles.unsavedMarker") : "";
  card.querySelector(".profile-unsaved").classList.toggle("hidden", !record.dirty);
}
function profileLabel(field, key, control, wide = false, hintKey = "") {
  const label = element("label", wide ? "profile-wide" : ""); label.dataset.field = field;
  const title = element("span", "", t(key));
  if (!hintKey) { label.append(title, control); return label; }
  const row = element("span", "profile-label-row"); row.append(title, element("span", "profile-label-hint", t(hintKey)));
  label.append(row, control); return label;
}
function profileSelect(field, choices, selected) {
  const select = element("select"); select.dataset.field = field;
  select.replaceChildren(...choices.map(([value, label]) => { const option = element("option", "", label); option.value = value; return option; })); select.value = selected; return select;
}
function profileProviderChoices() { return state.catalog.map((description) => [description.provider, description.providerLabel || t(description.providerLabelKey)]); }
function profileModelChoices(provider) {
  // The provider's own list, aliases included (Claude Code reports opus, fable, sonnet and haiku itself).
  return (state.descriptions.get(provider)?.models || []).filter((model) => model.id);
}
function profileEffortChoices(provider, model) {
  return state.descriptions.get(provider)?.models?.find((item) => item.id === model)?.efforts || [];
}
// The shared-folder warning sits in each panel whose preset can change files, not above the whole list.
function updateProfileWarning() {
  for (const { draft } of profileEditor.records) {
    const card = $(`[data-profile-id="${CSS.escape(draft.id)}"]`); if (!card) continue;
    const warning = card.querySelector(".profile-warning"), cwd = (draft.cwd || "").trim();
    warning.textContent = cwd ? t("profiles.ownFolderWarning", { folder: cwd }) : t("profiles.sharedFolderWarning");
    warning.classList.toggle("hidden", draft.permissionMode === "read-only");
    const folder = card.querySelector(".profile-header-folder");
    folder.textContent = cwd ? folderName(cwd) : ""; folder.title = cwd; folder.classList.toggle("hidden", !cwd);
  }
}
function renderProfileCard(record) {
  const p = record.draft, card = element("article", "profile-card"); card.dataset.profileId = p.id;
  const header = element("button", "profile-header"); header.type = "button"; header.setAttribute("aria-expanded", String(profileEditor.expanded.has(p.id))); header.setAttribute("aria-controls", `profile-panel-${p.id}`); header.dataset.agentColor = p.color || "none";
  const name = element("span", "profile-header-name", p.name || t("profiles.unnamed"));
  const dot = element("span", "profile-color-dot"); dot.dataset.agentColor = p.color || "none"; dot.setAttribute("aria-hidden", "true");
  const role = element("span", "profile-header-meta profile-role", p.roleTitle || "—");
  const model = element("span", "profile-header-meta profile-model-label", p.model || "—");
  const effort = element("span", "profile-header-meta profile-effort-label", p.effort || "—");
  const permission = element("span", "profile-header-meta profile-permission-label", t(`profiles.permission.${({ "read-only":"readOnly", ask:"ask", "auto-edit":"autoEdit", "full-auto":"fullAuto" })[p.permissionMode] || "readOnly"}`));
  const unsaved = element("span", "profile-unsaved", record.dirty ? t("profiles.unsavedMarker") : ""); unsaved.classList.toggle("hidden", !record.dirty);
  const folder = element("span", "profile-header-folder", p.cwd ? folderName(p.cwd) : ""); folder.title = p.cwd || ""; folder.classList.toggle("hidden", !p.cwd);
  const title = element("span", "profile-header-title"); title.append(dot, name, folder, unsaved);
  const caret = element("span", "caret profile-caret"); caret.setAttribute("aria-hidden", "true");
  header.append(title, role, model, effort, permission, caret); header.addEventListener("click", () => {
    const open = !profileEditor.expanded.has(p.id); if (open) profileEditor.expanded.add(p.id); else profileEditor.expanded.delete(p.id);
    const panel = card.querySelector(".profile-fields"); panel.hidden = !open; header.setAttribute("aria-expanded", String(open));
  });
  const panel = element("section", "profile-fields"); panel.id = `profile-panel-${p.id}`; panel.hidden = !profileEditor.expanded.has(p.id);
  const warning = element("p", "profile-warning profile-wide"); panel.append(warning);
  const nameInput = element("input"); nameInput.maxLength = 60; nameInput.value = p.name; nameInput.dataset.field = "name";
  const roleInput = element("input"); roleInput.maxLength = 60; roleInput.value = p.roleTitle; roleInput.dataset.field = "roleTitle";
  const provider = profileSelect("provider", profileProviderChoices(), p.provider);
  const models = profileModelChoices(p.provider); const modelSelect = profileSelect("model", models.map((item) => [item.id, item.label || item.id]), p.model);
  const efforts = profileEffortChoices(p.provider, p.model); const effortSelect = profileSelect("effort", efforts.map((item) => [item, item]), p.effort);
  const colorControl = element("div", "profile-color-options"); colorControl.dataset.field = "color"; colorControl.setAttribute("role", "radiogroup"); colorControl.setAttribute("aria-label", t("profiles.color"));
  for (const color of ["", ...PROFILE_COLORS]) {
    const id = color || "none", button = element("button", "profile-color-swatch"); button.type = "button"; button.dataset.color = id; button.dataset.agentColor = id;
    button.title = t(`color.${id}`); button.setAttribute("role", "radio"); button.setAttribute("aria-label", button.title); button.setAttribute("aria-checked", String((p.color || "") === color)); button.tabIndex = (p.color || "") === color ? 0 : -1;
    button.addEventListener("click", () => {
      colorControl.querySelectorAll("[role=radio]").forEach((item) => { const selected = item === button; item.setAttribute("aria-checked", String(selected)); item.tabIndex = selected ? 0 : -1; });
      updateProfileField(record, { dataset: { field: "color" }, value: color });
    });
    button.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault(); const items = [...colorControl.querySelectorAll("[role=radio]")], index = items.indexOf(button);
      const next = items[(index + (event.key === "ArrowLeft" || event.key === "ArrowUp" ? items.length - 1 : 1)) % items.length]; next.focus(); next.click();
    });
    colorControl.append(button);
  }
  const permissionSelect = profileSelect("permissionMode", [["read-only",t("profiles.permission.readOnly")],["ask",t("profiles.permission.ask")],["auto-edit",t("profiles.permission.autoEdit")],["full-auto",t("profiles.permission.fullAuto")]], p.permissionMode);
  const instructions = element("textarea"); instructions.maxLength = 16384; instructions.value = p.instructions; instructions.dataset.field = "instructions";
  const summary = element("textarea"); summary.maxLength = 2048; summary.value = p.summary; summary.dataset.field = "summary";
  const cwdBox = element("span", "cwd-box");
  const cwdInput = element("input"); cwdInput.type = "text"; cwdInput.value = p.cwd || ""; cwdInput.dataset.field = "cwd"; cwdInput.placeholder = t("profiles.cwdPlaceholder"); cwdInput.autocomplete = "off"; cwdInput.spellcheck = false;
  const cwdBrowse = element("button", "cwd-browse"); cwdBrowse.type = "button"; cwdBrowse.title = t("browseFolder"); cwdBrowse.innerHTML = FOLDER_ICON;
  cwdBrowse.addEventListener("click", async (event) => {
    event.preventDefault();
    try {
      const folders = await persephone.call("fs.showFolderDialog", { args: [{ title: t("profiles.cwd"), ...(cwdInput.value.trim() ? { defaultPath: cwdInput.value.trim() } : {}) }], timeoutMs: 3_600_000 });
      if (!folders?.length) return;
      cwdInput.value = folders[0]; updateProfileField(record, cwdInput);
    } catch (error) { showError(error.message); }
  });
  cwdBox.append(cwdInput, cwdBrowse);
  panel.append(profileLabel("name", "profiles.name", nameInput), profileLabel("roleTitle", "profiles.roleTitle", roleInput), profileLabel("provider", "profiles.provider", provider), profileLabel("permissionMode", "profiles.permission", permissionSelect), profileLabel("model", "profiles.model", modelSelect), profileLabel("effort", "profiles.effort", effortSelect), profileLabel("color", "profiles.color", colorControl), profileLabel("instructions", "profiles.instructions", instructions, true, "profiles.instructionsHint"), profileLabel("summary", "profiles.summary", summary, true, "profiles.summaryHint"), profileLabel("cwd", "profiles.cwd", cwdBox, true, "profiles.cwdHint"));
  if (record.error) panel.append(element("div", "profile-panel-error", record.error));
  const actions = element("div", "profile-actions");
  const duplicate = element("button", "", t("profiles.duplicate")); duplicate.type = "button"; duplicate.dataset.action = "duplicate";
  const del = element("button", "danger", t("profiles.delete")); del.type = "button"; del.dataset.action = "delete"; actions.append(duplicate, del); panel.append(actions);
  panel.addEventListener("input", (event) => updateProfileField(record, event.target));
  panel.addEventListener("change", (event) => updateProfileField(record, event.target));
  actions.addEventListener("click", (event) => { const action = event.target.closest("[data-action]")?.dataset.action; if (action) void profilePanelAction(p.id, action); });
  card.append(header, panel); return card;
}
function updateProfileField(record, control) {
  let field = control.dataset.field; if (!field) return;
  record.draft[field] = control.value;
  if (field === "provider") {
    const models = profileModelChoices(control.value); const model = control.closest(".profile-fields").querySelector('select[data-field="model"]');
    model.replaceChildren(...models.map((item) => { const option = element("option", "", item.label || item.id); option.value = item.id; return option; }));
    record.draft.model = models.some((item) => item.id === record.draft.model) ? record.draft.model : (models[0]?.id || ""); model.value = record.draft.model;
    field = "model";
  }
  if (field === "model" || field === "provider") {
    const select = control.closest(".profile-fields").querySelector('select[data-field="effort"]'); const levels = profileEffortChoices(record.draft.provider, record.draft.model);
    select.replaceChildren(...levels.map((level) => { const option = element("option", "", level); option.value = level; return option; }));
    record.draft.effort = levels.includes(record.draft.effort) ? record.draft.effort : (levels[0] || ""); select.value = record.draft.effort;
  }
  setProfileDirty(record); updateProfileWarning();
}
function renderProfileEditor() {
  const list = $("#profiles-list"); list.replaceChildren(...profileEditor.records.map(renderProfileCard));
  updateProfileWarning(); updateConfigSave();
}
function validateProfileRecord(record) {
  const p = record.draft;
  if (![p.name, p.roleTitle, p.instructions, p.summary].every((value) => typeof value === "string" && value.trim())) return t("profiles.validation");
  const duplicate = profileEditor.records.some((other) => other !== record && other.draft.name.trim().toLocaleLowerCase() === p.name.trim().toLocaleLowerCase());
  return duplicate ? t("profiles.duplicateName") : "";
}
async function saveProfileRecord(record) {
  const validation = validateProfileRecord(record); if (validation) { record.error = validation; renderProfileEditor(); return false; }
  try {
    record.draft.name = record.draft.name.trim(); record.draft.roleTitle = record.draft.roleTitle.trim();
    const result = await profileRequest("save", { profile: record.draft });
    record.base = structuredClone(record.draft); record.dirty = false; record.isNew = false; record.error = "";
    applyProfileResponse(result, { render: false });
    return true;
  } catch (error) { record.error = error.detail || error.message || t("profiles.error"); return false; }
}
async function saveAllProfiles() {
  const dirty = profileEditor.records.filter((record) => record.dirty); let success = true;
  for (const record of dirty) if (!(await saveProfileRecord(record))) success = false;
  renderProfileEditor(); return success;
}
async function unsavedChoice(dirty = false, titleKey = "profiles.unsavedTitle") {
  if (!dirty) return "discard";
  return new Promise((resolve) => {
    const dialog = $("#dialog"), confirm = $("#dialog-confirm"), form = dialog.querySelector("form");
    const stay = element("button", "", t("profiles.stay")); stay.type = "button"; form.querySelector(".actions").prepend(stay);
    stay.onclick = () => { stay.remove(); dialog.close("stay"); };
    $("#dialog-title").textContent = t(titleKey); $("#dialog-message").textContent = t("profiles.unsavedMessage"); $("#dialog-message").classList.remove("hidden"); $("#dialog-input").classList.add("hidden");
    const cancel = form.querySelector('button[value="cancel"]'); cancel.textContent = t("profiles.discard");
    confirm.textContent = t("save"); confirm.classList.add("primary"); dialog.returnValue = ""; dialog.showModal();
    dialog.addEventListener("close", () => { stay.remove(); cancel.textContent = t("cancel"); resolve(dialog.returnValue === "confirm" ? "save" : dialog.returnValue === "stay" ? "stay" : "discard"); }, { once: true });
  });
}
$("#profile-new").addEventListener("click", () => {
  const profile = { id: crypto.randomUUID(), name: "", roleTitle: "", instructions: "", summary: "", provider: "claude", model: "opus", effort: "medium", permissionMode: "read-only", color: "", cwd: "" };
  profileEditor.records.push(makeProfileRecord(profile, true)); profileEditor.expanded.add(profile.id); renderProfileEditor(); $(`[data-profile-id="${CSS.escape(profile.id)}"] input[data-field="name"]`).focus();
});
async function profilePanelAction(id, action) {
  let record = profileRecord(id); if (!record) return;
  if (record.dirty) {
    const choice = await unsavedChoice(true); if (choice === "stay") return;
    if (choice === "save" && !(await saveProfileRecord(record))) { renderProfileEditor(); return; }
    if (choice === "discard") {
      if (record.isNew) { profileEditor.records = profileEditor.records.filter((item) => item !== record); profileEditor.expanded.delete(id); renderProfileEditor(); return; }
      record.draft = structuredClone(record.base); record.dirty = false; record.error = "";
    }
  }
  record = profileRecord(id); if (!record) return;
  if (action === "duplicate") {
    try { const result = await profileRequest("duplicate", { profileId: id }); applyProfileResponse(result); const created = profileRecord(result.selectedId); if (created) { profileEditor.expanded.add(created.draft.id); renderProfileEditor(); } }
    catch (error) { record.error = error.detail || error.message; renderProfileEditor(); }
  } else if (action === "delete") {
    if (await askDialog({ title: t("profiles.deleteTitle"), message: t("profiles.deleteConfirm", { name: record.base?.name || record.draft.name, role: record.base?.roleTitle || record.draft.roleTitle }), confirmLabel: t("profiles.delete"), danger: true }) === null) return;
    try { const result = await profileRequest("delete", { profileId: id }); profileEditor.expanded.delete(id); applyProfileResponse(result, { render: true }); }
    catch (error) { record.error = error.detail || error.message; renderProfileEditor(); }
  }
}
$("#profile-reset").addEventListener("click", async () => {
  if (profileEditor.records.some((record) => record.dirty)) { const choice = await unsavedChoice(true); if (choice === "stay") return; if (choice === "save" && !(await saveAllProfiles())) return; }
  if (await askDialog({ title: t("profiles.resetTitle"), message: t("profiles.resetConfirm"), confirmLabel: t("profiles.reset"), danger: true }) === null) return;
  try { const result = await profileRequest("reset"); profileEditor.expanded.clear(); applyProfileResponse(result, { render: true }); }
  catch (error) { showError(error.detail || error.message); }
});
// Enter would submit through the form's first button (Cancel); make it confirm instead.
$("#dialog-input").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); $("#dialog").close("confirm"); }
});
async function manageSession(item, action, title, { quiet = false } = {}) {
  if (!capabilities(viewFor(item.id, item.provider) || current).sessionStore) return quiet ? t("error") : false;
  try {
    const { message } = await discovery({ type: "manage-session", ...(item.provider ? { provider: item.provider } : {}), action, sessionId: item.id, cwd: item.cwd, ...(title ? { title } : {}) });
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
async function renameSession(item) {
  const title = await askDialog({ title: t("renameSession"), value: item.title, confirmLabel: t("save") });
  if (!title || title === item.title) return;
  if (!(await manageSession(item, "rename", title))) return;
  item.title = title;
  const view = viewFor(item.id, item.provider);
  if (view) view.title = title;
  renderSessions();
}
async function deleteSession(item) {
  const answer = await askDialog({ title: t("deleteSession"), message: t("deleteConfirm", { title: item.title }), confirmLabel: t("delete"), danger: true });
  if (answer === null) return;
  await removeSession(item);
}
async function removeSession(item, { quiet = false } = {}) {
  const view = viewFor(item.id, item.provider);
  if (view) { if (view === current) showNewSession(); dropView(view); }
  // The row goes at once: the service may first have to end a running session (up to ~2 s) or start
  // an engine's discovery server. If the delete fails, the row comes back and the error shows.
  const key = viewKey(item.id, item.provider);
  pendingDeletes.add(key);
  state.sessions = state.sessions.filter((row) => viewKey(row.id, row.provider) !== key);
  sessionsByKey.delete(key);
  renderSessions();
  const result = await manageSession(item, "delete", undefined, { quiet });
  if (result === true) {
    if (isWakeSession(item)) { prefs.write("wake-session", null); wakeAssistant.cancelListeningRequest(); renderSessions(); wakeAssistant.refresh(); }
    return true;
  }
  pendingDeletes.delete(key);
  state.sessions = [...state.sessions.filter((row) => viewKey(row.id, row.provider) !== key), item].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  sessionsByKey.set(key, item);
  renderSessions();
  return quiet ? result : false;
}

// Sidebar resizing: drag the splitter; the width is remembered per viewer.
const SIDEBAR_MIN = 180;
const applySidebarWidth = (width) => {
  const clamped = Math.round(Math.max(SIDEBAR_MIN, Math.min(width, window.innerWidth * 0.6)));
  $("#sidebar").style.width = `${clamped}px`;
  return clamped;
};
applySidebarWidth(prefs.read("sidebar-width", 280));
$("#splitter").addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  const splitter = event.currentTarget;
  splitter.classList.add("dragging");
  document.body.classList.add("resizing");
  const startX = event.clientX;
  const startWidth = $("#sidebar").getBoundingClientRect().width;
  let width = startWidth;
  const move = (moveEvent) => { width = applySidebarWidth(startWidth + moveEvent.clientX - startX); };
  const end = () => {
    splitter.classList.remove("dragging");
    document.body.classList.remove("resizing");
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    prefs.write("sidebar-width", width);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
});
$("#splitter").addEventListener("dblclick", () => prefs.write("sidebar-width", applySidebarWidth(280)));
// Refreshes can overlap (watcher, Refresh, a description change); only the newest listing is applied, so an
// older answer that arrives late never replaces a newer one.
let sessionsRequest = 0;
async function refreshSessions() {
  if (!capabilities().sessionStore) { state.sessionsLoaded = true; renderSessions(); return; }
  const request = ++sessionsRequest;
  const [sessionsResult, indexResult] = await Promise.all([discovery({ type: "list-sessions", provider: null }), loadGroupIndex()]);
  const message = sessionsResult.message;
  if (request !== sessionsRequest) return;
  state.sessionsLoaded = true;
  if (message?.type === "sessions") {
    state.allSessions = message.sessions.filter((item) => !pendingDeletes.has(viewKey(item.id, item.provider)));
    const hiddenParticipants = participantSessionIds();
    state.sessions = state.allSessions.filter((item) => !hiddenParticipants.has(item.id))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    sessionsByKey.clear();
    for (const item of state.sessions) sessionsByKey.set(viewKey(item.id, item.provider), item);
    for (const item of state.sessions) { const view = viewFor(item.id, item.provider); if (view) { view.title = cleanSessionTitle(item.title); if (!isLive(view)) { view.model = item.model || view.model; view.effort = item.effort || view.effort; } } }
    // New messages or sessions may now match the chat search.
    if (sessionSearch.inChats && searchQuery()) scheduleChatSearch({ keepMatches: true });
  } else if (message?.type === "error") showError(`${message.code}: ${message.message}`);
  if (indexResult) for (const group of state.groupIndex) if (!group.provider) group.provider = state.allSessions.find((item) => item.id === group.mainSessionId)?.provider || "";
  for (const view of views) renderParticipantBadges(view);
  renderSessions();
}
async function loadGroupIndex() {
  const groups = []; let offset = 0;
  for (let pages = 0; pages < 1000; pages++) {
    const { message } = await discovery({ type: "group-index", offset });
    if (message?.type !== "group-index") return false;
    groups.push(...message.groups || []);
    if (message.done) { state.groupIndex = groups; return true; }
    if (!Number.isSafeInteger(message.offset) || message.offset <= offset) return false;
    offset = message.offset;
  }
  return false;
}

// ── Page toolbar: the session folder in the text slot, every button on the right ──
// Toolbar controls cannot be hidden, so the catalog is re-declared only when its shape changes.
let toolbarShape = "";
function updateToolbar() {
  // Cancel lives in the chat's typing bubble; the toolbar catalog is fixed.
  if (!toolbarShape) {
    toolbarShape = "fixed";
    persephone.toolbar.set([
      { id: "new-session", type: "button", label: t("newSession"), icon: { name: "plus" } },
      { id: "refresh-sessions", type: "button", title: t("refresh"), icon: { name: "refresh" } },
      { id: "configure", type: "button", label: t("configure"), icon: { name: "settings" } },
      { id: "wake-mode", type: "toggle", label: t("wake.mode"), value: prefs.read("wake-mode", false) },
    ]);
  }
  persephone.toolbar.setText(current?.cwd || "");
}
persephone.toolbar.onAction(({ id, value }) => {
  if (id === "wake-mode") { prefs.write("wake-mode", Boolean(value)); void wakeAssistant.setEnabled(value); }
  if (id === "new-session") showNewSession();
  else if (id === "refresh-sessions") void refreshSessions();
  else if (id === "configure") void openConfig("instructions");
});
function updateControls() {
  $("#intro").classList.toggle("hidden", Boolean(current?.id || current?.channel));
  const slash = promptText().trim().startsWith("/");
  const hasImages = Boolean(current?.imageDraft?.length || current?.pendingPrompt?.attachments?.length || current?.imageJobs);
  const connectOnly = canConnect(current) && !promptText().trim() && !hasImages;
  $("#send").textContent = t(connectOnly ? "connect" : "send");
  $("#send").disabled = Boolean(current?.readOnlyParticipant || current?.imageJobs || current?.pendingPrompt || slash && current?.imageDraft?.length || current?.busy && (slash || !(current.groupMode || capabilities(current).steer)));
  $("#send").title = slash && current?.imageDraft?.length ? t("images.commandConflict") : "";
  $("#send").setAttribute("aria-description", slash && current?.imageDraft?.length ? t("images.commandConflict") : "");
  if (current && slash && current.imageDraft.length) setViewStatus(current, t("images.commandConflict"));
  else if (current?.statusText === t("images.commandConflict")) setViewStatus(current);
  $("#readonly-hint").classList.toggle("hidden", !current?.readOnlyParticipant);
  $("#prompt").classList.toggle("hidden", Boolean(current?.readOnlyParticipant));
  $("#send").classList.toggle("hidden", Boolean(current?.readOnlyParticipant));
  $("#voice").classList.toggle("hidden", !voiceProviders.length || $("#prompt").classList.contains("hidden"));
  $("#voice-provider").classList.toggle("hidden", voiceProviders.length < 2 || $("#prompt").classList.contains("hidden"));
  renderAttachmentPreview();
  updateToolbar(); renderChips();
}

// ── Instructions dialog: the provider instructions the service adds to every new or reopened session ──
// ── Configure dialog: Instructions and Agent profiles tabs ───────────────────
// Save acts on the visible tab and keeps the dialog open; Close asks about unsaved changes in either tab.
let configTab = "instructions";
let configGeneration = 0;
const instructionsEditor = { provider: "", saved: "", defaultText: "" };
let wakeSettings = null;

function readWakeSettings() {
  return {
    threshold: prefs.read("wake-threshold", 0.85),
    silence: prefs.read("wake-silence", 2),
    device: prefs.read("wake-device", "")
  };
}

function loadWakeSettings() {
  wakeSettings = readWakeSettings();
  $("#wake-threshold").value = wakeSettings.threshold;
  $("#wake-silence").value = wakeSettings.silence;
  const select = $("#wake-device");
  if (wakeSettings.device && ![
    ...select.options
  ].some((option) => option.value === wakeSettings.device)) {
    const option = element("option", "", t("wake.missingDevice", {
      id: wakeSettings.device
    }));
    option.value = wakeSettings.device;
    option.dataset.missing = "true";
    select.append(option);
  }
  select.value = wakeSettings.device;
}

function wakeSettingsDirty() {
  return wakeSettings && (Number($("#wake-threshold").value) !== wakeSettings.threshold ||
    Number($("#wake-silence").value) !== wakeSettings.silence ||
    $("#wake-device").value !== wakeSettings.device);
}

function saveWakeSettings() {
  const threshold = Number($("#wake-threshold").value);
  const silence = Number($("#wake-silence").value);
  const device = $("#wake-device").value;
  if (!$("#wake-threshold").value || !$("#wake-silence").value || !Number.isFinite(threshold) ||
    threshold < 0 || threshold > 1 || !Number.isFinite(silence) || silence < 0.5 || silence > 30) {
    $("#wake-enroll-status").textContent = t("wake.invalidSettings");
    return false;
  }
  prefs.write("wake-threshold", threshold);
  prefs.write("wake-silence", silence);
  prefs.write("wake-device", device);
  wakeSettings = {
    threshold, silence, device
  };
  if (prefs.read("wake-mode", false)) void wakeAssistant.setEnabled(true);
  return true;
}

function wakeError(error) {
  $("#wake-enroll-status").textContent = error?.message || t("error");
}

async function refreshWakeDevices() {
  const select = $("#wake-device"), selected = select.value || wakeSettings?.device || "";
  try {
    const audio = await persephone.getCapability("audio", {
      version: 1
    });
    if (!audio) throw new Error(t("wake.audioUnavailable"));
    const devices = await audio.devices();
    select.replaceChildren();
    const defaultOption = element("option", "", t("wake.defaultDevice"));
    defaultOption.value = "";
    select.append(defaultOption);
    let number = 0;
    for (const device of devices) {
      if (!device.deviceId || device.isDefault) continue;
      const option = element("option", "", device.label || t("wake.deviceNumber", {
        number: ++number
      }));
      option.value = device.deviceId;
      select.append(option);
    }
    if (selected && ![
      ...select.options
    ].some((option) => option.value === selected)) {
      const option = element("option", "", t("wake.missingDevice", {
        id: selected
      }));
      option.value = selected;
      option.dataset.missing = "true";
      select.append(option);
    }
    select.value = selected;
  } catch (error) {
    wakeError(error);
  }
}

let wakeConfigurePending = false;
let wakeConfigureAway = false;
async function configureWakeWord() {
  const status = $("#wake-enroll-status");
  status.textContent = "";
  try {
    const wake = await persephone.getCapability("speech.wake", { version: 1 });
    const provider = wakeAssistant.wakeProvider() || wake?.provider?.provider;
    if (!provider) { status.textContent = t("wake.configureUnavailable"); return; }
    const candidates = await persephone.capabilities.providers("persephone.wake-configure");
    if (!candidates.some(candidate => candidate.version === 1 && candidate.provider === provider)) {
      status.textContent = t("wake.configureUnavailable"); return;
    }
    const configure = await persephone.getCapability("persephone.wake-configure", { version: 1, provider });
    if (!configure) { status.textContent = t("wake.configureUnavailable"); return; }
    wakeConfigurePending = true;
    wakeConfigureAway = false;
    await configure.open({ phrase: "agent-wake", kind: "wake" });
  } catch (error) {
    wakeConfigurePending = false;
    status.textContent = error?.message?.includes("wake-configure-busy") ? t("wake.configureBusy")
      : ["no-handler", "untrusted", "permission-denied"].includes(error?.code) ? t("wake.configureUnavailable") : t("wake.configureFailed");
  }
}
$("#wake-devices-refresh").setAttribute("aria-label", t("wake.refreshDevices"));
$("#wake-devices-refresh").addEventListener("click", () => void refreshWakeDevices());
$("#wake-configure").addEventListener("click", () => void configureWakeWord());
function refreshWakeOnReturn() {
  if (wakeConfigurePending) {
    wakeConfigurePending = false;
    if (prefs.read("wake-mode", false)) void wakeAssistant.setEnabled(true);
  }
}
persephone.page.onVisibilityChange(visible => {
  if (!visible && wakeConfigurePending) wakeConfigureAway = true;
  if (visible && wakeConfigureAway) { wakeConfigureAway = false; refreshWakeOnReturn(); }
});
function instructionsDirty() { return $("#instructions-text").value !== instructionsEditor.saved; }
function updateConfigSave() { $("#config-save").disabled = configTab === "instructions" ? $("#instructions-text").disabled : configTab === "profiles" && !profileEditor.records.some((record) => record.dirty); }
function setConfigTab(tab) {
  configTab = tab;
  for (const button of document.querySelectorAll("#config-dialog [role=tab]")) { const active = button.dataset.tab === tab; button.classList.toggle("active", active); button.setAttribute("aria-selected", String(active)); }
  $("#config-instructions").classList.toggle("hidden", tab !== "instructions");
  $("#config-profiles").classList.toggle("hidden", tab !== "profiles");
  $("#config-wake").classList.toggle("hidden", tab !== "wake");
  $("#instructions-reset").classList.toggle("hidden", tab !== "instructions");
  $("#profile-reset").classList.toggle("hidden", tab !== "profiles");
  $("#profile-new").classList.toggle("hidden", tab !== "profiles");
  updateConfigSave();
}
async function openConfig(tab) {
  if ($("#config-dialog").open) return;
  const generation = ++configGeneration;
  showError("");
  const provider = current?.provider || state.defaultProvider;
  const text = $("#instructions-text");
  Object.assign(instructionsEditor, { provider, saved: "", defaultText: "" });
  text.value = "";
  text.disabled = true;
  profileEditor = { records: state.profiles.map((profile) => makeProfileRecord(profile)), expanded: new Set() };
  renderProfileEditor(); setConfigTab(tab); loadWakeSettings();
  $("#config-dialog").showModal();
  void refreshWakeDevices();
  let message;
  try { ({ message } = await discovery({ type: "instructions", ...(provider ? { provider } : {}), action: "get" })); } catch { /* other settings remain available */ }
  if (generation !== configGeneration || !$("#config-dialog").open) return;
  if (message?.type !== "instructions") showError(message?.message || t("error"));
  Object.assign(instructionsEditor, { provider, saved: message?.text || "", defaultText: message?.defaultText || "" });
  text.value = instructionsEditor.saved;
  text.disabled = message?.type !== "instructions";
  updateConfigSave();
  try { await refreshProfileCatalog(); } catch { /* wake settings remain available */ }
  if ($("#config-dialog").open && configTab === "instructions") { text.focus(); text.setSelectionRange(0, 0); text.scrollTop = 0; }
}
async function saveInstructions() {
  const text = $("#instructions-text").value, { provider } = instructionsEditor;
  if (text === instructionsEditor.saved) return true;
  const reply = await discovery({ type: "instructions", ...(provider ? { provider } : {}), action: "set", text });
  if (reply.message?.type !== "instructions") { showError(reply.message?.type === "error" ? `${reply.message.code}: ${reply.message.message}` : t("error")); return false; }
  instructionsEditor.saved = text; return true;
}
async function closeConfig() {
  const profileChoice = await unsavedChoice(profileEditor.records.some((record) => record.dirty)); if (profileChoice === "stay") return;
  if (profileChoice === "save" && !(await saveAllProfiles())) return;
  const instructionsChoice = await unsavedChoice(instructionsDirty(), "instructionsUnsavedTitle"); if (instructionsChoice === "stay") return;
  if (instructionsChoice === "save" && !(await saveInstructions())) return;
  if (wakeSettingsDirty()) { const choice = await unsavedChoice(true); if (choice === "stay") return; if (choice === "save" && !saveWakeSettings()) return; }
  ++configGeneration;
  $("#config-dialog").close();
}
for (const button of document.querySelectorAll("#config-dialog [role=tab]")) button.addEventListener("click", () => setConfigTab(button.dataset.tab));
$("#config-dialog").addEventListener("cancel", (event) => { event.preventDefault(); void closeConfig(); });
$("#config-cancel").addEventListener("click", () => void closeConfig());
$("#config-save").addEventListener("click", () => void (configTab === "instructions" ? saveInstructions() : configTab === "profiles" ? saveAllProfiles() : saveWakeSettings()));
// Reset only fills the editor; nothing is stored until Save.
$("#instructions-reset").addEventListener("click", () => { $("#instructions-text").value = instructionsEditor.defaultText; $("#instructions-text").focus(); });
// ── Session lifecycle ──────────────────────────────────────────────────────
// A live view is one whose channel the service has started; panels wait for it.
function endLive(view) {
  if (view.turnOutcome && !view.turnOutcome.done) {
    view.turnError = view.turnError || "Session disconnected before the turn ended.";
    Object.assign(view.turnOutcome, { done: true, reply: view.turnReply, error: view.turnError });
  }
  view.live = false;
  for (const resolve of view.liveWaiters.splice(0)) resolve(false);
  for (const [id, pending] of view.controls) { clearTimeout(pending.timer); pending.reject(new Error(t("closed"))); view.controls.delete(id); }
}
const closeChannel = (channel) => { if (channel) { try { channel.close(); } catch { /* already closed */ } } };
// Ends the board's Claude process for this view; the transcript stays on screen and is followed again.
function disconnect(view) {
  const channel = view.channel;
  view.channel = null; view.busy = false; restorePendingPrompt(view);
  settleFollowUps(view, "cancelled");
  endStream(view); endLive(view); closeChannel(channel);
  setViewStatus(view);
  if (view === current) { updateControls(); void startFollow(view); }
  else dropView(view);
  renderSessions();
}
function dropView(view) {
  if (voiceCapture.request?.view === view) voiceCapture.request.discard = true;
  stopAgentWatch(view);
  for (const child of view.agentViews.values()) { closeChannel(child.follow); child.messages.remove(); }
  view.agentViews.clear();
  stopFollow(view);
  const channel = view.channel;
  view.channel = null; view.historyToken++;
  view.imageGeneration++; view.imageDraft.splice(0); view.historyImages.clear(); view.renderedUserMessages.clear(); view.outboundImages.clear();
  endStream(view); endLive(view); closeChannel(channel);
  view.messages.remove();
  views.delete(view);
  viewsByKey.delete(viewKey(view.id, view.provider));
}
// Shows a view. The one it replaces keeps running if it is live; otherwise it is dropped.
function showView(view) {
  if (current === view) return;
  const previous = current;
  if (previous) {
    if (voiceCapture.request?.view === previous) void stopVoiceRecording();
    if (previous.selectedAgentId) {
      const child = previous.agentViews.get(previous.selectedAgentId);
      if (child) { child.scrollTop = transcript.scrollTop; child.messages.classList.add("hidden"); }
      stopAgentFollow(previous); previous.selectedAgentId = "";
    }
    stopAgentWatch(previous);
    previous.draft = prompt.textContent;
    previous.draft = promptText();
    previous.stick = nearBottom(); previous.scrollTop = transcript.scrollTop;
    previous.messages.classList.add("hidden");
    stopFollow(previous);
    if (!previous.channel && !previous.draft && !previous.imageDraft.length && !previous.imageJobs) dropView(previous);
  }
  current = view;
  view.selectedAgentId = "";
  view.messages.classList.remove("hidden");
  view.unread = false;
  view.messages.classList.remove("hidden");
  prompt.textContent = view.draft; hideCommandMenu();
  showError(view.error); setStatus(view.statusText, view.statusBusy); renderFooter(view);
  // The first view (the form shown at load) must not overwrite the session the page is about to restore.
  if (previous) rememberSession();
  updateControls(); renderSessions(); updateTyping();
  transcript.scrollTop = view.stick ? transcript.scrollHeight : view.scrollTop;
}

// ── Live view: while the board does not run the shown session, show turns that another process
// (a terminal Claude Code, another board) appends to its transcript. Connecting stops it; the board's own
// channel streams those turns instead.
function appendEntries(view, entries) {
  for (const rawEntry of entries || []) {
    const { imageCount = 0, ...storedEntry } = rawEntry;
    view.transcriptEntries.push({ ...storedEntry, ...(imageCount ? { attachments: Array.from({ length: imageCount }, () => ({ type: "image" })) } : {}) });
    if (rawEntry.role === "user") addInstructionDisclosure(view, rawEntry.text);
    const entry = rawEntry.role === "user" ? { ...rawEntry, text: stripAgentChatInstructions(rawEntry.text) } : rawEntry;
    const suffix = entry.truncated ? ` ${t("truncated")}` : "";
    if (entry.role === "user" || entry.role === "agent") {
      for (const segment of parseAuthorHeader(entry.text || "")) {
        const parentId = view.readOnlyParticipant?.mainSessionId || view.id;
        const participant = state.groupIndex.find((group) => group.mainSessionId === parentId)?.participants.find((item) => item.name === segment.author?.name);
        if (segment.text.trim() === GROUP_PASS) continue;
        // Posts reach Master as user turns, so the header, not the transcript role, says who wrote it.
        const author = segment.author ? { ...segment.author, roleTitle: participant?.roleTitle || segment.author.role, profileId: participant?.profileId || "", provider: participant?.provider || (segment.author.name === "Master" ? view.provider : ""), kind: segment.author.name === "user" ? "user" : "agent" } : null;
        // A join/leave notice is stored as "Agent X (Role) joined" plus the role summary (and, on the first join, the rules reminder).
        const notice = author && /^Agent .+ \(.+\) (joined|left)$/.exec(segment.text.split("\n")[0]);
        if (notice) {
          author.kind = "notice";
          view.groupMessages.push({ author, text: segment.text });
          addGroupMessage(view, segment.text.split("\n")[0], author, { notice: true, summary: notice[1] === "joined" ? segment.text.split("\n").slice(1).join("\n").trim() : "", detail: notice[1] === "joined" ? noticeDetail(participant, view.cwd) : "" });
        }
        else if (author) {
          view.groupMessages.push({ author, text: segment.text });
          const images = author.kind === "user" ? view.historyImages.get(rawEntry.id) || [] : [];
          const bubble = addGroupMessage(view, segment.text + suffix, author, { images, imageCount: author.kind === "user" ? imageCount : 0 });
          if (author.kind === "user" && rawEntry.id) { view.renderedUserMessages.set(rawEntry.id, { node: bubble, images, expectedCount: imageCount }); if (images.length) view.historyImages.delete(rawEntry.id); }
        }
        else if (entry.role === "user") {
          const images = view.historyImages.get(rawEntry.id) || [];
          const bubble = addUserMessageWithImages(view, segment.text + suffix, images, { id: rawEntry.id, expectedCount: imageCount, forceScroll: false });
          const rendered = view.renderedUserMessages.get(rawEntry.id); if (rendered) rendered.images = images;
          if (images.length) view.historyImages.delete(rawEntry.id);
        }
        else addAgentMessage(view, segment.text + suffix);
        if (!author) view.groupMessages.push({ author: entry.role === "user" ? { name: "user", role: "", kind: "user" } : { name: "Master", role: "main", engine: view.provider, kind: "agent" }, text: segment.text });
      }
    }
    else if (entry.role === "tool") addToolCall(view, entry.name, entry.input, entry.callId);
    else if (entry.role === "command") addCommandMessage(view, entry.text, false);
    else if (entry.role === "command-output") addCommandOutput(view, entry.text + suffix);
    else if (entry.role === "compacted") addCompacted(view);
    else if (entry.role === "compact") addCompactSummary(view, entry.text + suffix);
    else if (entry.role === "task") addTaskNotice(view, entry.text, entry.detail);
    else if (entry.role === "file-change") addActivity(view, t("file"), entry.text || entry.path || "", "file");
    else if (entry.role === "reasoning") {
      const details = element("details", "reasoning-history");
      details.append(element("summary", "", t("thinking")), element("div", "", entry.text));
      appendMessage(view, details);
    }
  }
}
function stopFollow(view) {
  const channel = view.follow;
  view.follow = null;
  closeChannel(channel);
}
async function startFollow(view) {
  stopFollow(view);
  if (!capabilities(view).transcriptFollow || !view.id || view.channel || view !== current) return;
  const channel = await openViewChannel(view, { type: "follow-session", sessionId: view.id, cwd: view.cwd });
  if (view !== current || view.channel || view.follow || !views.has(view)) { closeChannel(channel); return; }
  view.follow = channel;
  channel.onMessage((message) => { if (view.follow !== channel) return; if (message.type === "history") appendEntries(view, message.entries); else if (message.type === "history-image") receiveHistoryImage(view, message); });
  channel.onClose((reason) => {
    if (view.follow !== channel) return;
    view.follow = null;
    if (reason?.code === "session-deleted") void refreshSessions();
  });
}

function stopAgentWatch(view) {
  const channel = view.agentsChannel;
  view.agentsChannel = null;
  closeChannel(channel);
}
function stopAgentFollow(view) {
  const selected = view.agentViews.get(view.selectedAgentId);
  if (selected?.follow) { closeChannel(selected.follow); selected.follow = null; }
}
function startAgentWatch(view) {
  stopAgentWatch(view);
  if (!capabilities(view).subagents || !view.id || view !== current) return;
  void openViewChannel(view, { type: "watch-subagents", sessionId: view.id, cwd: view.cwd }).then((channel) => {
    if (view !== current || view.agentsChannel) { closeChannel(channel); return; }
    view.agentsChannel = channel;
    channel.onMessage((message) => {
      if (view.agentsChannel !== channel || message.type !== "subagents") return;
      view.agents = message.agents || [];
      renderSessions();
    });
  }).catch((error) => setViewError(view, error.message));
}
function showMainTranscript(view) {
  if (!view?.selectedAgentId) return;
  const child = view.agentViews.get(view.selectedAgentId);
  if (child) { child.scrollTop = transcript.scrollTop; child.messages.classList.add("hidden"); }
  stopAgentFollow(view);
  view.selectedAgentId = "";
  view.messages.classList.remove("hidden");
  $("#readonly-hint").classList.add("hidden");
  $("#prompt").classList.remove("hidden"); $("#send").classList.remove("hidden");
  hideCommandMenu(); renderSessions(); updateControls(); updateTyping();
  transcript.scrollTop = view.scrollTop;
}
async function showAgentTranscript(view, agentId) {
  if (!capabilities(view).subagents || !view || view !== current || !view.agents.some((agent) => agent.id === agentId)) return;
  const previous = view.agentViews.get(view.selectedAgentId);
  if (view.selectedAgentId) {
    if (previous) { previous.scrollTop = transcript.scrollTop; previous.messages.classList.add("hidden"); }
    stopAgentFollow(view);
  } else {
    view.scrollTop = transcript.scrollTop;
    view.messages.classList.add("hidden");
  }
  let child = view.agentViews.get(agentId);
  if (!child) {
    // appendEntries() and receiveHistoryImage() use every collection below as well as the DOM. A missing one
    // throws inside the channel listener on the agent's first user turn (its prompt), which drops the whole
    // replayed history batch and leaves the view showing only lines appended later.
    child = { id: agentId, messages: element("div", "messages hidden"), tools: new Map(), transcriptEntries: [], groupMessages: [], historyImages: new Map(), renderedUserMessages: new Map(), scrollTop: null, follow: null };
    $("#views").append(child.messages); view.agentViews.set(agentId, child);
  }
  child.messages.replaceChildren(); child.tools.clear(); child.transcriptEntries = []; child.groupMessages = []; child.historyImages.clear(); child.renderedUserMessages.clear();
  view.selectedAgentId = agentId;
  child.messages.classList.remove("hidden");
  $("#readonly-hint").classList.remove("hidden");
  $("#prompt").classList.add("hidden"); $("#send").classList.add("hidden");
  hideCommandMenu(); renderSessions(); updateControls(); updateTyping(); closeChoiceMenu(); transcript.scrollTop = child.scrollTop ?? 0;
  const channel = await openViewChannel(view, { type: "subagent-history", sessionId: view.id, agentId, cwd: view.cwd });
  if (view !== current || view.selectedAgentId !== agentId) { closeChannel(channel); return; }
  child.follow = channel;
  channel.onMessage((message) => {
    if (child.follow !== channel) return;
    if (message.type === "history") {
      appendEntries(child, message.entries);
      // First open lands on the newest turns; reopening restores where you left it.
      if (message.done) transcript.scrollTop = child.scrollTop ?? transcript.scrollHeight;
    }
    else if (message.type === "history-image") receiveHistoryImage(child, message);
    else if (message.type === "error") setViewError(view, `${message.code}: ${message.message}`);
  });
  channel.onClose(() => { if (child.follow === channel) child.follow = null; });
}
$("#back-to-main").addEventListener("click", () => {
  if (current?.readOnlyParticipant) {
    const group = state.groupIndex.find((entry) => entry.mainSessionId === current.readOnlyParticipant.mainSessionId);
    const parentItem = state.sessions.find((item) => item.id === group?.mainSessionId);
    if (parentItem) void openStoredSession(parentItem);
  } else showMainTranscript(current);
});
$("#transcript").addEventListener("click", (event) => {
  const tool = event.target.closest(".activity.tool[data-call-id]");
  if (!tool || !current || current.selectedAgentId) return;
  const agent = current.agents.find((item) => item.toolUseId && item.toolUseId === tool.dataset.callId);
  if (agent) void showAgentTranscript(current, agent.id);
});

// The session list refreshes itself when any stored transcript changes (the service throttles the notices).
let refreshing = false, refreshAgain = false;
async function refreshFromWatch() {
  if (refreshing) { refreshAgain = true; return; }
  refreshing = true;
  try { do { refreshAgain = false; await refreshSessions(); } while (refreshAgain); }
  finally { refreshing = false; }
}
async function watchSessionList() {
  if (!capabilities().sessionStore || !capabilities().transcriptFollow) return;
  const provider = current?.provider || state.defaultProvider;
  const channel = await persephone.service.openChannel({ type: "watch-sessions", ...(provider ? { provider } : {}) });
  channel.onMessage((message) => { if (message.type === "sessions-changed") void refreshFromWatch(); });
}
// The shown session is restorable page state, so the page reopens it after a reload, a restart, or a move to another window.
const rememberSession = () => persephone.state.merge({ session: current ? { ...(current.id ? { id: current.id } : {}), provider: current.provider, cwd: current.cwd || $("#cwd").value.trim() } : null });
// Shows the New session form; a form already open (and not yet started) is reused.
// From a folder (its + button, /clear) the form only shows the folder; from the toolbar it asks for one.
function showNewSession(cwd = "", provider = state.defaultProvider) {
  // A new chat starts on the default engine (the service's first provider), whichever chat was shown before;
  // a blank view is reused, but it too returns to the default engine, model, effort and mode. /clear passes its engine.
  const draftView = [...views].find((view) => !view.id && !view.channel && (view.draft || view.imageDraft.length || view.imageJobs));
  if (!current || current.id || current.channel) showView(draftView || createView({ provider }));
  else if (provider && current.provider !== provider) {
    current.provider = provider;
    current.description = state.descriptions.get(current.provider) || null;
    current.model = ""; current.effort = "";
  }
  if (draftView && current === draftView && provider && current.provider !== provider) { current.provider = provider; current.description = state.descriptions.get(provider) || null; current.model = ""; current.effort = ""; }
  current.mode = ""; renderChips();
  if (cwd) $("#cwd").value = cwd;
  $("#cwd-field").classList.toggle("hidden", Boolean(cwd));
  $("#intro-folder").classList.toggle("hidden", !cwd);
  $("#intro-folder-path").textContent = cwd;
  $("#start-hint").textContent = t(cwd ? "startHintFolder" : "startHint");
  void refreshDefaults(current).catch(() => {});
  if (cwd) prompt.focus(); else $("#cwd").focus();
}
// A new session is named after the first words of its first message, or the time it started; rename it any time.
function sessionTitle(text, imageCount = 0) {
  const words = stripAgentChatInstructions(text).replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  let title = "";
  for (const word of words.slice(0, 6)) { if (title && title.length + word.length >= 48) break; title = title ? `${title} ${word}` : word.slice(0, 48); }
  if (title) return title.split(" ").length < words.length ? `${title}…` : title;
  if (imageCount) return t("images.imageOnlyTitle");
  const now = new Date(), pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}
async function loadHistory(view) {
  if (view.historyLoaded) return true;
  if (view.historyTask) return view.historyTask;
  const task = loadHistoryOnce(view);
  view.historyTask = task;
  try { return await task; } finally { if (view.historyTask === task) view.historyTask = null; }
}
async function loadHistoryOnce(view) {
  if (!capabilities(view).sessionStore) return false;
  const token = ++view.historyToken;
  let historyError = "";
  setViewStatus(view, t("loadingHistory"), true);
  const channel = await openViewChannel(view, { type: "session-history", sessionId: view.id, cwd: view.cwd });
  await new Promise((resolve) => {
    channel.onMessage((message) => {
      if (token !== view.historyToken) return;
      if (message.type === "error") { historyError = `${message.code}: ${message.message}`; setViewError(view, historyError); return; }
      if (message.type === "history") appendEntries(view, message.entries);
      else if (message.type === "history-image") receiveHistoryImage(view, message);
    });
    channel.onClose(resolve);
  });
  if (token !== view.historyToken || historyError) return false;
  view.historyLoaded = true;
  setViewStatus(view);
  view.stick = true;
  if (view === current) transcript.scrollTop = transcript.scrollHeight;
  return true;
}
// Selecting a session shows it live; the board resumes it (a Claude process of its own) only when you send from here.
async function openStoredSession(item) {
  let description = state.descriptions.get(item.provider || "");
  if (!description) {
    const { message } = await discovery({ type: "describe", ...(item.provider ? { provider: item.provider } : {}), ...(item.cwd ? { cwd: item.cwd } : {}) });
    if (message?.type === "description") { description = message; state.descriptions.set(message.provider || "", message); }
  }
  if (!description?.capabilities?.sessionStore) return;
  const existing = viewFor(item.id, item.provider);
  if (existing) {
    if (item.participant) existing.readOnlyParticipant = item.participant;
    if (existing === current) return;
    showView(existing);
    if (!existing.readOnlyParticipant) { startAgentWatch(existing); if (!existing.channel) await startFollow(existing); }
    return;
  }
  const view = createView(item);
  expandedFolders.add(folderKey(item.cwd));
  showView(view);
  if (!view.readOnlyParticipant) startAgentWatch(view);
  if (!(await loadHistory(view))) return;
  if (view.readOnlyParticipant) await startParticipantObserver(view, view.readOnlyParticipant);
  else await startFollow(view);
}
// Prepare a stored view without selecting it in the page.
async function resolveWakeSession(marker, connectLive = true) {
  if (!marker?.id) return null;
  const item = sessionFor(marker.id, marker.provider) || state.allSessions.find((entry) => entry.id === marker.id && (!marker.provider || entry.provider === marker.provider));
  let view = viewFor(marker.id, marker.provider);
  if (!view && !item) return null;
  if (!view) {
    let description = state.descriptions.get(item.provider || "");
    if (!description) {
      const result = await discovery({
        type: "describe", ...(item.provider ? { provider: item.provider } : {}), ...(item.cwd ? { cwd: item.cwd } : {})
      });
      description = result.message;
      if (description?.type === "description") state.descriptions.set(description.provider || "", description);
    }
    if (!description?.capabilities?.sessionStore) return null;
    view = createView(item);
    if (!(await loadHistory(view))) { const error = view.error; views.delete(view); viewsByKey.delete(viewKey(view.id, view.provider)); view.messages.remove(); if (error) throw new Error(error); return null; }
  }
  if (!connectLive) return view;
  if (view.readOnlyParticipant || !(await ensureLive(view))) return null;
  if (view.groupLoading) {
    const deadline = Date.now() + 10000;
    while (view.groupLoading && view.channel && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (view.groupLoading || !view.channel) return null;
  }
  return view;
}
async function openParticipantSession(parent, participant, session) {
  if (!participant.sessionId || !session) { showError(t("group.participantHistoryUnavailable")); return; }
  const item = { ...session, participant: { ...participant, mainSessionId: parent.id, mainProvider: parent.provider } };
  if (!state.descriptions.has(item.provider)) { const { message } = await discovery({ type: "describe", provider: item.provider, cwd: item.cwd }); if (message?.type === "description") state.descriptions.set(item.provider, message); }
  await openStoredSession(item);
}
async function startParticipantObserver(view, participant) {
  const group = state.groupIndex.find((entry) => entry.mainSessionId === participant.mainSessionId);
  const parent = group && viewFor(group.mainSessionId, group.provider);
  if (!parent?.channel || !parent.groupMain) return;
  const channel = await persephone.service.openChannel({ type: "participant-observer", mainSessionId: participant.mainSessionId, sessionId: participant.sessionId });
  view.follow = channel;
  channel.onMessage((event) => { if (view.follow === channel && !["observer-ready", "observer-unavailable"].includes(event.type)) handleEvent(view, event); });
  channel.onClose(() => { if (view.follow === channel) view.follow = null; });
}
// A shown stored session that is not running can be resumed without sending anything.
function canConnect(view) { return Boolean(view?.id && !view.channel && !view.readOnlyParticipant && capabilities(view).sessionStore); }
// Resumes the session and asks for its context fill, so the chips show the session's actual agent and context.
async function connectSession(view) {
  try {
    if (!(await ensureLive(view))) { setViewStatus(view); return; }
    if (capabilities(view).contextUsage) await control(view, "context").catch(() => {});
  } finally { if (view === current) updateControls(); }
}
async function connectStoredSession(item) {
  let view = viewFor(item.id, item.provider);
  if (view !== current) { await openStoredSession(item); view = viewFor(item.id, item.provider); }
  if (view && view === current && canConnect(view)) await connectSession(view);
}
async function connect(view) {
  if (view.connectTask) return view.connectTask;
  const task = connectView(view);
  view.connectTask = task;
  try { return await task; }
  finally { if (view.connectTask === task) view.connectTask = null; }
}
async function connectView(view) {
  await prefsRestored;
  setViewError(view, "");
  const resume = view.id || undefined;
  const cwd = resume ? view.cwd : $("#cwd").value.trim();
  if (!cwd) { setViewError(view, t("cwdRequired")); return false; }
  const descriptions = state.catalog.length ? state.catalog : [providerDescription(view)];
  const cliAvailable = descriptions.some((description) => description.provider === "claude"
    ? description.cliAvailable === true
    : description.provider === "codex" && description.available === true);
  if (!cliAvailable) { $("#consent").classList.add("hidden"); setViewError(view, t("cli.required")); return false; }
  if (capabilities(view).providerSetup && !providerDescription(view).setup?.ready) { $("#consent").classList.remove("hidden"); setViewError(view, t("consentRequired")); return false; }
  if (resume && !capabilities(view).sessionStore) return false;
  stopFollow(view);
  view.groupLoading = true;
  const title = resume ? "" : sessionTitle(view.pendingPrompt?.text || "", view.pendingPrompt?.attachments?.length || 0);
  if (!resume) view.title = title;
  const open = {
    type: "open", contractVersion: 1, ...(view.provider ? { provider: view.provider } : {}), model: view.model, cwd,
    groupChat: { position: "main" },
    // Required by the agent.session contract; the service runs local page sessions unrestricted and takes
    // Claude Code's own mode from `mode`.
    permissionMode: "full-auto", mode: viewMode(view),
    mcp: { persephone: true },
    ...(view.effort ? { effort: view.effort } : {}),
    ...(title ? { title } : {}),
    ...(resume ? { resume } : {}),
  };
  setViewStatus(view, t("connecting"), true);
  const channel = await persephone.service.openChannel(open);
  view.channel = channel; view.cwd = cwd;
  channel.onMessage((event) => { if (view.channel === channel) handleEvent(view, event); });
  channel.onClose((reason) => {
    if (view.channel !== channel) return;
    if (view.busy || view.wakePending) {
      view.turnError = `Session channel closed: ${reason?.code || "channel-closed"}`;
      if (view.turnOutcome && !view.turnOutcome.done) Object.assign(view.turnOutcome, { done: true, reply: view.turnReply, error: view.turnError });
    }
    view.channel = null; view.busy = false; view.wakePending = false; restorePendingPrompt(view); for (const id of [...view.outboundImages.keys()]) restoreOutboundImages(view, id); view.groupLoading = false;
    wakeAssistant.turnEnded(view);
    // Resuming continues in the mode the session last ran in.
    if (modeDescriptors(view).some((descriptor) => descriptor.id === view.footer?.mode)) view.mode = view.footer.mode;
    endStream(view); endLive(view); expireApprovals(view); settleFollowUps(view, "cancelled"); updateTyping();
    setViewStatus(view, `${t("closed")}: ${reason?.code || "channel-closed"}`);
    if (view === current) { updateControls(); void startFollow(view); }
    else view.unread = true;
    renderSessions();
  });
  updateControls(); renderSessions();
  return true;
}
function handleEvent(view, event) {
  switch (event.type) {
    case "session-started": {
      if (view.id) viewsByKey.delete(viewKey(view.id, view.provider));
      view.id = event.sessionId; view.provider = event.provider || view.provider || "";
      viewsByKey.set(viewKey(view.id, view.provider), view);
      if (!view.description) void refreshDefaults(view).catch(() => {});
      if (view === current) rememberSession();
      // Keep the open session visible in the tree.
      expandedFolders.add(folderKey(view.cwd));
      startAgentWatch(view);
      setViewStatus(view); updateControls(); renderSessions();
      view.live = true;
      view.groupMain = true;
      void channelSend(view.channel, { type: "group", action: "list" });
      for (const resolve of view.liveWaiters.splice(0)) resolve(true);
      void refreshCommands(view);
      if (view.pendingPrompt && !view.groupLoading) { const pending = view.pendingPrompt; view.pendingPrompt = null; void sendPrompt(view, pending.text, pending.attachments); }
      break;
    }
    case "control-result": {
      const pending = view.controls.get(event.id);
      if (!pending) break;
      view.controls.delete(event.id); clearTimeout(pending.timer);
      if (event.ok) pending.resolve(event); else pending.reject(new Error(event.message || t("error")));
      break;
    }
    case "approval-request": endStream(view); view.thinkingNode = null; addApproval(view, event); break;
    case "compacted": view.transcriptEntries.push({ role: "compacted" }); endStream(view); addCompacted(view, event); break;
    case "compact-summary": addCompactSummary(view, event.text); break;
    case "session-status": view.footer = event; if (view === current) { updateFooter(event, view); renderChips(); setViewStatus(view, event.compacting ? t("compacting") : "", Boolean(event.compacting)); } break;
    case "user-input":
      // Once the agent has a follow-up, its next words answer it: start a new reply bubble below the follow-up.
      if (settleFollowUp(view, event.id, event.state) && event.state === "delivered") { endStream(view); view.lastText = ""; }
      break;
    case "group-queue-settled":
      for (const id of event.ids || []) {
        if (event.state === "failed") restoreOutboundImages(view, id);
        else view.outboundImages.delete(id);
        view.renderedUserMessages.delete(id);
      }
      break;
    case "stream-reset": view.turnReply = ""; if (view.stream) { view.stream.node.remove(); view.stream = null; updateTyping(); } break;
    case "turn-started": view.turnStartedAt = new Date().toISOString(); view.turnEndedAt = ""; view.turnReply = ""; view.replyAfterTool = false; view.turnError = ""; if (!view.turnOutcome || view.turnOutcome.done) view.turnOutcome = { done: false, reply: "", error: "" }; settleFollowUp(view, event.id, "delivered"); view.wakePending = false; view.busy = true; setViewStatus(view); updateTyping(); updateControls(); renderSessions(); break;
    case "text-delta":
      if (view.replyAfterTool) { view.turnReply = ""; view.replyAfterTool = false; }
      view.turnReply += event.text || "";
      if (view.turnOutcome) view.turnOutcome.reply = view.turnReply;
      view.thinkingNode = null;
      (view.stream || startStream(view)).text += `${event.text || ""}${event.truncated ? ` ${t("truncated")}` : ""}`;
      renderStream(view);
      break;
    case "text":
      if (event.text) { view.turnReply = event.text; view.replyAfterTool = false; if (view.turnOutcome) view.turnOutcome.reply = event.text; }
      if (event.synthetic && view.commandTurn) { if (event.text) addCommandOutput(view, event.text); break; }
      if (event.text && !(view.stream?.text.includes(event.text)) && event.text !== view.lastText) addAgentMessage(view, `${event.text}${event.truncated ? ` ${t("truncated")}` : ""}`);
      view.lastText = event.text || view.lastText;
      break;
    case "thinking-delta":
      if (!event.text?.trim() && !view.thinkingNode) break;
      endStream(view);
      if (!view.thinkingNode) view.thinkingNode = addActivity(view, t("thinking"), "", "thinking");
      view.thinkingNode.querySelector("pre").append(document.createTextNode(event.text));
      break;
    case "tool-call": view.replyAfterTool = true; view.transcriptEntries.push({ role: "tool", name: event.name, input: event.input, timestamp: new Date().toISOString() }); endStream(view); view.thinkingNode = null; addToolCall(view, event.name, event.input, event.callId); break;
    case "task": endStream(view); addTaskNotice(view, event.summary, event.detail); break;
    case "tool-result": {
      const node = view.tools.get(event.callId);
      const mark = element("span", event.ok === false ? "fail" : "ok", event.ok === false ? " ✗" : " ✓");
      if (node) {
        // tool_progress also arrives as ok results; keep a single status mark per call.
        node.querySelector("summary .ok, summary .fail")?.remove();
        node.querySelector("summary").append(mark);
        updateToolGroup(node.closest(".tool-group"));
        if (event.ok === false && event.summary) node.querySelector("pre").append(document.createTextNode(`\n${event.summary}`));
      } else if (event.ok === false) addActivity(view, `${t("tool")} ✗`, event.summary || "");
      break;
    }
    case "file-change": addActivity(view, `${t("file")} · ${event.kind} — ${event.path}`, event.path); break;
    case "turn-ended": {
      if (!view.groupMode && event.reason === "error") for (const id of [...view.outboundImages.keys()]) restoreOutboundImages(view, id);
      else if (!view.groupMode) { view.outboundImages.clear(); view.renderedUserMessages.clear(); }
      else if (event.id && event.reason === "error") restoreOutboundImages(view, event.id);
      else if (event.id) { view.outboundImages.delete(event.id); view.renderedUserMessages.delete(event.id); }
      view.turnEndedAt = new Date().toISOString();
      if (view.turnReply) view.transcriptEntries.push({ role: "agent", text: view.turnReply, startedAt: view.turnStartedAt, endedAt: view.turnEndedAt });
      if (event.reason && event.reason !== "completed") view.turnError ||= event.reason;
      if (view.turnOutcome) Object.assign(view.turnOutcome, { done: true, reply: view.turnReply, error: view.turnError });
      settleFollowUps(view, event.reason === "interrupted" ? "cancelled" : "delivered");
      endStream(view); expireApprovals(view, { keepParticipant: true });
      view.busy = false; view.lastText = ""; view.thinkingNode = null; view.commandTurn = false;
      wakeAssistant.turnEnded(view);
      updateTyping();
      // A session that finished while another one is shown is marked in the sidebar until you open it.
      if (view !== current) view.unread = true;
      setViewStatus(view); updateControls();
      if (event.usage) {
        if (capabilities(view).costUsage && Number.isFinite(event.usage.costUsd)) view.sessionCost += event.usage.costUsd;
        view.usage = event.usage;
        if (view === current) updateFooterUsage(view.usage, view.sessionCost, view);
      }
      if (event.reason && event.reason !== "completed") addDivider(view, event.reason);
      renderSessions();
      void refreshSessions(); void refreshDescription();
      break;
    }
    case "group-data":
      view.groupMain = true;
      view.groupLoading = false;
      view.groupProfiles = event.profiles || [];
      view.groupMode = Boolean(event.groupMode);
      view.groupParticipants = event.participants || [];
      renderParticipantBadges(view); updateControls(); renderSessions();
      for (const resolve of (view.groupDataWaiters || []).splice(0)) resolve();
      void refreshSessions();
      if (view.pendingPrompt) { const pending = view.pendingPrompt; view.pendingPrompt = null; void sendPrompt(view, pending.text, pending.attachments); }
      break;
    case "group-participant-added":
      view.groupMode = true;
      if (event.participant && !view.groupParticipants.some((item) => item.id === event.participant.id)) view.groupParticipants.push(event.participant);
      renderParticipantBadges(view); updateControls(); renderSessions(); void refreshSessions();
      break;
    case "group-visible-message": {
      const author = event.author || { name: "user", roleTitle: "", kind: "user" };
      if (event.noticeAction === "left") {
        view.groupParticipants = view.groupParticipants.filter((item) => item.name !== author.name);
        renderParticipantBadges(view); updateControls(); renderSessions();
      }
      if (!event.noticeAction && author.kind === "user") addInstructionDisclosure(view, event.text);
      const displayText = event.noticeAction ? t(`group.${event.noticeAction}`, { name: author.name, role: author.roleTitle || author.role }) : author.kind === "user" ? stripAgentChatInstructions(event.text) : event.text || "";
      const item = { author, text: event.timelineText || event.text || "" };
      const alreadyRendered = event.messageId && view.renderedUserMessages.has(event.messageId);
      if (!alreadyRendered) view.groupMessages.push(item);
      const notice = author.kind === "notice";
      const summary = event.noticeAction === "joined" ? (event.author?.summary || "") : "";
      if (!alreadyRendered) addGroupMessage(view, displayText, author, { notice, summary, reminder: event.reminder, imageCount: event.imageCount || 0, detail: event.noticeAction === "joined" ? noticeDetail(author, view.cwd) : "" });
      break;
    }
    case "group-participant-error":
      setViewError(view, t("group.error.resume"));
      break;
    case "group-error":
      view.groupLoading = false;
      if (event.id) restoreOutboundImages(view, event.id);
      // The service's reason is plain text (bounded, no secrets); it is what tells the user what to change.
      setViewError(view, event.code === "unsupported-operation" ? t("images.unsupportedProvider") : event.message ? `${t("group.error.operation")} ${event.message}` : t("group.error.operation"));
      if (view.pendingPrompt) { const pending = view.pendingPrompt; view.pendingPrompt = null; void sendPrompt(view, pending.text, pending.attachments); }
      break;
    case "approval-resolved": {
      const actions = view.approvals.get(event.requestId);
      if (actions) { actions.replaceChildren(element("span", "approval-outcome", t(`approval.${event.outcome || "denied"}`))); view.approvals.delete(event.requestId); }
      updateTyping(); break;
    }
    case "error":
      view.turnError = `${event.code}: ${event.message}`;
      if (view.groupMode) { if (event.id) restoreOutboundImages(view, event.id); }
      else for (const id of [...view.outboundImages.keys()]) restoreOutboundImages(view, id);
      restorePendingPrompt(view);
      if (view.wakePending && view.turnOutcome) Object.assign(view.turnOutcome, { done: true, reply: view.turnReply, error: view.turnError });
      if (view.wakePending) { view.wakePending = false; view.busy = false; wakeAssistant.turnEnded(view); }
      settleFollowUp(view, event.id, "cancelled");
      setViewError(view, event.code === "unsupported-operation" && event.id ? t("images.unsupportedProvider") : `${event.code}: ${event.message}`);
      if (event.fatal) setViewStatus(view, t("error"));
      if (event.code === "provider-setup-required") { $("#consent").classList.remove("hidden"); }
      break;
    case "notice":
      addActivity(view, `${t("notice")} · ${event.message.split("\n")[0]}`, event.detail || event.message); break;
  }
}
// ── Approvals: auto mode asks about what its classifier cannot decide, and plan mode ends with the plan to approve.
// The card stays in the chat with the answer given; one left unanswered when the turn ends no longer applies.
function addApproval(view, event) {
  if (event.kind === "question" && Array.isArray(event.questions)) { addQuestions(view, event); return; }
  const isPlan =event.kind === "plan" && Boolean(modeDescriptor(viewMode(view), view)?.planApproval);
  const node = element("div", `msg approval${isPlan ? " plan" : ""}`);
  if (event.participantApproval && event.author) addAuthorBadge(node, { ...event.author, kind: "agent" }, event.author.provider);
  node.append(element("div", "approval-title", isPlan ? t("plan.title") : t("approval.title", { tool: event.tool || t("tool") })));
  if (isPlan) {
    const body = element("div", "markdown-body");
    renderMarkdown(body, `${event.plan || ""}${event.truncated ? ` ${t("truncated")}` : ""}`);
    messageSources.set(node, event.plan || "");
    node.append(body);
  } else node.append(element("pre", "approval-detail", describeInput(event.detail || event.summary)));
  const actions = element("div", "approval-actions");
  const answer = (decision, extra, outcome) => {
    actions.querySelectorAll("button").forEach((button) => { button.disabled = true; });
    const response = event.participantApproval
      ? channelSend(view.channel, { type: "group", action: "approval-response", requestId: event.requestId, decision })
      : channelSend(view.channel, { type: "approval-response", requestId: event.requestId, decision, ...extra });
    response
      .then(() => { view.approvals.delete(event.requestId); actions.replaceChildren(element("span", "approval-outcome", outcome)); updateTyping(); })
      .catch((error) => { actions.querySelectorAll("button").forEach((button) => { button.disabled = false; }); setViewError(view, error.message); });
  };
  const button = (label, className, run) => { const node = element("button", className, label); node.type = "button"; node.addEventListener("click", run); return node; };
  if (isPlan) {
    const continuationModes = modeDescriptors(view).filter((mode) => !mode.planApproval).reverse();
    for (const mode of continuationModes) actions.append(button(
      t("plan.approveMode", { mode: t(mode.labelKey) }),
      mode === continuationModes[0] ? "primary" : "",
      () => answer("allow", { mode: mode.id }, t("plan.approved", { mode: t(mode.labelKey) })),
    ));
    actions.append(button(t("plan.keepPlanning"), "", () => answer("deny", {}, t("plan.rejected"))));
  }
  else actions.append(
    button(t("approval.allow"), "primary", () => answer("allow", {}, t("approval.allowed"))),
    button(t("approval.allowSession"), "", () => answer("allow-session", {}, t("approval.allowed"))),
    button(t("approval.deny"), "", () => answer("deny", {}, t("approval.denied"))),
  );
  node.append(actions);
  // A joined agent's request waits on that agent's own turn, so the main session's turn end must not expire it.
  if (event.participantApproval) actions.dataset.participant = "true";
  view.approvals.set(event.requestId, actions);
  appendMessage(view, node, true);
  updateTyping();
  if (view !== current) { view.unread = true; renderSessions(); }
}
// AskUserQuestion: each question offers its options as toggle buttons plus a free-text "Other" answer.
// Submit sends the chosen labels keyed by question text; Skip declines, and Claude continues without answers.
function addQuestions(view, event) {
  const node = element("div", "msg approval question");
  node.append(element("div", "approval-title", t("question.title")));
  const answers = event.questions.map((item) => {
    const block = element("div", "question-item");
    if (item.header) block.append(element("span", "question-header", item.header));
    block.append(element("div", "question-text", item.question));
    const chosen = new Set();
    const options = element("div", "question-options");
    const other = element("input", "question-other");
    other.type = "text";
    other.placeholder = t("question.other");
    for (const option of item.options || []) {
      const choice = element("button", "question-option");
      choice.type = "button";
      choice.append(element("span", "question-label", option.label));
      if (option.description) { choice.append(element("span", "question-description", option.description)); choice.title = option.description; }
      choice.setAttribute("aria-pressed", "false");
      choice.addEventListener("click", () => {
        if (!item.multiSelect) { chosen.clear(); options.querySelectorAll(".question-option").forEach((button) => button.setAttribute("aria-pressed", "false")); other.value = ""; }
        if (chosen.has(option.label)) chosen.delete(option.label); else chosen.add(option.label);
        choice.setAttribute("aria-pressed", String(chosen.has(option.label)));
        refresh();
      });
      options.append(choice);
    }
    other.addEventListener("input", () => {
      if (!item.multiSelect && other.value.trim()) { chosen.clear(); options.querySelectorAll(".question-option").forEach((button) => button.setAttribute("aria-pressed", "false")); }
      refresh();
    });
    block.append(options, other);
    node.append(block);
    return { item, value: () => [...chosen, ...(other.value.trim() ? [other.value.trim()] : [])].join(", ") };
  });
  const actions = element("div", "approval-actions");
  const submit = element("button", "primary", t("question.submit"));
  const skip = element("button", "", t("question.skip"));
  submit.type = skip.type = "button";
  function refresh() { submit.disabled = answers.some((answer) => !answer.value()); }
  const finish = (decision, extra, outcome) => {
    node.querySelectorAll("button, input").forEach((control) => { control.disabled = true; });
    channelSend(view.channel, { type: "approval-response", requestId: event.requestId, decision, ...extra })
      .then(() => { view.approvals.delete(event.requestId); node.classList.add("answered"); actions.replaceChildren(element("span", "approval-outcome", outcome)); updateTyping(); })
      .catch((error) => { node.querySelectorAll("button, input").forEach((control) => { control.disabled = false; }); refresh(); setViewError(view, error.message); });
  };
  submit.addEventListener("click", () => finish("allow", { answers: Object.fromEntries(answers.map((answer) => [answer.item.question, answer.value()])) }, t("question.answered")));
  skip.addEventListener("click", () => finish("deny", {}, t("question.skipped")));
  actions.append(submit, skip);
  node.append(actions);
  refresh();
  view.approvals.set(event.requestId, actions);
  appendMessage(view, node, true);
  updateTyping();
  if (view !== current) { view.unread = true; renderSessions(); }
}
function expireApprovals(view, { keepParticipant = false } = {}) {
  for (const [requestId, actions] of view.approvals) {
    // Joined agents' cards end through the service's approval-resolved event instead.
    if (keepParticipant && actions.dataset.participant === "true") continue;
    view.approvals.delete(requestId);
    actions.parentElement?.classList.add("answered");
    actions.parentElement?.querySelectorAll("button, input").forEach((control) => { control.disabled = true; });
    actions.replaceChildren(element("span", "approval-outcome", t("approval.expired")));
  }
  updateTyping();
}

async function sendPrompt(view, text, attachments = []) {
  const prior = view.promptTask || Promise.resolve();
  const task = prior.catch(() => {}).then(() => sendPromptNow(view, text, attachments));
  view.promptTask = task;
  try { return await task; } finally { if (view.promptTask === task) view.promptTask = null; }
}
async function sendPromptNow(view, text, attachments = []) {
  let disclosure = null, bubble = null, messageId = "", entry = null;
  try {
    let wireText = await wakePrompt(view, text);
    // Group transitions must wait for the active turn; a direct send cannot use the group queue.
    while (view.groupMode && view.busy && wireText !== text && view.channel) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      wireText = await wakePrompt(view, text);
    }
    if (!view.channel) throw new Error(t("noLiveSession"));
    const followUp = view.busy && !view.groupMode && !wireText.startsWith("/");
    const command = text.startsWith("/");
    // A group broadcast is delivered to joined agents too. A transition must go only to the main session.
    const directGroup = view.groupMode && wireText !== text;
    if (followUp) { await sendFollowUp(view, text, wireText, attachments); return; }
    view.commandTurn = command;
    disclosure = addInstructionDisclosure(view, wireText);
    messageId = crypto.randomUUID();
    if (command) addCommandMessage(view, text);
    else if (!view.groupMode) bubble = addUserMessageWithImages(view, text, attachments, { id: messageId });
    else if (directGroup) { const author = { name: "user", role: "", kind: "user" }; view.groupMessages.push({ author, text }); bubble = addGroupMessage(view, text, author, { images: attachments }); if (bubble) view.renderedUserMessages.set(messageId, { node: bubble, images: attachments, expectedCount: attachments.length }); }
    else if (!command && view.groupMode) { const author = { name: "user", role: "", kind: "user" }; view.groupMessages.push({ author, text }); bubble = addGroupMessage(view, text, author, { images: attachments }); if (bubble) view.renderedUserMessages.set(messageId, { node: bubble, images: attachments, expectedCount: attachments.length }); }
    entry = { role: "user", text: wireText, timestamp: new Date().toISOString(), ...(attachments.length ? { attachments: attachments.map(() => ({ type: "image" })) } : {}) };
    view.transcriptEntries.push(entry);
    if (attachments.length) view.outboundImages.set(messageId, { text, attachments, node: bubble, entry });
    if (!command && view.groupMode && !directGroup) await channelSend(view.channel, { type: "group", action: "user-message", id: messageId, text: wireText, ...(attachments.length ? { attachments: imagePayload(attachments) } : {}) });
    else await channelSend(view.channel, { type: "send", id: messageId, text: wireText, ...(attachments.length ? { attachments: imagePayload(attachments) } : {}) });
  } catch (error) {
    disclosure?.remove();
    if (bubble) { bubble.remove(); view.renderedUserMessages.delete(messageId); }
    if (entry) { const index = view.transcriptEntries.indexOf(entry); if (index >= 0) view.transcriptEntries.splice(index, 1); }
    view.outboundImages.delete(messageId);
    if (attachments.length) { view.imageDraft = [...attachments.filter((image) => !view.imageDraft.some((entry) => entry.id === image.id)), ...view.imageDraft]; if (view === current) renderAttachmentPreview(); }
    if (view === current && !promptText()) setPrompt(text); else if (!view.draft) view.draft = text;
    setViewError(view, error.message);
  }
}

// Follow-ups are recorded when queued and removed if the provider cancels them.
async function sendFollowUp(view, text, wireText, attachments = []) {
  const id = crypto.randomUUID();
  const disclosure = addInstructionDisclosure(view, wireText);
  const node = addUserMessageWithImages(view, text, attachments);
  node.classList.add("queued"); node.title = t("followUpQueued");
  const entry = { role: "user", text: wireText, timestamp: new Date().toISOString(), ...(attachments.length ? { attachments: attachments.map(() => ({ type: "image" })) } : {}) };
  view.steers.set(id, { node, text, attachments, entry, disclosure });
  if (attachments.length) view.outboundImages.set(id, { text, attachments, node, entry });
  try { await channelSend(view.channel, { type: "send", id, text: wireText, steer: true, ...(attachments.length ? { attachments: imagePayload(attachments) } : {}) }); view.transcriptEntries.push(entry); }
  catch (error) { settleFollowUp(view, id, "cancelled"); setViewError(view, error.message); }
}
function settleFollowUp(view, id, state) {
  const steer = view.steers.get(id);
  if (!steer) return false;
  if (state === "queued" || state === "next-turn") return true;
  view.steers.delete(id);
  if (state !== "cancelled") { steer.node.classList.remove("queued"); steer.node.removeAttribute("title"); return true; }
  view.outboundImages.delete(id);
  steer.node.remove();
  steer.disclosure?.remove();
  if (steer.entry) { const index = view.transcriptEntries.indexOf(steer.entry); if (index >= 0) view.transcriptEntries.splice(index, 1); }
  const restored = view === current ? promptText() : view.draft;
  const next = restored.trim() ? `${steer.text}\n\n${restored}` : steer.text;
  if (view === current) setPrompt(next); else view.draft = next;
  view.imageDraft = [...steer.attachments, ...view.imageDraft];
  if (view === current) renderAttachmentPreview();
  return true;
}
function settleFollowUps(view, state) { for (const id of [...view.steers.keys()]) settleFollowUp(view, id, state); }

// ── Composer ───────────────────────────────────────────────────────────────
// The prompt is a plaintext-only contenteditable div; innerText carries a trailing "\n" the user never typed.
const prompt = $("#prompt");
const promptText = () => { const text = prompt.innerText; return text === "\n" ? "" : text.endsWith("\n") ? text.slice(0, -1) : text; };
const clearPrompt = () => { prompt.textContent = ""; };
function fileDataUrl(file) { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error(t("images.processingError"))); reader.readAsDataURL(file); }); }
function canvasBlob(canvas, type, quality) { return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error(t("images.processingError"))), type, quality)); }
async function prepareClipboardImage(file) {
  const supported = ["image/png", "image/jpeg", "image/gif", "image/webp"];
  if (!supported.includes(file.type)) throw new Error(t("images.typeError"));
  if (file.size > IMAGE_DRAFT_LIMITS.sourceBytes) throw new Error(t("images.sizeError"));
  const bitmap = await createImageBitmap(file);
  try {
    const pixels = bitmap.width * bitmap.height;
    if (!bitmap.width || !bitmap.height || pixels > IMAGE_DRAFT_LIMITS.sourcePixels) throw new Error(t("images.sizeError"));
    if (file.size <= IMAGE_DRAFT_LIMITS.decodedBytes && Math.max(bitmap.width, bitmap.height) <= IMAGE_DRAFT_LIMITS.longSide) {
      const dataUrl = await fileDataUrl(file);
      return { id: crypto.randomUUID(), mediaType: file.type, data: dataUrl.slice(dataUrl.indexOf(",") + 1), dataUrl };
    }
    const scale = Math.min(1, IMAGE_DRAFT_LIMITS.longSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d"); if (!context) throw new Error(t("images.processingError"));
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let blob = await canvasBlob(canvas, "image/png");
    if (blob.size > IMAGE_DRAFT_LIMITS.decodedBytes) {
      for (const quality of IMAGE_DRAFT_LIMITS.jpegQualities) { blob = await canvasBlob(canvas, "image/jpeg", quality); if (blob.size <= IMAGE_DRAFT_LIMITS.decodedBytes) break; }
    }
    if (blob.size > IMAGE_DRAFT_LIMITS.decodedBytes) throw new Error(t("images.sizeError"));
    const dataUrl = await fileDataUrl(blob);
    return { id: crypto.randomUUID(), mediaType: blob.type, data: dataUrl.slice(dataUrl.indexOf(",") + 1), dataUrl };
  } finally { bitmap.close?.(); }
}
async function addPastedImages(view, files) {
  const generation = view.imageGeneration;
  for (const file of files) {
    if (view === current) { setViewStatus(view, t("images.processing"), true); updateControls(); }
    try {
      const image = await prepareClipboardImage(file);
      if (generation !== view.imageGeneration || !views.has(view)) continue;
      if (view.imageDraft.length >= IMAGE_DRAFT_LIMITS.count) { setViewError(view, t("images.countError")); continue; }
      view.imageDraft.push(image);
      if (view === current) renderAttachmentPreview();
    } catch (error) { const message = error.message; setViewError(view, [t("images.typeError"), t("images.sizeError"), t("images.processingError")].includes(message) ? message : t("images.processingError")); }
    finally { view.imageJobs = Math.max(0, view.imageJobs - 1); if (view === current) { if (!view.imageJobs && view.statusText === t("images.processing")) setViewStatus(view); updateControls(); } }
  }
}
function promptOffset() {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !prompt.contains(selection.anchorNode)) return promptText().length;
  const range = document.createRange(); range.selectNodeContents(prompt); range.setEnd(selection.anchorNode, selection.anchorOffset);
  return range.toString().length;
}
function setPromptCaret(offset) {
  const walker = document.createTreeWalker(prompt, NodeFilter.SHOW_TEXT);
  let node, remaining = Math.max(0, offset);
  while ((node = walker.nextNode())) {
    if (remaining <= node.length) {
      const range = document.createRange(); range.setStart(node, remaining); range.collapse(true);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); prompt.focus(); return;
    }
    remaining -= node.length;
  }
  const range = document.createRange(); range.selectNodeContents(prompt); range.collapse(false);
  const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); prompt.focus();
}
function insertVoiceText(request, text) {
  text = text.trim();
  if (request.discard || !views.has(request.view) || !text) return;
  if (current !== request.view) {
    request.view.draft = `${request.view.draft}${request.view.draft && !/\s$/.test(request.view.draft) ? " " : ""}${text}`;
    return;
  }
  const value = promptText();
  const offset = document.activeElement === prompt
    ? promptOffset()
    : value === request.lastPromptValue ? Math.min(request.caret, value.length) : value.length;
  const before = value.slice(0, offset), after = value.slice(offset);
  const left = before && !/\s$/.test(before) && !/^\s/.test(text) ? " " : "";
  const right = after && !/\s$/.test(text) && !/^\s/.test(after) ? " " : "";
  const next = `${before}${left}${text}${right}${after}`;
  prompt.textContent = next; request.view.draft = next;
  request.lastPromptValue = next;
  request.caret = before.length + left.length + text.length + right.length;
  setPromptCaret(request.caret);
  prompt.dispatchEvent(new Event("input", { bubbles: true }));
}
function voiceTime(ms) { const seconds = Math.floor(ms / 1000); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`; }
// Chromium can leave a stray <br> after deleting everything, which would hide the :empty placeholder.
function renderVoice() {
  const request = voiceCapture.request, provider = voiceProviders.find((item) => item.provider === voiceCapture.selected);
  $("#voice").classList.toggle("recording", request?.phase === "recording");
  $("#voice-label").textContent = request?.phase === "recording" ? t("voice.recording", { time: voiceTime(Date.now() - request.startedAt) }) : request?.phase === "stopping" ? t("voice.transcribing") : "";
  $("#voice").title = t("voice.tooltip", { provider: provider?.title || "" });
  $("#voice").setAttribute("aria-label", $("#voice").title);
  $("#voice-provider").textContent = provider?.title || "";
  $("#voice-provider").classList.toggle("hidden", voiceProviders.length < 2 || $("#prompt").classList.contains("hidden"));
}
async function describeVoiceProvider(provider) {
  const cached = voiceCapture.descriptions.get(provider.provider);
  if (cached) return cached;
  if (voiceCapture.describing.has(provider.provider)) return voiceCapture.describing.get(provider.provider);
  const pending = new Promise((resolve) => {
    let channel = null, settled = false;
    const fallback = { maxAudioMs: 300000, features: [], live: false };
    const finish = (description = fallback) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      voiceCapture.descriptions.set(provider.provider, description);
      try { channel?.close(); } catch { /* already closed */ }
      resolve(description);
    };
    const timer = setTimeout(() => finish(), 5000);
    void persephone.services.connect("speech.transcribe", { provider: provider.provider, version: 1 }, { type: "describe" })
      .then((opened) => {
        if (settled) { try { opened.close(); } catch { /* already closed */ } return; }
        channel = opened;
        channel.onMessage((message) => {
          if (message?.type !== "description") return;
          const validLimit = Number.isFinite(message.maxAudioMs) && message.maxAudioMs > 0;
          const features = Array.isArray(message.features) && message.features.every((feature) => typeof feature === "string") ? message.features : [];
          finish({ maxAudioMs: validLimit ? message.maxAudioMs : fallback.maxAudioMs, features, live: validLimit && Array.isArray(message.features) && message.features.includes("live") });
        });
        channel.onClose(() => finish());
      })
      .catch(() => finish());
  }).finally(() => voiceCapture.describing.delete(provider.provider));
  voiceCapture.describing.set(provider.provider, pending);
  return pending;
}
async function refreshVoiceProviders() {
  await prefsRestored; // the saved provider, not the first one found, after a restart
  try {
    const list = await persephone.services.list("speech.transcribe");
    voiceProviders = Array.isArray(list) ? list.filter((item) => item?.provider && item.version === 1) : [];
    const saved = prefs.read("voice-provider", "");
    voiceCapture.selected = voiceProviders.some((item) => item.provider === saved) ? saved : voiceProviders[0]?.provider || "";
    prefs.write("voice-provider", voiceCapture.selected);
    for (const provider of voiceProviders) if (!voiceCapture.descriptions.has(provider.provider)) void describeVoiceProvider(provider);
  } catch { voiceProviders = []; voiceCapture.selected = ""; }
  renderVoice(); updateControls();
}
function openVoiceProviderMenu() {
  void refreshVoiceProviders().then(() => {
    const items = voiceProviders.map((provider) => ({ label: provider.title, current: provider.provider === voiceCapture.selected, run: () => {
      voiceCapture.selected = provider.provider; prefs.write("voice-provider", provider.provider); renderVoice();
    } }));
    if (items.length > 1) openChoiceMenu($("#voice-provider"), items);
  });
}
function queueVoiceSamples(request, data) {
  if (!data?.byteLength || !request.channel || request.closed) return;
  if (request.queuedCount >= 32) { failVoice(request, new Error(t("wake.message.backpressure"))); return; }
  request.queuedCount++;
  request.queued = request.queued.then(async () => {
    if (!request.channel || request.closed || request.cancelled || request.finished) return;
    if (!request.channel.writable) await request.channel.whenWritable();
    if (!request.channel || request.closed || request.cancelled || request.finished) return;
    request.channel.send({ type: "audio", data });
  }).finally(() => { request.queuedCount = Math.max(0, request.queuedCount - 1); });
  request.queued.catch((error) => failVoice(request, error));
}
function consumeVoiceSamples(request, data) {
  if (request.ended || voiceCapture.request !== request || !(data instanceof ArrayBuffer) || !data.byteLength || data.byteLength % 2) return;
  const acceptedBytes = Math.max(0, Math.min(data.byteLength, (request.sampleLimit - request.sampleCount) * 2));
  const accepted = acceptedBytes === data.byteLength ? data : data.slice(0, acceptedBytes);
  if (request.live) {
    const view = new DataView(accepted);
    const samples = new Float32Array(accepted.byteLength / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
    recordVoiceLevels(request, samples);
  }
  request.sampleCount += accepted.byteLength / 2;
  if (accepted.byteLength) queueVoiceSamples(request, accepted);
  if (!request.live && (acceptedBytes < data.byteLength || request.sampleCount >= request.sampleLimit)) {
    setViewError(request.view, t("voice.limit")); void stopVoiceRecording();
  }
}
function recordVoiceLevels(request, samples) {
  for (const sample of samples) {
    request.rmsSumSquares += sample * sample;
    request.rmsCount++;
    if (request.rmsCount < VOICE_RMS_WINDOW_SAMPLES) continue;
    const endSample = request.rmsWindowStart + request.rmsCount;
    request.levels.push({ startMs: request.rmsWindowStart / 16, endMs: endSample / 16, value: Math.sqrt(request.rmsSumSquares / request.rmsCount) });
    request.currentRms = request.levels[request.levels.length - 1].value;
    request.rmsWindowStart = endSample; request.rmsCount = 0; request.rmsSumSquares = 0;
    const cutoff = endSample / 16 - VOICE_LEVEL_RETENTION_MS;
    while (request.levels.length && request.levels[0].endMs < cutoff) request.levels.shift();
  }
}
function updateVoiceSpeechBaseline(request, startMs, endMs) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs < startMs) return;
  const overlapping = request.levels.filter((level) => level.startMs < endMs && level.endMs > startMs);
  if (!overlapping.length) return;
  request.speechLevels.push(...overlapping.map((level) => level.value));
  const sorted = request.speechLevels.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  request.threshold = Math.max(VOICE_THRESHOLD_FLOOR, VOICE_THRESHOLD_FACTOR * median);
}
function checkVoiceAutoStop(request) {
  if (voiceCapture.request !== request || request.phase !== "recording") return;
  if (!request.live || voiceAutoStopSilenceMs <= 0 || !request.segmentCount || request.draftUtterances.size ||
      !Number.isFinite(request.threshold) || !Number.isFinite(request.currentRms) || request.currentRms >= request.threshold) {
    request.quietSince = 0;
    return;
  }
  if (!request.quietSince) request.quietSince = Date.now();
  else if (Date.now() - request.quietSince >= voiceAutoStopSilenceMs) void stopVoiceRecording();
}
function releaseVoice(request) {
  clearInterval(request.timer);
  try { request.capture?.close(); } catch { /* already closed */ }
  request.audioQueue?.splice(0);
}
function finishVoice(request) {
  if (request.finished) return;
  request.finished = true; request.ended = true; releaseVoice(request);
  if (voiceCapture.request === request) voiceCapture.request = null;
  renderVoice(); updateControls();
}
function failVoice(request, error) {
  if (request.finished) return;
  if (!request.cancelled) setViewError(request.view, t("voice.providerError", { message: error?.message || t("error") }));
  if (!request.endSent && !request.closed) { try { request.channel?.send({ type: "cancel" }); } catch { /* channel may be closed */ } }
  request.closed = true;
  finishVoice(request);
}
function watchVoiceChannel(request) {
  request.channel.onMessage((message) => {
    if (request.cancelled || request.finished) return;
    if (message.type === "status") { if (message.state === "transcribing") { request.phase = "stopping"; renderVoice(); } }
    else if (message.type === "segment") {
      if (Number.isSafeInteger(message.utterance) && message.utterance >= 0) request.draftUtterances.delete(message.utterance);
      if (request.live) {
        request.segmentCount++;
        updateVoiceSpeechBaseline(request, message.startMs, message.endMs);
      }
      if (typeof message.text !== "string" || !message.text.trim()) return;
      request.insertedSegments = true;
      if (views.has(request.view)) insertVoiceText(request, message.text);
    }
    else if (message.type === "draft") {
      if (request.live && Number.isSafeInteger(message.utterance) && message.utterance >= 0) {
        request.draftUtterances.add(message.utterance);
        request.quietSince = 0;
      }
    }
    else if (message.type === "result") { request.closed = true; if (!request.insertedSegments && views.has(request.view)) insertVoiceText(request, message.text || ""); finishVoice(request); }
    else if (message.type === "error") {
      request.closed = true;
      if (message.code === "not-ready") setViewError(request.view, t("voice.notReady", { message: message.message || "" }));
      else if (message.code !== "cancelled") setViewError(request.view, t("voice.providerError", { message: message.message || message.code || t("error") }));
      finishVoice(request);
    }
  });
  request.channel.onClose((reason) => {
    request.closed = true;
    if (!request.finished) { if (!request.cancelled) setViewError(request.view, reason?.message || t("voice.closeError")); finishVoice(request); }
  });
}
function startVoiceRecording() {
  if (voiceCapture.request) { if (voiceCapture.request.phase === "recording") void stopVoiceRecording(); return; }
  const view = current;
  if (!voiceProviders.length || !view || view.readOnlyParticipant) return;
  const provider = voiceProviders.find((item) => item.provider === voiceCapture.selected) || voiceProviders[0], value = promptText();
  const request = { view, provider, phase: "starting", promptSnapshot: value, lastPromptValue: value, caret: promptOffset(), channel: null, capture: null, ended: false, finished: false, cancelled: false, closed: false, insertedSegments: false, queued: Promise.resolve(), queuedCount: 0, audioQueue: [], sampleCount: 0, sampleLimit: Math.max(1, Math.floor(((voiceCapture.descriptions.get(provider.provider)?.maxAudioMs || 300000) - 1000) * 16)), rmsWindowStart: 0, rmsCount: 0, rmsSumSquares: 0, levels: [], speechLevels: [], currentRms: NaN, threshold: NaN, segmentCount: 0, draftUtterances: new Set(), quietSince: 0, startedAt: Date.now() };
  voiceCapture.request = request; renderVoice(); updateControls();
  let microphone, providerList, descriptionOutcome;
  try {
    microphone = (async () => {
      const audio = await persephone.getCapability("audio", { version: 1 });
      if (!audio) throw new Error(t("wake.audioUnavailable"));
      const devices = await audio.devices();
      const saved = prefs.read("wake-device", "");
      const deviceId = saved && devices.some((device) => device.deviceId === saved) ? saved : "";
      if (saved && !deviceId) setViewError(view, t("wake.missingDevice", { id: saved }));
      let capture;
      try { capture = await audio.capture({ source: "microphone", echoCancel: true, ...(deviceId ? { deviceId } : {}) }); }
      catch (error) {
        if (!deviceId) throw error;
        setViewError(view, t("wake.missingDevice", { id: saved }));
        capture = await audio.capture({ source: "microphone", echoCancel: true });
      }
      request.capture = capture;
      capture.onMessage((message) => {
        if (request.finished || request.cancelled) return;
        if (message?.type !== "chunk" || message.sampleRate !== 16000 || !(message.data instanceof ArrayBuffer) || message.data.byteLength % 2) return failVoice(request, new Error(t("wake.message.invalidAudio")));
        if (!request.channel) {
          if (request.audioQueue.length >= 16) return failVoice(request, new Error(t("wake.message.backpressure")));
          request.audioQueue.push(message.data.slice(0));
        } else consumeVoiceSamples(request, message.data);
      });
      capture.onClose((reason) => { if (!request.finished && !request.cancelled) failVoice(request, new Error(reason?.message || t("wake.message.listenerClosed"))); });
      return capture;
    });
    providerList = persephone.services.list("speech.transcribe");
    descriptionOutcome = describeVoiceProvider(provider);
  } catch (error) {
    setViewError(view, t("voice.captureError", { message: error.message || t("error") })); finishVoice(request); return;
  }
  void (async () => {
    try {
      const [capture, providers, description] = await Promise.all([microphone, providerList, descriptionOutcome]);
      request.capture = capture;
      if (request.finished || request.cancelled) { capture.close(); try { request.channel?.send({ type: "cancel" }); } catch { /* closed */ } return; }
      if (!providers.some((item) => item.provider === provider.provider && item.version === 1)) throw new Error(t("voice.noProvider"));
      if (request.finished || request.cancelled) { try { request.channel?.send({ type: "cancel" }); } catch { /* closed */ } finishVoice(request); return; }
      request.live = Boolean(description?.live);
      request.sampleLimit = request.live ? Infinity : Math.max(1, Math.floor(((description?.maxAudioMs || 300000) - 1000) * 16));
      request.channel = await persephone.services.connect("speech.transcribe", { provider: provider.provider, version: 1 }, {
        type: "transcribe", format: { encoding: "pcm-s16le", sampleRate: 16000, channels: 1 }, prompt: "Claude, Codex, Persephone", ...(description?.live ? { live: true } : {}),
      });
      watchVoiceChannel(request);
      if (request.finished || request.cancelled) { try { request.channel.send({ type: "cancel" }); } catch { /* closed */ } finishVoice(request); return; }
      for (const data of request.audioQueue.splice(0)) consumeVoiceSamples(request, data);
      if (request.finished || request.cancelled) return;
      request.phase = "recording"; request.startedAt = Date.now(); renderVoice();
      request.timer = setInterval(() => {
        if (voiceCapture.request === request && request.phase === "recording") {
          checkVoiceAutoStop(request);
          if (request.phase === "recording") renderVoice();
        }
      }, VOICE_LEVEL_CHECK_MS);
      if (request.stopRequested) void stopVoiceRecording();
    } catch (error) {
      request.capture?.close();
      try { request.channel?.send({ type: "cancel" }); } catch { /* closed */ }
      if (request.cancelled) { finishVoice(request); return; }
      if (error?.name === "NotAllowedError" || error?.name === "NotFoundError" || error?.name === "SecurityError") setViewError(view, `${t("voice.permission")} ${error.message || ""}`);
      else setViewError(view, t("voice.captureError", { message: error.message || t("error") }));
      finishVoice(request);
    }
  })();
}
async function stopVoiceRecording() {
  const request = voiceCapture.request;
  if (!request) return;
  if (request.phase === "starting") { request.stopRequested = true; return; }
  if (request.phase !== "recording") return;
  request.phase = "stopping"; request.ended = true; clearInterval(request.timer);
  releaseVoice(request); renderVoice();
  try {
    await request.queued;
    if (!request.closed && !request.finished) {
      if (!request.channel.writable) await request.channel.whenWritable();
      if (!request.closed && !request.finished) { request.channel.send({ type: "end" }); request.endSent = true; }
    }
  }
  catch (error) { failVoice(request, error); }
}
function cancelVoiceRecording(force = false) {
  const request = voiceCapture.request;
  if (!request || !force && request.phase !== "recording" && request.phase !== "starting") return false;
  request.cancelled = true; request.ended = true; clearInterval(request.timer);
  if (!request.endSent) { try { request.channel?.send({ type: "cancel" }); } catch { /* channel may have closed */ } }
  finishVoice(request); return true;
}
$("#voice").addEventListener("mousedown", (event) => event.preventDefault());
$("#voice").addEventListener("click", () => { if (voiceCapture.request?.phase === "recording") void stopVoiceRecording(); else startVoiceRecording(); });
$("#voice-provider").addEventListener("mousedown", (event) => event.preventDefault());
$("#voice-provider").addEventListener("click", openVoiceProviderMenu);
window.addEventListener("focus", () => { void refreshVoiceProviders(); });
// Hiding the board (a closed right-pinned popover, another tab) keeps recording: the user may look
// at another page while still speaking. Only the stop button, Escape or the silence timeout end it.
document.addEventListener("visibilitychange", () => { if (!document.hidden) void refreshVoiceProviders(); });
const teardownVoiceTyping = () => { try { voiceTypingOff?.(); } catch { /* already disconnected */ } voiceTypingOff = null; };
window.addEventListener("pagehide", () => { teardownVoiceTyping(); cancelVoiceRecording(true); });
window.addEventListener("beforeunload", () => { teardownVoiceTyping(); cancelVoiceRecording(true); });
persephone.page.onVisibilityChange((visible) => { if (visible) void refreshVoiceProviders(); });
window.addEventListener("keydown", (event) => { if (event.key === "Escape" && cancelVoiceRecording()) { event.preventDefault(); event.stopPropagation(); } });
void refreshVoiceProviders();
if (typeof persephone.voiceTyping?.onAutoStopSilenceChange === "function") {
  try {
    voiceTypingOff = persephone.voiceTyping.onAutoStopSilenceChange((value) => {
      voiceAutoStopSilenceMs = Number.isFinite(value) && Number.isInteger(value) && value >= 0 ? value : 0;
      if (voiceCapture.request) voiceCapture.request.quietSince = 0;
    });
  } catch { voiceAutoStopSilenceMs = 0; }
}
prompt.addEventListener("input", () => { if (!promptText()) clearPrompt(); updateCommandMenu(); updateControls(); });
prompt.addEventListener("paste", (event) => {
  const plain = event.clipboardData?.getData("text/plain") || "";
  if (plain.length) return;
  const files = [...(event.clipboardData?.items || [])].filter((item) => item.kind === "file" && item.type.startsWith("image/")).map((item) => item.getAsFile()).filter(Boolean);
  if (!files.length) return;
  event.preventDefault();
  const view = current;
  const capacity = Math.max(0, IMAGE_DRAFT_LIMITS.count - view.imageDraft.length - view.imageJobs);
  if (files.length > capacity) setViewError(view, t("images.countError"));
  const accepted = files.slice(0, capacity);
  if (!accepted.length) return;
  view.imageJobs += accepted.length;
  const task = view.imageTask.catch(() => {}).then(() => addPastedImages(view, accepted));
  view.imageTask = task;
  void task.catch(() => {}).finally(() => { if (view.imageTask === task) view.imageTask = Promise.resolve(); });
});
prompt.addEventListener("keydown", (event) => {
  if (commandMenuKey(event)) return;
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) { event.preventDefault(); $("#composer").requestSubmit(); }
});
prompt.addEventListener("blur", hideCommandMenu);
// The composer floats over the transcript; the transcript's bottom padding follows its height (it grows with
// the text and the status line), and a transcript scrolled to the end stays there. Watching the messages too
// catches the scrollbar appearing, so the composer stays aligned with them.
const composerLayout = new ResizeObserver(() => {
  const stick = nearBottom();
  transcript.style.setProperty("--composer-space", `${$("#composer-dock").offsetHeight + 16}px`);
  $("#composer-dock").style.setProperty("--scrollbar", `${transcript.offsetWidth - transcript.clientWidth}px`);
  scrollToEnd(stick);
});
composerLayout.observe($("#composer-dock"));
composerLayout.observe($("#views"));
$("#composer").addEventListener("submit", async (event) => {
  event.preventDefault();
  const view = current;
  const text = promptText().trim(), images = [...(view?.imageDraft || [])];
  hideCommandMenu();
  const boardCommand = text && boardCommandFor(text);
  if (boardCommand && !images.length) { clearPrompt(); await boardCommand(); return; }
  if (images.length && text.startsWith("/")) { setViewError(view, t("images.commandConflict")); return; }
  if (!text && !images.length && canConnect(view) && !view.connectTask) { await connectSession(view); return; }
  if ((!text && !images.length) || view.imageJobs || (view.busy && (text.startsWith("/") || !(view.groupMode || capabilities(view).steer))) || view.pendingPrompt) return;
  clearPrompt();
  view.imageDraft = [];
  renderAttachmentPreview();
  if (view.channel) { await sendPrompt(view, text, images); return; }
  // Not running yet: start a new session from the form, or resume the shown one, then send.
  view.pendingPrompt = { text, attachments: images };
  renderAttachmentPreview(); updateControls();
  const restore = () => { view.pendingPrompt = null; view.imageDraft = [...images, ...view.imageDraft]; if (view === current && !promptText()) setPrompt(text); else view.draft ||= text; renderAttachmentPreview(); };
  try {
    if (!(await connect(view))) { restore(); setViewStatus(view); }
  } catch (error) { restore(); setViewError(view, error.message); setViewStatus(view, t("error")); }
});

// ── Slash commands ─────────────────────────────────────────────────────────
// Typing "/" lists the session's commands (skills, custom and built-in ones). Most run by sending them as a
// message, exactly as the terminal does. The terminal draws its own UI for a few of them, which the SDK does
// not have, so the board handles those itself with panels.
const BOARD_COMMANDS = {
  mcp: { run: () => showMcpPanel(), anyArgs: true },
  model: { run: () => showModelMenu() },
  effort: { run: () => showEffortMenu() },
  context: { run: () => showContextPanel() },
  clear: { run: () => clearSession(), anyArgs: true },
  rename: { run: () => renameActiveSession() },
};
function boardCommandAvailable(name, view = current) {
  const caps = capabilities(view);
  return name === "mcp" ? caps.mcpPanel
    : name === "model" ? caps.modelSelection
      : name === "effort" ? caps.effortSelection
        : name === "context" ? caps.contextUsage
          : name === "clear" || name === "rename" ? caps.sessionStore : false;
}
state.commands = prefs.read("commands", []);
// The list is cached from the last live session so the menu also works before the board connects.
async function refreshCommands(view) {
  if (!capabilities(view).slashCommands) return;
  try {
    const { commands } = await control(view, "commands");
    state.commands = commands || [];
    prefs.write("commands", state.commands);
  } catch { /* keep the cached list */ }
}
function boardCommandFor(text) {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text);
  const command = match && Object.hasOwn(BOARD_COMMANDS, match[1]) && boardCommandAvailable(match[1]) ? BOARD_COMMANDS[match[1]] : null;
  if (!command || (match[2]?.trim() && !command.anyArgs)) return null;
  return command.run;
}
function commandList() {
  const byName = new Map((capabilities().slashCommands ? state.commands : []).map((command) => [command.name, command]));
  for (const name of Object.keys(BOARD_COMMANDS)) if (boardCommandAvailable(name)) byName.set(name, { ...byName.get(name), name, description: t(`cmd.${name}`), board: true });
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
const commandMenu = $("#command-menu");
const menu = { items: [], index: 0 };
function updateCommandMenu() {
  if (!capabilities().slashCommands || current?.selectedAgentId) { hideCommandMenu(); return; }
  const match = /^\/(\S*)$/.exec(promptText());
  if (!match) { hideCommandMenu(); return; }
  const query = match[1].toLowerCase();
  const all = commandList();
  const starts = all.filter((command) => command.name.toLowerCase().startsWith(query));
  const contains = query ? all.filter((command) => !command.name.toLowerCase().startsWith(query) && command.name.toLowerCase().includes(query)) : [];
  menu.items = [...starts, ...contains];
  menu.index = 0;
  if (!menu.items.length) { hideCommandMenu(); return; }
  renderCommandMenu();
}
function renderCommandMenu() {
  commandMenu.replaceChildren(...menu.items.map((command, index) => {
    const item = element("div", `command-item${index === menu.index ? " selected" : ""}`);
    item.setAttribute("role", "option");
    item.append(element("span", "name", `/${command.name}`));
    if (command.argumentHint && !command.board) item.append(element("span", "hint", command.argumentHint));
    item.append(element("span", "desc", command.description || ""));
    if (command.board) item.append(element("span", "tag", t("board")));
    item.title = command.description || "";
    // Keep focus in the prompt so the caret and the menu survive the click.
    item.addEventListener("mousedown", (event) => event.preventDefault());
    item.addEventListener("click", () => { menu.index = index; pickCommand(); });
    return item;
  }));
  commandMenu.classList.remove("hidden");
  commandMenu.children[menu.index]?.scrollIntoView({ block: "nearest" });
}
function hideCommandMenu() { commandMenu.classList.add("hidden"); menu.items = []; }
function setPrompt(text) {
  prompt.textContent = text;
  const range = document.createRange();
  range.selectNodeContents(prompt); range.collapse(false);
  const selection = window.getSelection();
  selection.removeAllRanges(); selection.addRange(range);
  prompt.focus();
}
// Enter runs a command that needs no arguments; one that takes arguments (and Tab, always) completes its name.
function pickCommand(complete = false) {
  const command = menu.items[menu.index];
  if (!command) return;
  hideCommandMenu();
  if (complete || (command.argumentHint && !command.board)) { setPrompt(`/${command.name} `); return; }
  setPrompt(`/${command.name}`);
  $("#composer").requestSubmit();
}
function commandMenuKey(event) {
  if (commandMenu.classList.contains("hidden") || event.isComposing) return false;
  const move = (step) => { menu.index = (menu.index + step + menu.items.length) % menu.items.length; renderCommandMenu(); };
  if (event.key === "ArrowDown") move(1);
  else if (event.key === "ArrowUp") move(-1);
  else if (event.key === "Tab") pickCommand(true);
  else if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.shiftKey) pickCommand();
  else if (event.key === "Escape") hideCommandMenu();
  else return false;
  event.preventDefault(); event.stopPropagation();
  return true;
}

// Cache the shipped text and its version for this page; a failed load can be retried.
let wakeInstructionsTask = null;
function loadWakeInstructions() {
  if (!wakeInstructionsTask) wakeInstructionsTask = (async () => {
    const response = await fetch("./wake-instructions.md");
    if (!response.ok) throw new Error(`Could not load wake-instructions.md (${response.status}).`);
    const text = await response.text(), bytes = new TextEncoder().encode(text);
    if (bytes.byteLength > 32 * 1024) throw new Error("wake-instructions.md exceeds 32 KiB.");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return { text, version: Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 16) };
  })().catch((error) => { wakeInstructionsTask = null; throw error; });
  return wakeInstructionsTask;
}
function lastWakeInstruction(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.role === "compacted") break;
    if (entry.role !== "user") continue;
    const matches = [...String(entry.text || "").matchAll(/<agent-chat-instructions\s+(?:version="([0-9a-f]+)"|(revoked)="true")>[\s\S]*?<\/agent-chat-instructions>/g)];
    const match = matches.at(-1);
    if (match) return match[2] ? { revoked: true } : { version: match[1] };
  }
  return null;
}
async function wakePrompt(view, text) {
  await prefsRestored;
  if (view.readOnlyParticipant) return text;
  if (view.id && !view.historyLoaded && !(await loadHistory(view))) throw new Error(view.error || "Could not load session history.");
  let previous = lastWakeInstruction(view.transcriptEntries);
  if (isWakeSession(view)) {
    const asset = await loadWakeInstructions();
    // The marker or transcript can change while the asset loads.
    previous = lastWakeInstruction(view.transcriptEntries);
    if (isWakeSession(view) && previous?.version !== asset.version) {
      return `<agent-chat-instructions version="${asset.version}">\nThese instructions apply from now on in this session and replace any earlier agent-chat-instructions.\n\n${asset.text}\n</agent-chat-instructions>\n\n${text}`;
    }
  }
  if (!isWakeSession(view) && previous && !previous.revoked) return `<agent-chat-instructions revoked="true">\nEarlier agent-chat-instructions no longer apply.\n</agent-chat-instructions>\n\n${text}`;
  return text;
}

// Session controls go over the live channel and are answered by a control-result with the same id.
let controlSeq = 0;
function control(view, action, args = {}) {
  const channel = view.channel;
  if (!channel || !view.live) return Promise.reject(new Error(t("noLiveSession")));
  const id = `control-${++controlSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { view.controls.delete(id); reject(new Error(t("controlTimeout"))); }, 120000);
    view.controls.set(id, { resolve, reject, timer });
    channelSend(channel, { type: "control", id, action, ...args }).catch((error) => { view.controls.delete(id); clearTimeout(timer); reject(error); });
  });
}
// Panels need a session the board runs: a shown stored session is resumed, the New session form starts one.
async function ensureLive(view) {
  if (view.channel && view.live) return true;
  if (!view.channel) {
    try { if (!(await connect(view))) return false; }
    catch (error) { setViewError(view, error.message); return false; }
  }
  return new Promise((resolve) => view.liveWaiters.push(resolve));
}

const panelDialog = $("#panel-dialog");
let panelToken = 0;
// Opens (or retitles) the panel and returns its body plus a check that it still shows this request.
function openPanel(title) {
  const token = ++panelToken;
  $("#panel-title").textContent = title;
  const body = $("#panel-body");
  body.replaceChildren(element("p", "muted", t("loading")));
  if (!panelDialog.open) panelDialog.showModal();
  return { body, view: current, current: () => token === panelToken && panelDialog.open };
}
const panelError = (body, error) => body.replaceChildren(element("p", "panel-error", error?.message || String(error)));
// The panel acts on the view shown when it opened; action and render receive it.
async function loadPanel(title, action, render) {
  const panel = openPanel(title);
  const view = panel.view;
  if (!(await ensureLive(view))) { if (panel.current()) panelError(panel.body, view.error || t("noLiveSession")); return null; }
  try { const result = await action(view); if (panel.current()) render(view, panel.body, result); }
  catch (error) { if (panel.current()) panelError(panel.body, error); }
  return panel;
}

// /mcp — servers with their state and the actions the terminal offers. Some servers (claude.ai connectors)
// load a few seconds after the session starts, so the open panel refreshes itself.
const MCP_REFRESH_MS = 3000;
let mcpActionRunning = false;
async function showMcpPanel() {
  if (!capabilities().mcpPanel) return;
  const panel = await loadPanel(t("mcpServers"), (view) => control(view, "mcp-status"), renderMcp);
  while (panel?.current()) {
    await new Promise((resolve) => setTimeout(resolve, MCP_REFRESH_MS));
    if (!panel.current() || mcpActionRunning || !panel.view.live) continue;
    try { const result = await control(panel.view, "mcp-status"); if (panel.current() && !mcpActionRunning) renderMcp(panel.view, panel.body, result); }
    catch { /* keep the last list */ }
  }
}
function renderMcp(view, body, { servers = [] }) {
  // Keep expanded tool lists and action messages across refreshes.
  const expanded = new Set([...body.querySelectorAll(".mcp-tools[open]")].map((node) => node.dataset.server));
  const messages = [...body.querySelectorAll(":scope > .panel-error, :scope > .mcp-notice")];
  body.replaceChildren(...messages);
  if (!servers.length) { body.append(element("p", "muted", t("mcpNone"))); return; }
  const list = element("div", "mcp-list");
  const run = (button, request) => async () => {
    for (const other of list.querySelectorAll("button")) other.disabled = true;
    button.textContent = t("applying");
    mcpActionRunning = true;
    let result = { servers }, message = null;
    try {
      result = await request();
      if (result.url) {
        void Promise.resolve(persephone.openRawLink(result.url)).catch(() => {});
        message = element("p", "muted mcp-notice", t("mcpAuthOpened", { server: button.dataset.server }));
      }
    } catch (error) { message = element("p", "panel-error", error.message); }
    finally { mcpActionRunning = false; }
    body.replaceChildren(...(message ? [message] : []));
    renderMcp(view, body, result);
  };
  for (const server of servers) {
    const row = element("div", "mcp-server");
    const head = element("div", "mcp-head");
    const stateLabel = t(`mcpStatus.${server.status}`);
    head.append(element("span", `dot ${server.status}`), element("span", "mcp-name", server.name), element("span", "mcp-state", stateLabel.startsWith("mcpStatus.") ? server.status : stateLabel));
    const actions = element("div", "mcp-actions");
    const action = (label, request) => {
      const button = element("button", "", label);
      button.type = "button"; button.dataset.server = server.name;
      button.addEventListener("click", run(button, request));
      actions.append(button);
    };
    if (server.status === "needs-auth") action(t("authenticate"), () => control(view, "mcp-authenticate", { server: server.name }));
    if (server.status !== "disabled") action(t("reconnect"), () => control(view, "mcp-reconnect", { server: server.name }));
    const disabled = server.status === "disabled";
    action(disabled ? t("enable") : t("disable"), () => control(view, "mcp-toggle", { server: server.name, enabled: disabled }));
    head.append(actions);
    row.append(head);
    const meta = [server.scope && t("mcpScope", { scope: server.scope }), server.transport, server.host, server.info].filter(Boolean).join(" · ");
    if (meta) row.append(element("div", "mcp-meta", meta));
    if (server.error) row.append(element("div", "mcp-error", server.error));
    if (server.tools?.length) {
      const tools = element("details", "mcp-tools");
      tools.dataset.server = server.name;
      tools.open = expanded.has(server.name);
      tools.append(element("summary", "", t("mcpTools", { count: server.tools.length })), element("div", "", server.tools.join(", ")));
      row.append(tools);
    }
    list.append(row);
  }
  body.append(list);
}

// /context — what fills the context window, as a stacked bar and a table.
async function showContextPanel() {
  if (!capabilities().contextUsage) return;
  if (!current.channel && !current.id) { showError(t("contextNeedsSession")); return; }
  await loadPanel(t("contextUsage"), (view) => control(view, "context"), renderContext);
}
function renderContext(view, body, { usage }) {
  body.replaceChildren();
  const max = usage.maxTokens || 1;
  body.append(element("p", "", t("contextSummary", { model: usage.model || t("model"), used: formatTokens(usage.totalTokens), max: formatTokens(usage.maxTokens), percent: usage.percentage })));
  const bar = element("div", "context-bar");
  const table = element("table", "context-table");
  const colorFor = (index, kind) => kind === "free" ? "transparent" : kind === "deferred" ? "color-mix(in srgb, var(--p-text-muted) 35%, transparent)" : kind === "buffer" ? "color-mix(in srgb, var(--p-text-muted) 60%, transparent)" : `hsl(${(index * 57 + 200) % 360} 55% 55%)`;
  usage.categories.forEach((category, index) => {
    const color = colorFor(index, category.kind);
    if (category.kind !== "free" && category.kind !== "deferred" && category.tokens) {
      const segment = element("span");
      segment.style.width = `${Math.max(0.4, category.tokens / max * 100)}%`;
      segment.style.background = color;
      segment.title = `${category.name}: ${formatTokens(category.tokens)}`;
      bar.append(segment);
    }
    const row = element("tr", category.kind === "deferred" || category.kind === "free" ? "dim" : "");
    const name = element("td");
    const swatch = element("span", "swatch");
    swatch.style.background = color;
    if (category.kind === "free") swatch.style.border = "1px solid var(--p-border)";
    name.append(swatch, document.createTextNode(category.name));
    if (category.kind === "deferred") name.title = t("deferred");
    row.append(name, element("td", "num", formatTokens(category.tokens)), element("td", "num", `${(category.tokens / max * 100).toFixed(1)}%`));
    table.append(row);
  });
  body.append(bar, table);
  body.append(element("p", "muted", usage.autoCompact ? (usage.autoCompactThreshold ? t("autoCompactAt", { threshold: formatTokens(usage.autoCompactThreshold) }) : t("autoCompactOn")) : t("autoCompactOff")));
  const lines = [];
  if (usage.skills) lines.push(t("skillsLine", { count: usage.skills.count, tokens: formatTokens(usage.skills.tokens) }));
  if (usage.agents?.count) lines.push(t("agentsLine", { count: usage.agents.count, tokens: formatTokens(usage.agents.tokens) }));
  if (lines.length) body.append(element("p", "muted", lines.join(" · ")));
  const section = (title, rows) => {
    if (!rows.length) return;
    const details = element("details");
    const list = element("table", "context-table");
    for (const [label, tokens] of rows) { const row = element("tr"); row.append(element("td", "", label), element("td", "num", formatTokens(tokens))); list.append(row); }
    details.append(element("summary", "", `${title} (${rows.length})`), list);
    body.append(details);
  };
  section(t("memoryFiles"), usage.memoryFiles.map((file) => [file.path, file.tokens]));
  section(t("mcpToolsTitle"), [...usage.mcpTools].sort((a, b) => b.tokens - a.tokens).map((tool) => [tool.server ? `${tool.name} · ${tool.server}` : tool.name, tool.tokens]));
}

// /clear — the terminal starts a fresh conversation in place; here, a new session in the same folder, engine,
// model and effort. The chat it replaces is deleted (its process ended first), so the list does not keep it.
function clearSession() {
  const old = current;
  if (!old.id || old.readOnlyParticipant) { showNewSession(old.cwd); prompt.focus(); return; }
  // The picked alias ("haiku") over the full id a running session reports, which the chip cannot label.
  const model = old.model || viewModel(old), effort = old.effort || viewEffort(old);
  showNewSession(old.cwd, old.provider);
  current.model = model; current.effort = effort;
  renderChips();
  void removeSession(sessionFor(old.id, old.provider) || { id: old.id, provider: old.provider, cwd: old.cwd, title: old.title });
  prompt.focus();
}
function renameActiveSession() {
  if (!current.id) return;
  void renameSession(state.sessions.find((item) => item.id === current.id) || { id: current.id, cwd: current.cwd, title: current.title });
}

$("#accept").addEventListener("click", () => void consentSdk(true));
$("#decline").addEventListener("click", () => void consentSdk(false));
persephone.state.init({ session: null }, { restorableKeys: ["session"] });
showNewSession();
renderSessions();
void refreshProfileCatalog().catch(() => {});
void (async () => {
  // Preferences read while the board loaded came from an empty localStorage after a restart;
  // apply the restored ones before the session list and Wake mode start.
  await prefsRestored;
  applySidebarWidth(prefs.read("sidebar-width", 280));
  state.commands = prefs.read("commands", state.commands);
  if (toolbarShape === "fixed") persephone.toolbar.update([{ id: "wake-mode", value: prefs.read("wake-mode", false) }]);
  renderSessions();
  const saved = (await persephone.state.get())?.session;
  await refreshDescription();
  if (saved?.provider) {
    const cached = state.descriptions.get(saved.provider);
    if (cached) { current.provider = saved.provider; applyDescription(cached, current); }
    else {
      const { message } = await discovery({ type: "describe", provider: saved.provider, ...(saved.cwd ? { cwd: saved.cwd } : {}) });
      if (message?.type === "description") { current.provider = saved.provider; applyDescription(message, current); }
    }
  } else if (current && !current.provider) { current.provider = state.defaultProvider; current.description = state.descriptions.get(current.provider) || null; }
  if (capabilities().sessionStore && capabilities().transcriptFollow && state.setup?.ready) void watchSessionList().catch(() => {});
  // A session missing from the list (older than the listing) still resumes by id.
  if (saved?.id && saved.cwd && !current.id && capabilities().sessionStore && state.setup?.ready) await openStoredSession(sessionFor(saved.id, saved.provider) || { id: saved.id, provider: saved.provider || "", cwd: saved.cwd, title: "" });
  void wakeAssistant.setEnabled(prefs.read("wake-mode", false));
})().catch((error) => showError(error.message));
// The board's default model and effort settings change what a view that is not running would use.
state.settingsOff = persephone.settings.onChange(({ id }) => {
  if (["default-model", "default-effort", "codex-default-model", "codex-default-effort"].includes(id) && current && !isLive(current)) void refreshDefaults(current).catch(() => {});
});

// The messages of a chat: users' and agents' texts, tool calls, notices, and the answer that is arriving.
import { Menu, ask } from "../lib/ui-kit/core.js";
import { $, disclosure, element, folderKey, folderName, formatTokens, iconButton, showDone, spinner, textButton } from "./dom.js";
import { icon } from "../lib/ui-kit/core.js";
import { createViewer, viewerHtml } from "./markdown.js";
import { channelSend } from "./service.js";
import { refreshSessions } from "./session-list.js";
import { showError } from "./status.js";
import { current, engineIcon, groupOf, isShown, splitAgentChatInstructions, state, stripAgentChatInstructions, views } from "./store.js";

/** The main agent's "nothing to add" reply in a group chat; the service never shares it and history skips it. */
const GROUP_PASS = "[[pass]]";
const NEAR_BOTTOM_PX = 80;
/** An arriving answer is drawn at most this often: a long one takes some milliseconds each time. */
const STREAM_DRAW_MS = 50;

// ── Scrolling ──────────────────────────────────────────────────────────────
export const transcript = $("#transcript");
export const nearBottom = () => transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < NEAR_BOTTOM_PX;
const scrollToEnd = (stick) => {
  if (stick) transcript.scrollTop = transcript.scrollHeight;
};

let isKeeping = false;
/**
 * Runs a change of the transcript, and stays at its end when the user is there. To know that, the browser has to lay out
 * the whole chat, so of many changes, such as a stored conversation, only the outermost call asks.
 */
function keepAtEnd(view, change, force = false) {
  if (isKeeping) return change();
  const stick = isShown(view) && (force || nearBottom());
  isKeeping = true;
  try {
    return change();
  } finally {
    isKeeping = false;
    scrollToEnd(stick);
  }
}
export const appendMessage = (view, node, forceScroll = false) =>
  keepAtEnd(
    view,
    () => {
      view.messages.append(node);
      return node;
    },
    forceScroll,
  );

// What changes the height of the transcript: a composer that grows, a wider window. The end stays in view.
let isAtEnd = true;
transcript.addEventListener("scroll", () => {
  isAtEnd = nearBottom();
});
new ResizeObserver(() => scrollToEnd(isAtEnd)).observe(transcript);

// ── Texts ──────────────────────────────────────────────────────────────────
/** What each message was made from, for its copy and open buttons. */
const sources = new WeakMap();

/** Puts a Markdown text into an element. The viewer belongs to the transcript, and ends with it or its message. */
export function addMarkdown(view, node, text) {
  const viewer = createViewer(text || "");
  node.append(viewer.mount());
  view.viewers.set(node, viewer);
  return viewer;
}
/** Takes a message out of the transcript, with the viewers in it. */
export function removeMessage(view, node) {
  if (!node) return;
  for (const [place, viewer] of view.viewers) {
    if (!node.contains(place)) continue;
    viewer.dispose();
    view.viewers.delete(place);
  }
  node.remove();
}
export function clearTranscript(view) {
  for (const viewer of view.viewers.values()) viewer.dispose();
  view.viewers.clear();
  view.messages.replaceChildren();
}

/** The buttons on the upper right corner of a message, seen while the mouse or the focus is on it. */
function addActions(node, source) {
  sources.set(node, source);
  const copy = iconButton("copy", t("message.copy"), () => act(() => copyMessage(node).then(() => showDone(copy))), {
    name: "copy-message",
  });
  const open = iconButton("open-link", t("message.open"), () => act(() => openMessage(node)), { name: "open-message" });
  const actions = element("div", "msg-actions");
  actions.append(copy, open);
  node.append(actions);
}
const act = (action) =>
  void Promise.resolve()
    .then(action)
    .catch((error) => showError(error.message));

const openMessage = (node) =>
  persephone.openContent({
    editor: "md-view",
    language: "markdown",
    title: messageTitle(sources.get(node).text),
    content: sources.get(node).text,
  });

/** As plain text, which is the Markdown source, and as HTML, so that it keeps its look in apps such as Teams. */
async function copyMessage(node) {
  const { text, viewer } = sources.get(node);
  const plain = element("div", "", text);
  plain.style.whiteSpace = "pre-wrap";
  const html = viewer ? viewerHtml(viewer) : plain.outerHTML;
  try {
    const blob = (value, type) => new Blob([value], { type });
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob(text, "text/plain"), "text/html": blob(html, "text/html") })]);
  } catch {
    await persephone.clipboard.writeText(text);
  }
}
/** The message's first line without Markdown markers. */
const messageTitle = (text) =>
  (
    text
      .split("\n")
      .map((line) => line.replace(/^[#>*\-\s`]+|[*_`]+/g, "").trim())
      .find(Boolean) || t("message.untitled")
  ).slice(0, 60);

export function addUserMessage(
  view,
  text,
  { images = [], expectedCount = images.length, id = "", forceScroll = true, className = "" } = {},
) {
  const shown = stripAgentChatInstructions(text);
  const node = element("div", `msg user ${className}`.trim());
  const bubble = element("div", "bubble", shown);
  addMessageImages(bubble, images, expectedCount);
  node.append(bubble);
  addActions(node, { text: shown });
  if (id) view.renderedUserMessages.set(id, { node, images, expectedCount });
  return appendMessage(view, node, forceScroll);
}
export const addCommandMessage = (view, text, forceScroll) => addUserMessage(view, text, { forceScroll, className: "command" });

export function addAgentMessage(view, text) {
  const node = element("div", "msg agent");
  const viewer = addMarkdown(view, node, text);
  addActions(node, { text, viewer });
  return appendMessage(view, node);
}

/** What a slash command has printed: Markdown reports (/context) as Markdown, a plain text with its lines. */
export function addCommandOutput(view, text) {
  const node = element("div", "msg agent");
  const isMarkdown = /^#{1,6} |\n\|/m.test(text);
  const viewer = isMarkdown ? addMarkdown(view, node, text) : undefined;
  if (!isMarkdown) node.append(element("pre", "plain", text));
  addActions(node, { text, viewer });
  return appendMessage(view, node);
}

// ── Images in a user message ───────────────────────────────────────────────
function addMessageImages(bubble, images = [], expectedCount = 0) {
  const count = Math.max(expectedCount, images.length);
  if (!count) return;
  const strip = element("div", "msg-images");
  for (let index = 0; index < count; index++) {
    const image = images[index];
    if (!image) {
      strip.append(element("span", "image-placeholder", t("images.unavailable")));
      continue;
    }
    const img = element("img");
    img.src = image.dataUrl || `data:${image.mediaType};base64,${image.data}`;
    img.alt = t("images.placeholder");
    strip.append(img);
  }
  bubble.append(strip);
}

const HISTORY_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const HISTORY_IMAGE_MAX_LENGTH = Math.ceil((700 * 1024 * 4) / 3) + 8;
const isHistoryImage = (event) =>
  typeof event.entryId === "string" &&
  Number.isSafeInteger(event.imageIndex) &&
  event.imageIndex >= 0 &&
  HISTORY_IMAGE_TYPES.includes(event.mediaType) &&
  typeof event.data === "string" &&
  event.data.length <= HISTORY_IMAGE_MAX_LENGTH &&
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(event.data);

/** A picture of a stored message; it arrives before or after the message itself. */
export function receiveHistoryImage(view, event) {
  if (!isHistoryImage(event)) return;
  const message = view.renderedUserMessages.get(event.entryId);
  const images = view.historyImages.get(event.entryId) || message?.images || [];
  images[event.imageIndex] = { mediaType: event.mediaType, data: event.data };
  view.historyImages.set(event.entryId, images);
  if (!message) return;
  message.images = images;
  message.node.querySelector(".msg-images")?.remove();
  addMessageImages(message.node.querySelector(".bubble"), images, message.expectedCount);
  view.historyImages.delete(event.entryId);
}

// ── Group chat ─────────────────────────────────────────────────────────────
function parseAuthorHeader(text) {
  const messages = [];
  let author = null,
    body = [];
  const flush = () => {
    if (body.length) messages.push({ author, text: body.join("\n") });
    body = [];
  };
  for (const line of String(text || "").split("\n")) {
    const match = /^\[\[from: ([^\]\r\n]{1,80}?)(?: \| role: ([^\]\r\n]{1,80}?))?\]\]$/.exec(line);
    if (match) {
      flush();
      author = { name: match[1], role: match[2] || "" };
    } else body.push(line);
  }
  flush();
  return messages.length ? messages : [{ author: null, text: String(text || "") }];
}

/** A joined agent with its own working folder also shows where it works. */
export const ownAgentFolder = (agent, mainCwd) => (agent?.cwd && folderKey(agent.cwd) !== folderKey(mainCwd || "") ? agent.cwd : "");
/** The agent's model and effort, for its join notice, e.g. "gpt-6-luna · high". */
export function noticeDetail(agent, mainCwd) {
  const folder = ownAgentFolder(agent, mainCwd);
  return [agent?.model, agent?.effort, folder ? t("profiles.worksIn", { folder: folderName(folder) }) : ""].filter(Boolean).join(" · ");
}

const authorLabel = (author) => [author.name, author.roleTitle || author.role].filter(Boolean).join(" · ");
/** Who has written a message: the icon of the engine, the name and the role. */
export function authorLine(author, provider = "", tag = "div") {
  const line = element(tag, "author");
  line.dataset.authorName = author.name;
  line.append(engineIcon(state.descriptions.get(provider), { live: true }), element("span", "", authorLabel(author)));
  return line;
}
/** The engines of the authors are known only when the group index has come. */
export function renderAuthorIcons(view = current) {
  for (const line of view?.messages.querySelectorAll(".author[data-author-name]") || []) {
    const name = line.dataset.authorName;
    const participant = groupOf(view.readOnlyParticipant?.mainSessionId || view.id)?.participants.find((item) => item.name === name);
    const provider = name === "Master" ? view.provider : participant?.provider;
    if (provider) line.firstElementChild.replaceWith(engineIcon(state.descriptions.get(provider), { live: true }));
  }
}

export async function removeParticipant(view, participant) {
  const isSure = await ask({
    title: t("group.removeTitle"),
    text: t("group.removeConfirm", { name: participant.name }),
    action: t("group.remove"),
    danger: true,
  });
  if (!isSure) return;
  await channelSend(view.channel, { type: "group", action: "remove", participantId: participant.id });
  await refreshSessions();
}
/** In the main chat a joined agent's name opens a menu to remove it. The participant is looked up when the menu
 *  opens, so history drawn before the chat connected works once it is live. */
function authorMenuButton(view, author, provider) {
  const button = authorLine(author, provider, "button");
  button.type = "button";
  new Menu({
    button,
    label: author.name,
    items: () => {
      const participant = view.groupParticipants.find((item) => item.name === author.name);
      const reason = !participant ? t("group.participantLeft") : !view.channel ? t("group.openMainToRemove") : "";
      return [
        { label: reason, disabled: true, hidden: !reason },
        {
          label: t("group.removeFromChat"),
          danger: true,
          disabled: Boolean(reason),
          onClick: () => act(() => removeParticipant(view, participant)),
        },
      ];
    },
  });
  return button;
}

export const USER_AUTHOR = { name: "user", role: "", kind: "user" };
/** A message of the shared timeline. `notice`: an agent has joined or left. */
export function addGroupMessage(view, text, author, options = {}) {
  if (author.kind === "user") {
    const shown = String(text || "")
      .split("\n")
      .map((line) => (line.startsWith("\\[[from:") ? line.slice(1) : line))
      .join("\n");
    return addUserMessage(view, shown, {
      images: options.images,
      expectedCount: options.imageCount,
      forceScroll: options.forceScroll === true,
    });
  }
  const node = element("div", `msg agent group${options.notice ? " notice" : ""}`);
  if (author.profileId) {
    node.dataset.agentProfile = author.profileId;
    setAgentColor(node, state.profiles.find((profile) => profile.id === author.profileId)?.color);
  }
  const provider = author.provider || author.engine || "";
  const hasMenu = !view.readOnlyParticipant && author.name && author.name !== "Master";
  node.append(hasMenu ? authorMenuButton(view, author, provider) : authorLine(author, provider));
  if (options.notice) {
    node.append(element("div", "", text));
    if (options.detail) node.append(element("div", "muted", options.detail));
    if (options.summary) {
      const body = element("div", "disclosure-text", [options.summary, options.reminder].filter(Boolean).join("\n\n"));
      node.append(disclosure("", { label: t("group.summaryDisclosure"), body }).root);
    }
  } else {
    addActions(node, { text, viewer: addMarkdown(view, node, text) });
  }
  return appendMessage(view, node, options.forceScroll === true);
}

/** The colours of the profiles: red, orange, … are names of CSS classes of variables in app.css. */
export const setAgentColor = (node, color) => {
  node.dataset.agentColor = color || "none";
};
export function renderAgentColors() {
  for (const view of views) {
    for (const node of view.messages.querySelectorAll("[data-agent-profile]")) {
      setAgentColor(node, state.profiles.find((profile) => profile.id === node.dataset.agentProfile)?.color);
    }
  }
}

// ── Lines between the messages: tool calls, thinking, notices ──────────────
/** Tool inputs arrive as a bounded JSON summary string; shows its fields as "key: value" lines. */
export function describeInput(input) {
  const raw = typeof input === "string" ? input : input?.summary;
  try {
    return Object.entries(JSON.parse(raw))
      .filter(([key]) => key !== "kind")
      .map(([key, value]) => `${key}: ${value}`)
      .join("\n");
  } catch {
    return raw || "";
  }
}

// A run of tool calls between messages is one "Tool calls: N" line, which lists them when it is opened. While it is the
// newest item, other lines (thinking, notices) join it, so that they don't split the run.
function openToolGroup(view) {
  const last = view.messages.lastElementChild;
  return last?.classList.contains("tool-group") ? last : null;
}
function addToolGroup(view) {
  const { root } = disclosure("tool-group", { body: element("div", "tool-list") });
  return appendMessage(view, root);
}
function updateToolGroup(group) {
  if (!group) return;
  const calls = group.querySelectorAll(":scope > .tool-list > .tool");
  const failed = [...calls].filter((call) => call.dataset.result === "failed").length;
  group.querySelector(":scope > summary > .label").textContent = t("toolCalls", { count: calls.length });
  group.querySelector(":scope > summary > .status").textContent = failed ? t("toolsFailed", { count: failed }) : "";
  group.dataset.result = failed ? "failed" : "";
}

/** One line with a text below it. `group`: the run of tool calls it belongs to; null: a line of its own. */
export function addActivity(view, { label, detail = "", text = "", className = "", group = openToolGroup(view) }) {
  const { root } = disclosure(`activity ${className}`, { label, detail, body: element("pre", "", text) });
  if (!group) return appendMessage(view, root);
  return keepAtEnd(view, () => {
    group.querySelector(":scope > .tool-list").append(root);
    return root;
  });
}
export function addToolCall(view, name, input, callId) {
  const text = describeInput(input);
  const group = openToolGroup(view) || addToolGroup(view);
  const node = addActivity(view, { label: name, detail: text.split("\n")[0], text, className: "tool", group });
  updateToolGroup(group);
  if (callId) {
    view.tools.set(callId, node);
    node.dataset.callId = callId;
  }
  return node;
}
/** tool_progress also arrives as a good result, so a call has one sign, and the last result counts. */
export function setToolResult(view, { callId, ok, summary }) {
  const node = view.tools.get(callId);
  const hasFailed = ok === false;
  if (!node) {
    if (hasFailed) addActivity(view, { label: t("tool"), detail: t("error"), text: summary || "" }).dataset.result = "failed";
    return;
  }
  node.dataset.result = hasFailed ? "failed" : "done";
  node.querySelector("summary .status").replaceChildren(icon(hasFailed ? "close" : "check"));
  updateToolGroup(node.closest(".tool-group"));
  if (hasFailed && summary) node.querySelector("pre").append(`\n${summary}`);
}

/** The voice assistant's instructions, which the page has put before a message: shown, but apart from it. */
export function addInstructionDisclosure(view, text) {
  const parsed = splitAgentChatInstructions(text);
  if (!parsed.block) return null;
  const label = t(parsed.instructions === "removed" ? "wake.instructionsRemoved" : "wake.instructionsAdded");
  return addActivity(view, { label, text: parsed.block, group: null });
}
/** A finished background task has a line of its own and doesn't join a run of tool calls, as in the terminal. */
export const addTaskNotice = (view, summary, detail) =>
  addActivity(view, { label: t("task"), detail: summary, text: detail || summary, className: "task", group: null });
export const addThinking = (view, text = "") => addActivity(view, { label: t("thinking"), text, className: "thinking" });
export const addDivider = (view, text, className = "") => appendMessage(view, element("div", `divider ${className}`.trim(), text));

export function addCompacted(view, event = {}) {
  const hasTokens = Number.isFinite(event.preTokens) && Number.isFinite(event.postTokens);
  const tokens = hasTokens && { before: formatTokens(event.preTokens), after: formatTokens(event.postTokens) };
  addDivider(view, tokens ? t("compactedTokens", tokens) : t("compacted"), "compacted");
}
/** The summary that the session goes on from; closed, because it is long and rarely read. */
export function addCompactSummary(view, text) {
  if (!view.messages.lastElementChild?.classList.contains("compacted")) addCompacted(view);
  addActivity(view, { label: t("compactSummary"), text, group: null });
}

// ── While the agent works ──────────────────────────────────────────────────
// One line for all chats, placed after the messages of the shown view, so that it never counts as the last message:
// tool calls join the run before them.
const working = element("div", "working");
const cancel = textButton(
  t("cancel"),
  () => {
    if (!current?.channel || !current.busy) return;
    cancel.disabled = true;
    void channelSend(current.channel, { type: "interrupt" });
  },
  { size: "small", name: "cancel-turn" },
);
const workingText = element("span", "", t("working"));
workingText.setAttribute("role", "status");
working.append(spinner(), workingText, cancel);

export function updateWorking() {
  const view = current;
  if (!view || view.selectedAgentId || view.readOnlyParticipant || !view.busy || !view.channel) {
    working.remove();
    cancel.disabled = false;
    return;
  }
  // The agent waits for an answer of the user: there is nothing going on, but the turn can be cancelled.
  working.classList.toggle("waiting", view.approvals.size > 0);
  if (working.previousElementSibling === view.messages) return;
  const stick = nearBottom();
  view.messages.after(working);
  scrollToEnd(stick);
}

// ── An answer that is arriving ─────────────────────────────────────────────
export function addStreamText(view, piece) {
  view.stream ||= { node: addAgentMessage(view, ""), text: "", timer: 0 };
  const { stream } = view;
  stream.text += piece;
  stream.timer ||= setTimeout(() => {
    stream.timer = 0;
    drawStream(view, stream);
  }, STREAM_DRAW_MS);
}
function drawStream(view, stream) {
  keepAtEnd(view, () => view.viewers.get(stream.node)?.update({ text: stream.text }));
  sources.get(stream.node).text = stream.text;
}
export function endStream(view) {
  const { stream } = view;
  if (!stream) return;
  clearTimeout(stream.timer);
  view.stream = null;
  if (stream.text.trim()) drawStream(view, stream);
  else removeMessage(view, stream.node);
}
/** The engine begins its reply anew: what has arrived is dropped. */
export function dropStream(view) {
  if (!view.stream) return;
  clearTimeout(view.stream.timer);
  removeMessage(view, view.stream.node);
  view.stream = null;
}

// ── Stored entries ─────────────────────────────────────────────────────────
export const appendEntries = (view, entries) => keepAtEnd(view, () => addEntries(view, entries || []));
function addEntries(view, entries) {
  for (const rawEntry of entries) {
    const { imageCount = 0, ...storedEntry } = rawEntry;
    const attachments = imageCount ? { attachments: Array.from({ length: imageCount }, () => ({ type: "image" })) } : {};
    view.transcriptEntries.push({ ...storedEntry, ...attachments });
    if (rawEntry.role === "user") addInstructionDisclosure(view, rawEntry.text);
    const entry = rawEntry.role === "user" ? { ...rawEntry, text: stripAgentChatInstructions(rawEntry.text) } : rawEntry;
    addEntry(view, entry, imageCount, entry.truncated ? ` ${t("truncated")}` : "");
  }
}
function addEntry(view, entry, imageCount, suffix) {
  switch (entry.role) {
    case "user":
    case "agent":
      for (const segment of parseAuthorHeader(entry.text || "")) addSegment(view, entry, segment, imageCount, suffix);
      break;
    case "tool":
      addToolCall(view, entry.name, entry.input, entry.callId);
      break;
    case "command":
      addCommandMessage(view, entry.text, false);
      break;
    case "command-output":
      addCommandOutput(view, entry.text + suffix);
      break;
    case "compacted":
      addCompacted(view);
      break;
    case "compact":
      addCompactSummary(view, entry.text + suffix);
      break;
    case "task":
      addTaskNotice(view, entry.text, entry.detail);
      break;
    case "file-change":
      addActivity(view, { label: t("file"), detail: entry.text || entry.path || "", text: entry.text || entry.path || "" });
      break;
    case "reasoning":
      addThinking(view, entry.text);
      break;
  }
}
/** A part of a stored message. Posts reach the main agent as user turns, so the header, and not the role, says who wrote it. */
function addSegment(view, entry, segment, imageCount, suffix) {
  if (segment.text.trim() === GROUP_PASS) return;
  const images = view.historyImages.get(entry.id) || [];
  const imageOptions = { images, expectedCount: imageCount, imageCount };
  const forgetImages = () => {
    if (images.length) view.historyImages.delete(entry.id);
  };
  if (!segment.author) {
    if (entry.role === "user") {
      addUserMessage(view, segment.text + suffix, { ...imageOptions, id: entry.id, forceScroll: false });
      forgetImages();
    } else addAgentMessage(view, segment.text + suffix);
    const author = entry.role === "user" ? USER_AUTHOR : { name: "Master", role: "main", engine: view.provider, kind: "agent" };
    view.groupMessages.push({ author, text: segment.text });
    return;
  }
  const participant = groupOf(view.readOnlyParticipant?.mainSessionId || view.id)?.participants.find(
    (item) => item.name === segment.author.name,
  );
  const author = {
    ...segment.author,
    roleTitle: participant?.roleTitle || segment.author.role,
    profileId: participant?.profileId || "",
    provider: participant?.provider || (segment.author.name === "Master" ? view.provider : ""),
    kind: segment.author.name === "user" ? "user" : "agent",
  };
  // A join or leave notice is stored as "Agent X (Role) joined", then the role summary and, on the first join, the rules.
  const [firstLine, ...rest] = segment.text.split("\n");
  const notice = /^Agent .+ \(.+\) (joined|left)$/.exec(firstLine);
  if (notice) author.kind = "notice";
  view.groupMessages.push({ author, text: segment.text });
  if (notice) {
    const hasJoined = notice[1] === "joined";
    addGroupMessage(view, firstLine, author, {
      notice: true,
      summary: hasJoined ? rest.join("\n").trim() : "",
      detail: hasJoined ? noticeDetail(participant, view.cwd) : "",
    });
    return;
  }
  const node = addGroupMessage(view, segment.text + suffix, author, author.kind === "user" ? imageOptions : {});
  if (author.kind !== "user" || !entry.id) return;
  view.renderedUserMessages.set(entry.id, { node, images, expectedCount: imageCount });
  forgetImages();
}

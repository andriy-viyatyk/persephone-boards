// What a running session tells the page.
import { addApproval, expireApprovals, settleApproval } from "./approvals.js";
import { refreshCommands } from "./commands.js";
import { updateControls } from "./composer.js";
import { $ } from "./dom.js";
import { refreshDefaults, refreshDescription, renderChips } from "./engine.js";
import { updateFooter, updateFooterUsage } from "./footer.js";
import { restoreOutboundImages, restorePendingPrompt, sendPendingPrompt, settleFollowUp, settleFollowUps } from "./sending.js";
import { channelSend } from "./service.js";
import { expandFolder, refreshSessions, renderSessions } from "./session-list.js";
import { rememberSession, startAgentWatch } from "./sessions.js";
import { setViewError, setViewStatus } from "./status.js";
import { capabilities, current, stripAgentChatInstructions, viewKey, viewsByKey } from "./store.js";
import {
  addActivity,
  addAgentMessage,
  addCommandOutput,
  addCompactSummary,
  addCompacted,
  addDivider,
  addGroupMessage,
  addInstructionDisclosure,
  addStreamText,
  addTaskNotice,
  addThinking,
  addToolCall,
  dropStream,
  endStream,
  noticeDetail,
  renderAuthorIcons,
  setToolResult,
  updateWorking,
} from "./transcript.js";
import { wakeTurnEnded } from "./wake.js";

const now = () => new Date().toISOString();
const truncated = (event) => (event.truncated ? ` ${t("truncated")}` : "");
function renderAll(view) {
  renderAuthorIcons(view);
  updateControls();
  renderSessions();
}
function setReply(view, text) {
  view.turnReply = text;
  if (view.turnOutcome) view.turnOutcome.reply = text;
}
function endOutcome(view) {
  if (view.turnOutcome) Object.assign(view.turnOutcome, { done: true, reply: view.turnReply, error: view.turnError });
}

const handlers = {
  "session-started": (view, event) => {
    if (view.id) viewsByKey.delete(viewKey(view.id, view.provider));
    view.id = event.sessionId;
    view.provider = event.provider || view.provider || "";
    viewsByKey.set(viewKey(view.id, view.provider), view);
    if (!view.description) void refreshDefaults(view).catch(() => {});
    if (view === current) rememberSession();
    expandFolder(view.cwd); // the open session stays visible in the tree
    startAgentWatch(view);
    view.live = true;
    view.groupMain = true;
    setViewStatus(view);
    updateControls();
    renderSessions();
    void channelSend(view.channel, { type: "group", action: "list" });
    for (const resolve of view.liveWaiters.splice(0)) resolve(true);
    void refreshCommands(view);
    if (!view.groupLoading) sendPendingPrompt(view);
  },
  "control-result": (view, event) => {
    const pending = view.controls.get(event.id);
    if (!pending) return;
    view.controls.delete(event.id);
    clearTimeout(pending.timer);
    if (event.ok) pending.resolve(event);
    else pending.reject(new Error(event.message || t("error")));
  },
  "session-status": (view, event) => {
    view.footer = event;
    if (view !== current) return;
    updateFooter(event, view);
    renderChips();
    setViewStatus(view, event.compacting ? t("compacting") : "", Boolean(event.compacting));
  },

  // ── A turn ──
  "turn-started": (view, event) => {
    Object.assign(view, {
      turnStartedAt: now(),
      turnEndedAt: "",
      turnReply: "",
      replyAfterTool: false,
      turnError: "",
      wakePending: false,
      busy: true,
    });
    if (!view.turnOutcome || view.turnOutcome.done) view.turnOutcome = { done: false, reply: "", error: "" };
    settleFollowUp(view, event.id, "delivered");
    setViewStatus(view);
    updateWorking();
    updateControls();
    renderSessions();
  },
  "text-delta": (view, event) => {
    setReply(view, (view.replyAfterTool ? "" : view.turnReply) + (event.text || ""));
    view.replyAfterTool = false;
    view.thinkingNode = null;
    addStreamText(view, `${event.text || ""}${truncated(event)}`);
  },
  "stream-reset": (view) => {
    view.turnReply = "";
    dropStream(view);
  },
  text: (view, event) => {
    if (!event.text) return;
    view.replyAfterTool = false;
    setReply(view, event.text);
    if (event.synthetic && view.commandTurn) {
      addCommandOutput(view, event.text);
      return;
    }
    if (!view.stream?.text.includes(event.text) && event.text !== view.lastText) addAgentMessage(view, event.text + truncated(event));
    view.lastText = event.text;
  },
  "thinking-delta": (view, event) => {
    if (!event.text?.trim() && !view.thinkingNode) return;
    endStream(view);
    view.thinkingNode ||= addThinking(view);
    view.thinkingNode.querySelector("pre").append(event.text);
  },
  "tool-call": (view, event) => {
    view.replyAfterTool = true;
    view.transcriptEntries.push({ role: "tool", name: event.name, input: event.input, timestamp: now() });
    endStream(view);
    view.thinkingNode = null;
    addToolCall(view, event.name, event.input, event.callId);
  },
  "tool-result": setToolResult,
  task: (view, event) => {
    endStream(view);
    addTaskNotice(view, event.summary, event.detail);
  },
  "file-change": (view, event) => addActivity(view, { label: t("file"), detail: `${event.kind} — ${event.path}`, text: event.path }),
  notice: (view, event) =>
    addActivity(view, { label: t("notice"), detail: event.message.split("\n")[0], text: event.detail || event.message }),
  compacted: (view, event) => {
    view.transcriptEntries.push({ role: "compacted" });
    endStream(view);
    addCompacted(view, event);
  },
  "compact-summary": (view, event) => addCompactSummary(view, event.text),
  "turn-ended": (view, event) => {
    settleOutboundImages(view, event);
    view.turnEndedAt = now();
    if (view.turnReply)
      view.transcriptEntries.push({ role: "agent", text: view.turnReply, startedAt: view.turnStartedAt, endedAt: view.turnEndedAt });
    const hasCompleted = !event.reason || event.reason === "completed";
    if (!hasCompleted) view.turnError ||= event.reason;
    endOutcome(view);
    settleFollowUps(view, event.reason === "interrupted" ? "cancelled" : "delivered");
    endStream(view);
    expireApprovals(view, { keepParticipant: true });
    Object.assign(view, { busy: false, lastText: "", thinkingNode: null, commandTurn: false });
    wakeTurnEnded(view);
    updateWorking();
    // A session that finished while another one is shown is marked in the sidebar until you open it.
    if (view !== current) view.unread = true;
    setViewStatus(view);
    updateControls();
    if (event.usage) {
      if (capabilities(view).costUsage && Number.isFinite(event.usage.costUsd)) view.sessionCost += event.usage.costUsd;
      view.usage = event.usage;
      if (view === current) updateFooterUsage(view.usage, view.sessionCost, view);
    }
    if (!hasCompleted) addDivider(view, event.reason);
    renderSessions();
    void refreshSessions();
    void refreshDescription();
  },
  "user-input": (view, event) => {
    // Once the agent has a follow-up, its next words answer it: they begin a new message below it.
    if (settleFollowUp(view, event.id, event.state) && event.state === "delivered") {
      endStream(view);
      view.lastText = "";
    }
  },

  // ── Questions ──
  "approval-request": (view, event) => {
    endStream(view);
    view.thinkingNode = null;
    addApproval(view, event);
  },
  "approval-resolved": (view, event) => settleApproval(view, event.requestId, t(`approval.${event.outcome || "denied"}`)),

  // ── Group chat ──
  "group-data": (view, event) => {
    Object.assign(view, {
      groupMain: true,
      groupLoading: false,
      groupProfiles: event.profiles || [],
      groupMode: Boolean(event.groupMode),
      groupParticipants: event.participants || [],
    });
    renderAll(view);
    for (const resolve of (view.groupDataWaiters || []).splice(0)) resolve();
    void refreshSessions();
    sendPendingPrompt(view);
  },
  "group-participant-added": (view, { participant }) => {
    view.groupMode = true;
    if (participant && !view.groupParticipants.some((item) => item.id === participant.id)) view.groupParticipants.push(participant);
    renderAll(view);
    void refreshSessions();
  },
  "group-visible-message": addVisibleMessage,
  "group-queue-settled": (view, event) => {
    for (const id of event.ids || []) {
      if (event.state === "failed") restoreOutboundImages(view, id);
      else view.outboundImages.delete(id);
      view.renderedUserMessages.delete(id);
    }
  },
  "group-participant-error": (view) => setViewError(view, t("group.error.resume")),
  "group-error": (view, event) => {
    view.groupLoading = false;
    if (event.id) restoreOutboundImages(view, event.id);
    // The service's reason is plain text (bounded, no secrets); it is what tells the user what to change.
    setViewError(
      view,
      event.code === "unsupported-operation"
        ? t("images.unsupportedProvider")
        : [t("group.error.operation"), event.message].filter(Boolean).join(" "),
    );
    sendPendingPrompt(view);
  },

  error: (view, event) => {
    view.turnError = `${event.code}: ${event.message}`;
    for (const id of view.groupMode ? [event.id].filter(Boolean) : [...view.outboundImages.keys()]) restoreOutboundImages(view, id);
    restorePendingPrompt(view);
    if (view.wakePending) {
      endOutcome(view);
      Object.assign(view, { wakePending: false, busy: false });
      wakeTurnEnded(view);
    }
    settleFollowUp(view, event.id, "cancelled");
    setViewError(view, event.code === "unsupported-operation" && event.id ? t("images.unsupportedProvider") : view.turnError);
    if (event.fatal) setViewStatus(view, t("error"));
    if (event.code === "provider-setup-required") $("#consent").hidden = false;
  },
};

export function handleEvent(view, event) {
  if (Object.hasOwn(handlers, event.type)) handlers[event.type](view, event);
}

/** Images that were sent stay with the page until the turn has ended, so that an error can give them back. */
function settleOutboundImages(view, event) {
  const hasFailed = event.reason === "error";
  if (!view.groupMode) {
    if (hasFailed) for (const id of [...view.outboundImages.keys()]) restoreOutboundImages(view, id);
    else {
      view.outboundImages.clear();
      view.renderedUserMessages.clear();
    }
  } else if (event.id) {
    if (hasFailed) restoreOutboundImages(view, event.id);
    else {
      view.outboundImages.delete(event.id);
      view.renderedUserMessages.delete(event.id);
    }
  }
}

function addVisibleMessage(view, event) {
  const author = event.author || { name: "user", roleTitle: "", kind: "user" };
  const isUser = author.kind === "user",
    hasJoined = event.noticeAction === "joined";
  if (event.noticeAction === "left") {
    view.groupParticipants = view.groupParticipants.filter((item) => item.name !== author.name);
    renderAll(view);
  }
  if (!event.noticeAction && isUser) addInstructionDisclosure(view, event.text);
  if (event.messageId && view.renderedUserMessages.has(event.messageId)) return;
  view.groupMessages.push({ author, text: event.timelineText || event.text || "" });
  const text = event.noticeAction
    ? t(`group.${event.noticeAction}`, { name: author.name, role: author.roleTitle || author.role })
    : isUser
      ? stripAgentChatInstructions(event.text)
      : event.text || "";
  addGroupMessage(view, text, author, {
    notice: author.kind === "notice",
    summary: hasJoined ? event.author?.summary || "" : "",
    reminder: event.reminder,
    detail: hasJoined ? noticeDetail(author, view.cwd) : "",
    imageCount: event.imageCount || 0,
  });
}

// Sending a message: to the running session, as a follow-up into the running turn, or to the whole group.
// What can't be sent goes back into the message box.
import { promptText, setPrompt } from "./composer.js";
import { imagePayload, renderAttachments } from "./images.js";
import { channelSend } from "./service.js";
import { setViewError } from "./status.js";
import { current } from "./store.js";
import { USER_AUTHOR, addCommandMessage, addGroupMessage, addInstructionDisclosure, addUserMessage, removeMessage } from "./transcript.js";
import { wakePrompt } from "./wake.js";

// ── Giving back what was not sent ──────────────────────────────────────────
/** Puts a text and its images before what stands in the message box, or in the draft of a view that isn't shown. */
function restoreDraft(view, text, images = []) {
  const draft = view === current ? promptText() : view.draft;
  const restored = text && draft.trim() ? `${text}\n\n${draft}` : text || draft;
  view.imageDraft = [...images.filter((image) => !view.imageDraft.some((other) => other.id === image.id)), ...view.imageDraft];
  if (view !== current) {
    view.draft = restored;
    return;
  }
  if (restored !== draft) setPrompt(restored);
  renderAttachments();
}
/** A message that waits for the session to start. */
export function restorePendingPrompt(view) {
  const pending = view?.pendingPrompt;
  if (!pending) return;
  view.pendingPrompt = null;
  restoreDraft(view, pending.text, pending.attachments);
}
export function sendPendingPrompt(view) {
  const pending = view.pendingPrompt;
  if (!pending) return;
  view.pendingPrompt = null;
  void sendPrompt(view, pending.text, pending.attachments);
}
function forgetEntry(view, entry) {
  const index = view.transcriptEntries.indexOf(entry);
  if (index >= 0) view.transcriptEntries.splice(index, 1);
}
/** A message with images that the engine has refused. */
export function restoreOutboundImages(view, id) {
  const pending = view?.outboundImages.get(id);
  if (!pending) return;
  view.outboundImages.delete(id);
  view.steers.delete(id);
  view.renderedUserMessages.delete(id);
  removeMessage(view, pending.node);
  forgetEntry(view, pending.entry);
  restoreDraft(view, pending.text, pending.attachments);
}

// ── Sending ────────────────────────────────────────────────────────────────
const attachmentsOf = (attachments) => (attachments.length ? { attachments: imagePayload(attachments) } : {});
const entryOf = (text, attachments) => ({
  role: "user",
  text,
  timestamp: new Date().toISOString(),
  ...(attachments.length ? { attachments: attachments.map(() => ({ type: "image" })) } : {}),
});

/** One message after the other: the next one waits until this one has gone out. */
export async function sendPrompt(view, text, attachments = []) {
  const prior = view.promptTask || Promise.resolve();
  const task = prior.catch(() => {}).then(() => sendPromptNow(view, text, attachments));
  view.promptTask = task;
  try {
    return await task;
  } finally {
    if (view.promptTask === task) view.promptTask = null;
  }
}
async function sendPromptNow(view, text, attachments) {
  const isCommand = text.startsWith("/");
  const id = crypto.randomUUID();
  let instructions = null,
    message = null,
    entry = null;
  try {
    let wireText = await wakePrompt(view, text);
    // Group transitions must wait for the active turn; a direct send cannot use the group queue.
    while (view.groupMode && view.busy && wireText !== text && view.channel) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      wireText = await wakePrompt(view, text);
    }
    if (!view.channel) throw new Error(t("noLiveSession"));
    if (view.busy && !view.groupMode && !wireText.startsWith("/")) {
      await sendFollowUp(view, text, wireText, attachments);
      return;
    }
    view.commandTurn = isCommand;
    instructions = addInstructionDisclosure(view, wireText);
    if (isCommand) message = addCommandMessage(view, text);
    else if (view.groupMode) {
      view.groupMessages.push({ author: USER_AUTHOR, text });
      message = addGroupMessage(view, text, USER_AUTHOR, { images: attachments, imageCount: attachments.length, forceScroll: true });
      view.renderedUserMessages.set(id, { node: message, images: attachments, expectedCount: attachments.length });
    } else message = addUserMessage(view, text, { images: attachments, id });
    entry = entryOf(wireText, attachments);
    view.transcriptEntries.push(entry);
    if (attachments.length) view.outboundImages.set(id, { text, attachments, node: message, entry });
    // A group broadcast is delivered to joined agents too. New instructions must go only to the main session.
    const isBroadcast = !isCommand && view.groupMode && wireText === text;
    await channelSend(view.channel, {
      ...(isBroadcast ? { type: "group", action: "user-message" } : { type: "send" }),
      id,
      text: wireText,
      ...attachmentsOf(attachments),
    });
  } catch (error) {
    instructions?.remove();
    removeMessage(view, message);
    view.renderedUserMessages.delete(id);
    view.outboundImages.delete(id);
    forgetEntry(view, entry);
    restoreDraft(view, text, attachments);
    setViewError(view, error.message);
  }
}

// ── Follow-ups: messages sent while the agent works. They are recorded when queued, and removed if the engine cancels them.
async function sendFollowUp(view, text, wireText, attachments) {
  const id = crypto.randomUUID();
  const instructions = addInstructionDisclosure(view, wireText);
  const node = addUserMessage(view, text, { images: attachments, className: "queued" });
  node.title = t("followUpQueued");
  const entry = entryOf(wireText, attachments);
  view.steers.set(id, { node, text, attachments, entry, instructions });
  if (attachments.length) view.outboundImages.set(id, { text, attachments, node, entry });
  try {
    await channelSend(view.channel, { type: "send", id, text: wireText, steer: true, ...attachmentsOf(attachments) });
    view.transcriptEntries.push(entry);
  } catch (error) {
    settleFollowUp(view, id, "cancelled");
    setViewError(view, error.message);
  }
}
/** Returns whether there is such a follow-up. */
export function settleFollowUp(view, id, state) {
  const steer = view.steers.get(id);
  if (!steer) return false;
  if (state === "queued" || state === "next-turn") return true;
  view.steers.delete(id);
  if (state !== "cancelled") {
    steer.node.classList.remove("queued");
    steer.node.removeAttribute("title");
    return true;
  }
  view.outboundImages.delete(id);
  removeMessage(view, steer.node);
  steer.instructions?.remove();
  forgetEntry(view, steer.entry);
  restoreDraft(view, steer.text, steer.attachments);
  return true;
}
export function settleFollowUps(view, state) {
  for (const id of [...view.steers.keys()]) settleFollowUp(view, id, state);
}

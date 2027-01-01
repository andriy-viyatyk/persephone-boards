// The message box with the microphone and the Send button in it, and the row of choices below it.
import { Textarea } from "../lib/ui-kit/core.js";
import { $ } from "./dom.js";
import { boardCommandFor, commandMenuKey, hideCommandMenu, updateCommandMenu } from "./commands.js";
import { renderChips } from "./engine.js";
import { updateToolbar } from "./footer.js";
import { pasteImages, renderAttachments } from "./images.js";
import { sendPrompt } from "./sending.js";
import { canConnect, connect, connectSession } from "./sessions.js";
import { setViewError, setViewStatus } from "./status.js";
import { capabilities, current } from "./store.js";
import { renderVoice } from "./voice.js";

const PROMPT_MAX_ROWS = 12;
const promptBox = new Textarea({
  label: t("prompt"),
  placeholder: t("prompt"),
  maxRows: PROMPT_MAX_ROWS,
  onChange: () => {
    updateCommandMenu();
    updateControls();
  },
});
/** The element in which the user types, for its place, its keys, and the menu above it. */
export const prompt = promptBox.root;
/** The box around the text and its buttons: the menu of commands is above it and as wide. */
export const composerBox = $("#composer-box");
$("#prompt").append(promptBox.mount());

export const promptText = () => promptBox.value;
export const focusPrompt = () => promptBox.focus();
/** Writes a text, with the caret behind it. */
export function setPrompt(text, { focus = true, caret = text.length } = {}) {
  promptBox.update({ value: text });
  hideCommandMenu();
  updateControls();
  if (focus) setCaret(caret);
}
const clearPrompt = () => setPrompt("", { focus: false });

// The kit's Textarea has nothing for the caret. Its root is the editable element, so the page's selection is used.
export function caretOffset() {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !prompt.contains(selection.anchorNode)) return promptText().length;
  const range = document.createRange();
  range.selectNodeContents(prompt);
  range.setEnd(selection.anchorNode, selection.anchorOffset);
  return range.toString().length;
}
function setCaret(offset) {
  const walker = document.createTreeWalker(prompt, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  range.selectNodeContents(prompt);
  range.collapse(false);
  let remaining = Math.max(0, offset);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (remaining <= node.length) {
      range.setStart(node, remaining);
      range.collapse(true);
      break;
    }
    remaining -= node.length;
  }
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  prompt.focus();
}

/** A transcript that is only read: of a subagent, or of an agent in a group chat. */
export function showReadOnly(isReadOnly) {
  $("#readonly-hint").hidden = !isReadOnly;
  for (const part of ["#prompt", "#composer-end", "#composer-tools"]) $(part).hidden = isReadOnly;
  if (isReadOnly) hideCommandMenu();
}

const hasImages = (view) => Boolean(view?.imageDraft.length || view?.pendingPrompt?.attachments?.length || view?.imageJobs);
/** While the agent works, a message can join its turn only when the engine or the group chat allows it; a command never. */
const mustWait = (view, isCommand) => view.busy && (isCommand || !(view.groupMode || capabilities(view).steer));

export function updateControls() {
  const view = current;
  if (!view) return;
  $("#intro").hidden = Boolean(view.id || view.channel);
  const text = promptText().trim(),
    isCommand = text.startsWith("/");
  const hasConflict = isCommand && view.imageDraft.length > 0;
  const send = $("#send");
  send.textContent = t(canConnect(view) && !text && !hasImages(view) ? "connect" : "send");
  send.disabled = Boolean(view.readOnlyParticipant || view.imageJobs || view.pendingPrompt || hasConflict || mustWait(view, isCommand));
  send.title = hasConflict ? t("images.commandConflict") : "";
  if (hasConflict) setViewStatus(view, t("images.commandConflict"));
  else if (view.statusText === t("images.commandConflict")) setViewStatus(view);
  renderVoice();
  renderAttachments();
  updateToolbar();
  renderChips();
}

export async function submit() {
  const view = current;
  const text = promptText().trim(),
    images = [...view.imageDraft];
  hideCommandMenu();
  const boardCommand = text && !images.length && boardCommandFor(text);
  if (boardCommand) {
    clearPrompt();
    await boardCommand();
    return;
  }
  if (images.length && text.startsWith("/")) {
    setViewError(view, t("images.commandConflict"));
    return;
  }
  if (!text && !images.length) {
    if (canConnect(view) && !view.connectTask) await connectSession(view);
    return;
  }
  if (view.imageJobs || view.pendingPrompt || mustWait(view, text.startsWith("/"))) return;
  view.imageDraft = [];
  clearPrompt();
  if (view.channel) {
    await sendPrompt(view, text, images);
    return;
  }
  // Not running yet: start a new session from the form, or resume the shown one, then send.
  view.pendingPrompt = { text, attachments: images };
  updateControls();
  const restore = () => {
    if (!view.pendingPrompt) return;
    view.pendingPrompt = null;
    view.imageDraft = [...images, ...view.imageDraft];
    if (view !== current) view.draft ||= text;
    else if (!promptText()) setPrompt(text);
    else updateControls();
  };
  try {
    if (!(await connect(view))) {
      restore();
      setViewStatus(view);
    }
  } catch (error) {
    restore();
    setViewError(view, error.message);
    setViewStatus(view, t("error"));
  }
}
const submitNow = () => void submit().catch((error) => setViewError(current, error.message));
$("#send").addEventListener("click", submitNow);

prompt.addEventListener("keydown", (event) => {
  if (commandMenuKey(event)) return;
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
    event.preventDefault();
    submitNow();
  }
});
prompt.addEventListener("blur", () => hideCommandMenu());
prompt.addEventListener("paste", (event) => pasteImages(event));

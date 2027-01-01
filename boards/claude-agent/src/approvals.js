// Cards in the chat that wait for an answer: a tool that auto mode could not decide about, a plan to approve, and the
// questions of an agent. A card stays with the answer given; one left open when the turn ends no longer applies.
import { element, textButton } from "./dom.js";
import { modeDescriptor, modeDescriptors, viewMode } from "./engine.js";
import { channelSend } from "./service.js";
import { renderSessions } from "./session-list.js";
import { setViewError } from "./status.js";
import { addMarkdown, appendMessage, authorLine, describeInput, updateWorking } from "./transcript.js";
import { current } from "./store.js";

const controlsOf = (card) => card.querySelectorAll("button, input");
const setDisabled = (card, disabled) => {
  for (const control of controlsOf(card)) control.disabled = disabled;
};
/** Takes the buttons away and says what was answered. */
function close(view, requestId, outcome) {
  const card = view.approvals.get(requestId);
  if (!card) return;
  view.approvals.delete(requestId);
  setDisabled(card, true);
  card.classList.add("answered");
  card.querySelector(".buttons").replaceChildren(element("span", "muted", outcome));
}
export function settleApproval(view, requestId, outcome) {
  close(view, requestId, outcome);
  updateWorking();
}
export function expireApprovals(view, { keepParticipant = false } = {}) {
  for (const [requestId, card] of view.approvals) {
    // Joined agents' cards end through the service's approval-resolved event instead.
    if (!keepParticipant || !card.dataset.participant) close(view, requestId, t("approval.expired"));
  }
  updateWorking();
}

/** Sends the answer, and closes the card when the service has it. */
function answer(view, event, decision, extra, outcome) {
  const card = view.approvals.get(event.requestId);
  setDisabled(card, true);
  const message = event.participantApproval
    ? { type: "group", action: "approval-response", requestId: event.requestId, decision }
    : { type: "approval-response", requestId: event.requestId, decision, ...extra };
  channelSend(view.channel, message)
    .then(() => settleApproval(view, event.requestId, outcome))
    .catch((error) => {
      setDisabled(card, false);
      setViewError(view, error.message);
    });
}
function show(view, event, card) {
  view.approvals.set(event.requestId, card);
  appendMessage(view, card, true);
  updateWorking();
  if (view !== current) {
    view.unread = true;
    renderSessions();
  }
}
function createCard(title) {
  const card = element("section", "card");
  card.append(element("h3", "card-title", title));
  return card;
}

export function addApproval(view, event) {
  if (event.kind === "question" && Array.isArray(event.questions)) {
    addQuestions(view, event);
    return;
  }
  const isPlan = event.kind === "plan" && Boolean(modeDescriptor(viewMode(view), view)?.planApproval);
  const card = createCard(isPlan ? t("plan.title") : t("approval.title", { tool: event.tool || t("tool") }));
  if (event.participantApproval && event.author) card.prepend(authorLine(event.author, event.author.provider));
  const body = element("div", "card-body");
  if (isPlan) addMarkdown(view, body, `${event.plan || ""}${event.truncated ? ` ${t("truncated")}` : ""}`);
  else body.append(element("pre", "", describeInput(event.detail || event.summary)));
  const buttons = element("div", "buttons");
  const add = (label, decision, extra, outcome, variant) =>
    buttons.append(textButton(label, () => answer(view, event, decision, extra, outcome), { variant, name: decision }));
  if (isPlan) {
    const continuationModes = modeDescriptors(view)
      .filter((mode) => !mode.planApproval)
      .reverse();
    continuationModes.forEach((mode, index) => {
      const name = { mode: t(mode.labelKey) };
      add(t("plan.approveMode", name), "allow", { mode: mode.id }, t("plan.approved", name), index ? undefined : "primary");
    });
    add(t("plan.keepPlanning"), "deny", {}, t("plan.rejected"));
  } else {
    add(t("approval.allow"), "allow", {}, t("approval.allowed"), "primary");
    add(t("approval.allowSession"), "allow-session", {}, t("approval.allowed"));
    add(t("approval.deny"), "deny", {}, t("approval.denied"));
  }
  // A joined agent's request waits on that agent's own turn, so the main session's turn end must not expire it.
  if (event.participantApproval) card.dataset.participant = "true";
  card.append(body, buttons);
  show(view, event, card);
}

// AskUserQuestion: radio buttons, or checkboxes when several answers may be given, and a text for another answer.
// Submit sends the chosen labels by the text of their question; Skip declines, and the agent goes on without answers.
function addQuestions(view, event) {
  const card = createCard(t("question.title"));
  const questions = event.questions.map((question, index) =>
    createQuestion(question, `question ${event.requestId} ${index}`, () => check()),
  );
  const submit = textButton(
    t("question.submit"),
    () => {
      const answers = Object.fromEntries(questions.map(({ text, value }) => [text, value()]));
      answer(view, event, "allow", { answers }, t("question.answered"));
    },
    { variant: "primary" },
  );
  const skip = textButton(t("question.skip"), () => answer(view, event, "deny", {}, t("question.skipped")));
  const buttons = element("div", "buttons");
  buttons.append(submit, skip);
  const check = () => {
    submit.disabled = questions.some(({ value }) => !value());
  };
  check();
  card.append(...questions.map(({ root }) => root), buttons);
  show(view, event, card);
}
function createQuestion(question, groupName, onChange) {
  const root = element("fieldset", "pk-choices question");
  const legend = element("legend", "");
  if (question.header) legend.append(element("span", "pk-tag", question.header), " ");
  legend.append(question.question);
  const options = (question.options || []).map((option) => {
    const label = element("label", "pk-choice"),
      text = element("span", "", option.label);
    const input = element("input", question.multiSelect ? "pk-checkbox" : "pk-radio");
    Object.assign(input, { type: question.multiSelect ? "checkbox" : "radio", name: groupName, value: option.label });
    if (option.description) text.append(element("span", "pk-field-hint", option.description));
    label.append(input, text);
    return { label, input };
  });
  const other = element("input", "pk-input");
  other.placeholder = t("question.other");
  other.setAttribute("aria-label", t("question.other"));
  // Of one answer: another text takes the place of what was chosen, and the other way round.
  root.addEventListener("input", (event) => {
    if (!question.multiSelect && event.target === other && other.value.trim()) for (const { input } of options) input.checked = false;
    if (!question.multiSelect && event.target !== other) other.value = "";
    onChange();
  });
  root.append(legend, ...options.map(({ label }) => label), other);
  const value = () =>
    [...options.filter(({ input }) => input.checked).map(({ input }) => input.value), other.value.trim()].filter(Boolean).join(", ");
  return { root, text: question.question, value };
}

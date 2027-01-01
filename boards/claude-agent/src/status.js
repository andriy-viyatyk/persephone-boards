// The header of the chat: what is shown, what is going on, and what went wrong.
import { $, element, spinner } from "./dom.js";
import { current } from "./store.js";

export function showError(message) {
  $("#error-text").textContent = message;
  $("#error").hidden = !message;
}
// Dismissing also clears the chat's stored error, so switching back to it does not bring the message back.
$("#error-close").addEventListener("click", () => {
  if (current) current.error = "";
  showError("");
});

/** What the session does now, such as "Loading history…"; empty while it is ready. */
export function setStatus(text = "", busy = false) {
  const node = $("#status");
  node.replaceChildren(...(busy && text ? [spinner()] : []), element("span", "", text));
  node.title = text;
  node.hidden = !text;
}
export function setViewStatus(view, text = "", busy = false) {
  view.statusText = text;
  view.statusBusy = busy;
  if (view === current) setStatus(text, busy);
}
export function setViewError(view, message) {
  view.error = message;
  if (view === current) showError(message);
}

export function renderTitle() {
  const agent = current?.selectedAgentId && current.agents.find((item) => item.id === current.selectedAgentId);
  const participant = current?.readOnlyParticipant;
  const title = agent
    ? agent.description
    : participant
      ? `${participant.name} · ${participant.roleTitle}`
      : current?.title || (current?.id || current?.channel ? current.id : t("newSession"));
  $("#chat-title").textContent = title;
}

// Tells Persephone whether the selected session's agent is working, so the page tab animates even while this
// page is hidden (Persephone 5.0.16+, bridge 1.45; older versions have no setWorking and show nothing).
let reportedWorking = false;
export function reportWorking() {
  const working = Boolean(current?.channel && current.busy);
  if (working === reportedWorking || typeof persephone.setWorking !== "function") return;
  reportedWorking = working;
  persephone.setWorking(working);
}

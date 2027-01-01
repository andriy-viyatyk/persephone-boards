// Connects the wake word controller (wake-assistant.js) to the page: which session it speaks to, what its state line
// says, and the instructions that the marked session gets with its next message.
import { $ } from "./dom.js";
import { showWakeMode } from "./footer.js";
import { onPrefChange, prefs, prefsRestored } from "./prefs.js";
import { sendPrompt } from "./sending.js";
import { renderSessions } from "./session-list.js";
import { loadHistory, resolveSession } from "./sessions.js";
import { setViewError } from "./status.js";
import { current, sessionFor, viewFor } from "./store.js";
import { wakeSettingsChanged } from "./wake-settings.js";
import { selectedVoiceProvider } from "./voice.js";

const marker = () => prefs.read("wake-session", null);
export function isWakeSession(item) {
  const marked = marker();
  return Boolean(item?.id && marked?.id === item.id && marked.provider === item.provider);
}

const assistant = window.createWakeAssistant({
  preferences: prefs,
  message: (key) => t(`wake.message.${key}`),
  lookupSession: (marked) => sessionFor(marked.id, marked.provider) || viewFor(marked.id, marked.provider),
  markedView: () => viewFor(marker()?.id, marker()?.provider),
  selectProvider: (providers) =>
    providers?.find((item) => item.version === 1 && item.provider === selectedVoiceProvider()) ||
    providers?.find((item) => item.version === 1),
  resolveSession: (marked) => resolveSession(marked),
  interruptSession: (view) => {
    if (!view.channel?.writable) throw new Error(t("wake.message.backpressure"));
    view.channel.send({ type: "interrupt" });
  },
  waitForIdle: async (view, timeout) => {
    const deadline = Date.now() + timeout;
    while (view.busy && view.channel && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    return Boolean(view.channel && !view.busy);
  },
  async send(view, person, text) {
    if (!view.channel || view.busy) throw new Error(t("wake.sessionBusy"));
    await sendUnseen(view, `[Speaker: ${person.replace(/[\r\n]+/g, " ").trim()}]\n${text}`);
  },
  render: showWakeState,
});

/** Sends to a view that may not be on the screen: an error is thrown, and its row in the sidebar becomes bold. */
export async function sendUnseen(view, text) {
  setViewError(view, "");
  view.wakePending = true;
  await sendPrompt(view, text);
  if (view.error) {
    view.wakePending = false;
    throw new Error(view.error);
  }
  if (view.wakePending) view.busy = true;
  if (view !== current) {
    view.unread = true;
    renderSessions();
  }
}

// ── The mode, and the marked session ───────────────────────────────────────
export const isWakeModeOn = () => prefs.read("wake-mode", false);
export const wakeLog = () => assistant.log();
export const wakeProvider = () => assistant.wakeProvider();
export const wakeTurnEnded = (view) => assistant.turnEnded(view);
/** Starts, stops, or begins anew with other settings, as the preference says. */
export const applyWakeMode = () => void assistant.setEnabled(isWakeModeOn());
export function setWakeMode(isOn) {
  prefs.write("wake-mode", isOn);
  applyWakeMode();
}
/** Marks a session for the wake word, or with null none. */
export function markWakeSession(item) {
  prefs.write("wake-session", item && { provider: item.provider, id: item.id });
  markerChanged();
}
function markerChanged() {
  assistant.cancelListeningRequest();
  renderSessions();
  assistant.refresh();
}
$("#wake-retry").addEventListener("click", applyWakeMode);
window.addEventListener("unload", () => assistant.dispose());
onPrefChange((name) => {
  if (name === "wake-mode") {
    showWakeMode(isWakeModeOn());
    applyWakeMode();
  }
  if (name === "wake-session") markerChanged();
  if (["wake-threshold", "wake-silence", "wake-device"].includes(name)) {
    wakeSettingsChanged();
    if (isWakeModeOn()) applyWakeMode();
  }
});

// ── Its state line ─────────────────────────────────────────────────────────
// The routine states belong to the marked session (its tag and folder already show where it is), so they are shown only
// while that session is open. Error and occupied still need the user's action, possibly before any session is marked,
// so they show on every session, and they are the only ones that are called out and offer Retry.
let wakeState = "off";
const needsUser = () => wakeState === "error" || wakeState === "occupied";
function showWakeState(state, detail, text) {
  wakeState = state;
  $("#wake-status-text").textContent = t(`wake.state.${state}`) + (detail ? `: ${detail}` : "");
  $("#wake-request-text").textContent = text || "";
  syncWakeStatus();
}
export function syncWakeStatus() {
  const bar = $("#wake-status");
  bar.hidden = !needsUser() && !isWakeSession(current);
  bar.dataset.tone = needsUser() ? "warning" : "";
  $("#wake-retry").hidden = !needsUser();
}

// ── Instructions for the marked session ────────────────────────────────────
const INSTRUCTIONS_MAX_BYTES = 32 * 1024;
let instructionsTask = null;
/** The shipped text and its version, kept for this page; a failed load can be tried again. */
function loadInstructions() {
  instructionsTask ||= (async () => {
    const response = await fetch("./wake-instructions.md");
    if (!response.ok) throw new Error(`Could not load wake-instructions.md (${response.status}).`);
    const text = await response.text(),
      bytes = new TextEncoder().encode(text);
    if (bytes.byteLength > INSTRUCTIONS_MAX_BYTES) throw new Error("wake-instructions.md exceeds 32 KiB.");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return {
      text,
      version: Array.from(digest, (byte) => byte.toString(16).padStart(2, "0"))
        .join("")
        .slice(0, 16),
    };
  })().catch((error) => {
    instructionsTask = null;
    throw error;
  });
  return instructionsTask;
}
/** What the session was told last; a compaction forgets it. */
function lastInstruction(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.role === "compacted") break;
    if (entry.role !== "user") continue;
    const matches = [
      ...String(entry.text || "").matchAll(
        /<agent-chat-instructions\s+(?:version="([0-9a-f]+)"|(revoked)="true")>[\s\S]*?<\/agent-chat-instructions>/g,
      ),
    ];
    const match = matches.at(-1);
    if (match) return match[2] ? { revoked: true } : { version: match[1] };
  }
  return null;
}
/** The message as it goes to the engine: with the instructions before it when they are new, or no longer apply. */
export async function wakePrompt(view, text) {
  await prefsRestored;
  if (view.readOnlyParticipant) return text;
  if (view.id && !view.historyLoaded && !(await loadHistory(view))) throw new Error(view.error || "Could not load session history.");
  let previous = lastInstruction(view.transcriptEntries);
  if (isWakeSession(view)) {
    const instructions = await loadInstructions();
    // The marker or transcript can change while the text loads.
    previous = lastInstruction(view.transcriptEntries);
    if (isWakeSession(view) && previous?.version !== instructions.version) {
      return `<agent-chat-instructions version="${instructions.version}">\nThese instructions apply from now on in this session and replace any earlier agent-chat-instructions.\n\n${instructions.text}\n</agent-chat-instructions>\n\n${text}`;
    }
  }
  if (!isWakeSession(view) && previous && !previous.revoked) {
    return `<agent-chat-instructions revoked="true">\nEarlier agent-chat-instructions no longer apply.\n</agent-chat-instructions>\n\n${text}`;
  }
  return text;
}

// Opens the page: the New session form at once, then the engines, the list, and the session that was open before.
import "./agent-model.js";
import "./find.js";
import { $, chooseFolder } from "./dom.js";
import { focusPrompt } from "./composer.js";
import { applyDescription, refreshDefaults, refreshDescription } from "./engine.js";
import { showWakeMode } from "./footer.js";
import { prefsRestored } from "./prefs.js";
import { refreshProfiles } from "./profiles.js";
import { renderSessions, watchSessionList } from "./session-list.js";
import { discovery } from "./service.js";
import { openStoredSession, showNewSession } from "./sessions.js";
import { showError } from "./status.js";
import { capabilities, current, isLive, sessionFor, state } from "./store.js";
import { applyWakeMode, isWakeModeOn } from "./wake.js";

$("#cwd-browse").addEventListener("click", async () => {
  const input = $("#cwd");
  try {
    const folder = await chooseFolder(t("cwd"), input.value.trim());
    if (!folder) return;
    input.value = folder;
    input.dispatchEvent(new Event("change"));
    focusPrompt();
  } catch (error) {
    showError(error.message);
  }
});

/** The engine of the session that was open before, which may not be the default one. */
async function restoreEngine(saved) {
  let description = state.descriptions.get(saved.provider);
  if (!description) {
    const { message } = await discovery({ type: "describe", provider: saved.provider, ...(saved.cwd ? { cwd: saved.cwd } : {}) });
    if (message?.type === "description") description = message;
  }
  if (!description) return;
  current.provider = saved.provider;
  applyDescription(description, current);
}
async function start() {
  // Preferences read while the board loaded came from an empty localStorage after a restart;
  // apply the restored ones before the session list and Wake mode start.
  await prefsRestored;
  showWakeMode(isWakeModeOn());
  const saved = (await persephone.state.get())?.session;
  await refreshDescription();
  if (saved?.provider) await restoreEngine(saved);
  const canRead = capabilities().sessionStore && state.setup?.ready;
  if (canRead) void watchSessionList().catch(() => {});
  // A session missing from the list (older than the listing) still resumes by id.
  if (canRead && saved?.id && saved.cwd && !current.id) {
    await openStoredSession(
      sessionFor(saved.id, saved.provider) || { id: saved.id, provider: saved.provider || "", cwd: saved.cwd, title: "" },
    );
  }
  applyWakeMode();
}

persephone.state.init({ session: null }, { restorableKeys: ["session"] });
showNewSession();
renderSessions();
void refreshProfiles().catch(() => {});
void start().catch((error) => showError(error.message));
// The board's default model and effort settings change what a view that is not running would use.
persephone.settings.onChange(({ id }) => {
  const isDefault = ["default-model", "default-effort", "codex-default-model", "codex-default-effort"].includes(id);
  if (isDefault && current && !isLive(current)) void refreshDefaults(current).catch(() => {});
});

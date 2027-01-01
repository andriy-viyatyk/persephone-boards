// The engines: what the service says about them, and the chips below the message box for engine, mode, model and effort.
import { attachChoices } from "./choice-menu.js";
import { openConfig } from "./config.js";
import { $, folderName, formatTokens } from "./dom.js";
import { percentTone } from "./footer.js";
import { showContextPanel } from "./panels.js";
import { refreshProfiles } from "./profiles.js";
import { sendPrompt } from "./sending.js";
import { channelSend, control, discovery } from "./service.js";
import { refreshSessions, renderSessions } from "./session-list.js";
import { connect, rememberSession } from "./sessions.js";
import { setViewError, showError } from "./status.js";
import { addDivider, ownAgentFolder } from "./transcript.js";
import { capabilities, current, engineName, groupOf, isLive, providerDescription, state } from "./store.js";

// ── Descriptions ───────────────────────────────────────────────────────────
export function applyDescription(message, view = null) {
  const provider = message.provider || "";
  state.descriptions.set(provider, message);
  if (Array.isArray(message.catalog)) {
    state.catalog = message.catalog;
    for (const item of state.catalog) if (item?.provider) state.descriptions.set(item.provider, item);
  }
  state.defaultProvider ||= provider;
  state.setup = message.setup || { required: false, ready: true };
  if (message.models?.length) state.models = message.models;
  if (view) Object.assign(view, { description: message, defaults: message.defaults || null });
  else {
    state.description = message;
    if (message.defaults) state.defaults = message.defaults;
  }
  renderChips();
}
export async function refreshDescription() {
  const { message } = await discovery({ type: "describe", ...(current?.provider ? { provider: current.provider } : {}) });
  const isDescription = message?.type === "description";
  if (isDescription) {
    applyDescription(message, current?.provider ? current : null);
    if (current && !current.id && !current.channel && !current.provider) {
      current.provider = state.defaultProvider;
      current.description = state.descriptions.get(current.provider) || message;
    }
  }
  const { providerSetup, sessionStore } = capabilities();
  $("#consent").hidden = !providerSetup || state.setup?.ready !== false;
  if (sessionStore && !state.sessions.length) await refreshSessions();
  // No session store, or no description at all: nothing more will load, so drop the spinner.
  else if (!state.sessionsLoaded && (!sessionStore || !isDescription)) {
    state.sessionsLoaded = true;
    renderSessions();
  }
}
/** Defaults depend on the folder (its project and local Claude settings), so a view not yet running asks for its own. */
export async function refreshDefaults(view) {
  const cwd = view.cwd || (view.id ? "" : $("#cwd").value.trim());
  const { message } = await discovery({ type: "describe", ...(view.provider ? { provider: view.provider } : {}), ...(cwd ? { cwd } : {}) });
  if (message?.type === "description") applyDescription(message, view);
}
$("#cwd").addEventListener("change", () => {
  if (current && !current.id) void refreshDefaults(current).catch(() => {});
});

/** The download of the Claude Agent SDK, after the user has agreed to it. */
async function installSdk() {
  $("#accept").disabled = true;
  const provider = current?.provider || state.defaultProvider;
  const channel = await persephone.service.openChannel({ type: "provider-setup", action: "install", ...(provider ? { provider } : {}) });
  channel.onMessage((message) => {
    if (message.type !== "provider-setup") return;
    $("#accept").disabled = false;
    if (message.ready === false) {
      showError(message.error || t("error"));
      return;
    }
    $("#consent").hidden = true;
    void refreshDescription();
  });
}
$("#accept").addEventListener(
  "click",
  () =>
    void installSdk().catch((error) => {
      $("#accept").disabled = false;
      showError(error.message);
    }),
);
$("#decline").addEventListener("click", () => {
  $("#consent").hidden = true;
});

// ── What a view uses: the model and effort picked for it, or else the defaults the service reports (the board settings,
// then Claude Code's own settings, then Opus at medium effort). A session the board runs reports what it uses.
const viewDefaults = (view) => view.defaults || providerDescription(view).defaults || state.defaults;
export const viewModel = (view) => (isLive(view) && view.footer?.model) || view.model || viewDefaults(view).model || "";
export const viewEffort = (view) => (isLive(view) && view.footer?.effort) || view.effort || viewDefaults(view).effort || "";
// Permission modes the page offers, as the terminal names them; a running session reports its own (which may be
// another one, such as "default" after a typed command). Every new chat starts in Auto; the last pick is not kept.
export const modeDescriptors = (view = current) => providerDescription(view).chatOptions?.permissionModes || [];
export const modeDescriptor = (id, view = current) => modeDescriptors(view).find((mode) => mode.id === id);
export const viewMode = (view) =>
  (isLive(view) && view.footer?.mode) || view.mode || viewDefaults(view).mode || modeDescriptors(view)[0]?.id || "";
/** Listed ids show their display names. */
const modelLabel = (id, models) => models.find((model) => model.id === id)?.label?.replace(/\s*\(CLI alias\)$/, "") || id || t("default");

// ── Chips ──────────────────────────────────────────────────────────────────
/** The text of a chip is its value; its name for a screen reader also says what it is. */
function showChip(id, titleKey, text, isShown) {
  const chip = $(id);
  chip.textContent = text;
  chip.setAttribute("aria-label", `${t(titleKey)}: ${text}`);
  chip.hidden = !isShown || !text;
}
export function renderChips() {
  const view = current;
  if (!view) return;
  const caps = capabilities(view),
    description = providerDescription(view),
    mode = viewMode(view);
  const modeKey = modeDescriptor(mode, view)?.labelKey;
  showChip("#engine-chip", "engine", engineName(description), !view.id && !view.channel && state.catalog.length > 1);
  showChip("#mode-chip", "mode", modeKey ? t(modeKey) : "", caps.permissionModes);
  showChip(
    "#model-chip",
    "model",
    (isLive(view) && view.footer?.modelLabel) || modelLabel(viewModel(view), description.models || state.models),
    caps.modelSelection,
  );
  showChip("#effort-chip", "effort", viewEffort(view) || t("defaultEffort"), caps.effortSelection);
  renderContextChip(view, caps);
  $("#group-invite").hidden = Boolean(view.selectedAgentId || view.readOnlyParticipant);
  $("#group-stop").hidden = !view.groupMain || !view.channel || view.groupLoading || !view.groupParticipants.length;
}
/** Context fill, from the session's last status; it is marked at 70% and 90%, like the limits in the footer. */
function renderContextChip(view, caps) {
  const { contextPercent, contextTokens, contextWindow } = view.footer || {};
  const value = Number.isFinite(contextPercent) ? `${contextPercent}%` : Number.isFinite(contextTokens) ? formatTokens(contextTokens) : "";
  showChip("#context-chip", "context", value && `${t("context")} ${value}`, caps.contextUsage);
  const chip = $("#context-chip");
  chip.dataset.tone = percentTone(contextPercent || 0);
  chip.title = contextWindow ? `${(contextTokens || 0).toLocaleString()} / ${contextWindow.toLocaleString()} ${t("tokens")}` : t("context");
}
$("#context-chip").addEventListener("click", () => void showContextPanel());

// ── Their choices ──────────────────────────────────────────────────────────
function changeEngine(view, description) {
  if (!view || view.id || view.channel) return;
  const defaults = description.defaults || {};
  Object.assign(view, { provider: description.provider, description, model: "", effort: "", mode: defaults.mode || "", defaults });
  rememberSession();
  renderChips();
  void refreshDefaults(view).catch(() => {});
}
attachChoices($("#engine-chip"), t("engine"), () => ({
  value: current.provider,
  choices: state.catalog.map((description) => ({
    value: description.provider,
    label: engineName(description),
    disabled: description.available === false,
    description: description.available === false ? t(description.unavailableReasonKey || "providerUnavailable") : "",
    run: () => changeEngine(current, description),
  })),
}));

// Unlike model and effort, the terminal switches modes in the middle of a turn too (Shift+Tab), so this never waits.
attachChoices($("#mode-chip"), t("mode"), () => {
  const view = current;
  return {
    value: viewMode(view),
    note: isLive(view) ? t("modeNote") : "",
    choices: modeDescriptors(view).map((mode) => ({
      value: mode.id,
      label: t(mode.labelKey),
      description: t(mode.descriptionKey),
      run: async () => {
        if (isLive(view)) await control(view, "set-mode", { mode: mode.id });
        else {
          view.mode = mode.id;
          renderChips();
        }
      },
    })),
  };
});

/** A running session lists its own models and says which one it uses; for another the service does. */
async function listModels(view) {
  if (isLive(view)) {
    const { models = [], current: value } = await control(view, "models");
    return { models, value };
  }
  await refreshDefaults(view);
  return { models: providerDescription(view).models || state.models, value: viewModel(view) };
}
// Like the terminal, a running session changes model or effort only between turns.
const modelChoices = attachChoices($("#model-chip"), t("model"), async () => {
  const view = current,
    live = isLive(view);
  const { models, value } = await listModels(view);
  const setModel = async (model) => {
    if (live) {
      await control(view, "set-model", { model: model.id });
      addDivider(view, t("modelSet", { model: modelLabel(model.id, models) }));
      return;
    }
    view.model = model.id;
    const efforts = model.efforts || [];
    if (efforts.length && !efforts.includes(viewEffort(view))) view.effort = efforts.includes("medium") ? "medium" : efforts[0];
    renderChips();
  };
  const choices = models
    .filter((model) => model.id && model.id !== "default")
    .map((model) => ({
      value: model.id,
      label: modelLabel(model.id, models),
      description: model.description || "",
      disabled: live && view.busy,
      run: () => setModel(model),
    }));
  return { choices, value, note: live ? t(view.busy ? "changeBusy" : "modelSwitchNote") : "" };
});
const effortChoices = attachChoices($("#effort-chip"), t("effort"), async () => {
  const view = current,
    live = isLive(view);
  const { models, value } = await listModels(view);
  const setEffort = async (effort) => {
    if (!live) {
      view.effort = effort;
      renderChips();
    }
    // The CLI applies /effort to the running session only and answers with a confirmation line.
    else if (capabilities(view).slashCommands) await sendPrompt(view, `/effort ${effort}`);
    else await control(view, "set-effort", { effort });
  };
  const efforts = models.find((model) => model.id === value)?.efforts || [];
  return {
    value: viewEffort(view),
    note: live && view.busy ? t("changeBusy") : "",
    choices: efforts.map((effort) => ({ value: effort, label: effort, disabled: live && view.busy, run: () => setEffort(effort) })),
  };
});
export const openModelChoices = () => modelChoices.open();
export const openEffortChoices = () => effortChoices.open();

// ── Inviting an agent ──────────────────────────────────────────────────────
function unavailableReason(profile) {
  const description = state.descriptions.get(profile.provider);
  if (!description || description.available === false || (profile.provider === "claude" && !description.setup?.ready))
    return t("profiles.providerUnavailable");
  return (description.models || []).some((model) => model.id === profile.model) ? "" : t("profiles.modelUnavailable");
}
attachChoices($("#group-invite"), t("group.invite"), async () => {
  const view = current;
  // Without the profiles the last item still opens their editor.
  await refreshProfiles().catch((error) => showError(error.message));
  // A history-only chat has no live roster yet; the sidebar index knows who already joined.
  const participants = view.groupParticipants.length
    ? view.groupParticipants
    : (groupOf(view.id)?.participants || []).filter((item) => !item.removed);
  const choices = state.profiles.map((profile) => {
    const hasJoined = participants.some((item) => item.profileId === profile.id || item.name.toLowerCase() === profile.name.toLowerCase());
    const reason = hasJoined ? t("profiles.alreadyJoined") : unavailableReason(profile);
    const folder = ownAgentFolder(profile, view.cwd || $("#cwd").value.trim());
    return {
      value: profile.id,
      label: `${profile.name} (${profile.roleTitle})`,
      disabled: Boolean(reason),
      description: reason || (folder ? t("profiles.worksIn", { folder: folderName(folder) }) : profile.summary || ""),
      run: () => inviteProfile(view, profile),
    };
  });
  return {
    choices: [...choices, { value: "edit agents", label: t("profiles.editAgents"), icon: "edit", run: () => openConfig("profiles") }],
  };
});
async function inviteProfile(view, profile) {
  if (!(await ensureGroupChannel(view))) return;
  const authorHeader = (author) =>
    author?.roleTitle || author?.role
      ? `[[from: ${author.name} | role: ${author.roleTitle || author.role}]]`
      : `[[from: ${author?.name || "user"}]]`;
  const historyText = view.groupMessages.map((item) => `${authorHeader(item.author)}\n${item.text}`).join("\n\n");
  await channelSend(view.channel, { type: "group", action: "invite", profileId: profile.id, historyText });
}
async function ensureGroupChannel(view) {
  if (view.channel && view.groupMain && !view.groupLoading) return true;
  if (!view.id) view.cwd ||= $("#cwd").value.trim();
  if (!view.cwd && !view.id) {
    setViewError(view, t("cwdRequired"));
    return false;
  }
  if (!view.channel) {
    const ready = new Promise((resolve) => view.liveWaiters.push(resolve));
    if (!(await connect(view)) || !(await ready)) return false;
  }
  if (view.groupLoading) await new Promise((resolve) => (view.groupDataWaiters ||= []).push(resolve));
  return Boolean(view.channel && view.groupMain);
}
$("#group-stop").addEventListener("click", () => {
  if (current?.channel) void channelSend(current.channel, { type: "group", action: "stop-all" });
  void refreshSessions();
});

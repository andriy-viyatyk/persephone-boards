// The configuration: instructions of the engine, agent profiles, wake words. Save is for the tab on the screen and keeps
// the dialog open; Close asks about changes in every tab that aren't saved.
import { Dialog, SegmentedControl, Textarea, notify } from "../lib/ui-kit/core.js";
import { element } from "./dom.js";
import { askUnsaved, hasUnsavedProfiles, openProfiles, profilesView, resetProfiles, saveProfiles } from "./profile-editor.js";
import { refreshProfiles } from "./profiles.js";
import { discovery } from "./service.js";
import { showError } from "./status.js";
import { current, state } from "./store.js";
import { hasUnsavedWakeSettings, openWakeSettings, saveWakeSettings, wakeSettingsView } from "./wake-settings.js";

const WIDTH = 900;
const HEIGHT = 780;
const showProblem = (text) => notify(text, { tone: "danger" });

// ── Instructions of the engine: the service adds them to every new or reopened session ──
const instructions = { provider: "", saved: "", defaultText: "" };
const instructionsView = element("div", "config-instructions");
const instructionsText = new Textarea({ label: t("instructions"), fill: true, onChange: () => renderButtons() });
const instructionsBox = element("div", "config-fill");
instructionsBox.append(instructionsText.mount());
instructionsView.append(element("p", "muted", t("instructionsNote")), instructionsBox);
const hasUnsavedInstructions = () => instructionsText.value !== instructions.saved;

async function loadInstructions() {
  const provider = current?.provider || state.defaultProvider;
  Object.assign(instructions, { provider, saved: "", defaultText: "" });
  instructionsText.update({ value: "", disabled: true });
  const { message } = await discovery({ type: "instructions", ...(provider ? { provider } : {}), action: "get" });
  if (message?.type !== "instructions") throw new Error(message?.message || t("error"));
  Object.assign(instructions, { saved: message.text || "", defaultText: message.defaultText || "" });
  instructionsText.update({ value: instructions.saved, disabled: false });
}
async function saveInstructions() {
  const text = instructionsText.value,
    { provider } = instructions;
  if (text === instructions.saved) return true;
  const { message } = await discovery({ type: "instructions", ...(provider ? { provider } : {}), action: "set", text });
  if (message?.type !== "instructions") {
    showProblem(message?.type === "error" ? `${message.code}: ${message.message}` : t("error"));
    return false;
  }
  instructions.saved = text;
  return true;
}

// ── Tabs and dialog ────────────────────────────────────────────────────────
const TABS = {
  instructions: {
    labelKey: "instructions",
    unsavedKey: "instructionsUnsavedTitle",
    view: () => instructionsView,
    isDirty: hasUnsavedInstructions,
    save: saveInstructions,
    // Reset only fills the field; nothing is stored until Save.
    reset: {
      labelKey: "resetToDefault",
      run: () => {
        instructionsText.update({ value: instructions.defaultText });
        instructionsText.focus();
        renderButtons();
      },
    },
  },
  profiles: {
    labelKey: "profiles.title",
    unsavedKey: "profiles.unsavedTitle",
    view: () => profilesView,
    isDirty: () => hasUnsavedProfiles(),
    save: () => saveProfiles(),
    reset: { labelKey: "profiles.reset", run: () => void resetProfiles().catch((error) => showProblem(error.detail || error.message)) },
  },
  wake: {
    labelKey: "wake.tab",
    unsavedKey: "wake.unsavedTitle",
    view: () => wakeSettingsView,
    isDirty: () => hasUnsavedWakeSettings(),
    save: () => saveWakeSettings(),
  },
};
let tab = "instructions";
const tabs = new SegmentedControl({
  label: t("configure"),
  value: tab,
  items: Object.entries(TABS).map(([value, { labelKey }]) => ({ value, label: t(labelKey), name: value })),
  onChange: (value) => showTab(value),
});
/** Made when it is opened for the first time. */
let dialog = null;
function createDialog() {
  const content = element("div", "config");
  content.append(tabs.mount(), ...Object.values(TABS).map(({ view }) => view()));
  return new Dialog({
    title: t("configure"),
    icon: "settings",
    content,
    width: WIDTH,
    height: HEIGHT,
    onCancel: () => {
      void close();
      return false;
    },
  });
}
function showTab(value) {
  tab = value;
  tabs.update({ value });
  for (const [name, { view }] of Object.entries(TABS)) view().hidden = name !== value;
  renderButtons();
}

let shownButtons = "";
function renderButtons() {
  const { reset, isDirty, save } = TABS[tab];
  // Called with every key: the buttons are only made anew when they are different.
  const state = `${tab} ${isDirty()}`;
  if (state === shownButtons) return;
  shownButtons = state;
  dialog.update({
    buttons: [
      ...(reset
        ? [
            {
              label: t(reset.labelKey),
              name: "reset",
              atStart: true,
              onClick: () => {
                reset.run();
                return false;
              },
            },
          ]
        : []),
      {
        label: t("save"),
        name: "save",
        variant: "primary",
        disabled: !isDirty(),
        onClick: async () => {
          await save();
          shownButtons = "";
          renderButtons();
          return false;
        },
      },
      {
        label: t("close"),
        name: "close",
        onClick: () => {
          void close();
          return false;
        },
      },
    ],
  });
}
async function close() {
  for (const [name, { isDirty, save, unsavedKey }] of Object.entries(TABS)) {
    if (!isDirty()) continue;
    showTab(name);
    const choice = await askUnsaved(unsavedKey);
    if (choice === "stay" || (choice === "save" && !(await save()))) return;
  }
  dialog.close();
}
export async function openConfig(name) {
  dialog ??= createDialog();
  if (dialog.isOpen) return;
  showError("");
  dialog.open();
  openProfiles(renderButtons);
  openWakeSettings(renderButtons);
  shownButtons = "";
  showTab(name);
  // One that fails leaves the others usable.
  await loadInstructions().catch((error) => showProblem(error.message));
  await refreshProfiles().catch(() => {});
  renderButtons();
  if (dialog.isOpen && tab === "instructions") instructionsText.focus();
}

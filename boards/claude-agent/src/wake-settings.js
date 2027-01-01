// The tab "Wake words" of the configuration: sensitivity, silence and microphone, and the way to the Wake Word board.
import { Select, icon } from "../lib/ui-kit/core.js";
import { element, iconButton, textButton } from "./dom.js";
import { prefs } from "./prefs.js";
import { applyWakeMode, isWakeModeOn, wakeProvider } from "./wake.js";

const DEFAULTS = { threshold: 0.85, silence: 2, device: "" };
const LIMITS = { threshold: [0, 1], silence: [0.5, 30] };
const readSettings = () => Object.fromEntries(Object.entries(DEFAULTS).map(([key, value]) => [key, prefs.read(`wake-${key}`, value)]));
let saved = readSettings();
let onDirtyChange = () => {};

// ── The view ───────────────────────────────────────────────────────────────
const root = element("div", "wake-settings");
export const wakeSettingsView = root;
function numberField(key, labelKey, hintKey) {
  const field = element("label", "pk-field"),
    input = element("input", "pk-input");
  input.inputMode = "decimal";
  input.addEventListener("input", () => {
    setProblem("");
    onDirtyChange();
  });
  field.append(element("span", "pk-field-label", t(labelKey)), input);
  if (hintKey) field.append(element("span", "pk-field-hint", t(hintKey)));
  return { key, field, input, value: () => (input.value.trim() ? Number(input.value.replace(",", ".")) : NaN) };
}
const threshold = numberField("threshold", "wake.threshold", "wake.thresholdHint");
const silence = numberField("silence", "wake.silence");
const numbers = [threshold, silence];

const deviceField = element("div", "pk-field"),
  deviceLabel = element("span", "pk-field-label", t("wake.microphone"));
const device = new Select({ label: deviceLabel, onChange: () => onDirtyChange() });
const deviceRow = element("div", "wake-device");
deviceRow.append(
  device.mount(),
  iconButton("refresh", t("wake.refreshDevices"), () => void refreshDevices(), { size: undefined }),
);
deviceField.append(deviceLabel, deviceRow);

const configureButton = textButton(t("wake.configure"), () => void configureWakeWord(), { name: "configure-wake-word" });
configureButton.prepend(icon("transcript"));
const problem = element("p", "message-bar");
problem.setAttribute("role", "status");
problem.dataset.tone = "warning";
const buttons = element("div", "buttons");
buttons.append(configureButton);
root.append(threshold.field, silence.field, deviceField, buttons, problem);
function setProblem(text) {
  problem.textContent = text;
  problem.hidden = !text;
}

// ── Values ─────────────────────────────────────────────────────────────────
function showDevices(items, value) {
  const choices = [{ value: "", label: t("wake.defaultDevice") }, ...items];
  if (value && !items.some((item) => item.value === value)) choices.push({ value, label: t("wake.missingDevice", { id: value }) });
  device.update({ items: choices, value });
}
let devices = [];
function loadSettings() {
  saved = readSettings();
  for (const { key, input } of numbers) {
    input.value = saved[key];
    input.removeAttribute("aria-invalid");
  }
  showDevices(devices, saved.device);
}
export function openWakeSettings(dirtyChanged) {
  onDirtyChange = dirtyChanged;
  setProblem("");
  loadSettings();
  void refreshDevices();
}
/** Another page has changed them: they are shown, unless the user is changing them here. */
export function wakeSettingsChanged() {
  if (root.isConnected && !hasUnsavedWakeSettings()) loadSettings();
}
export const hasUnsavedWakeSettings = () =>
  numbers.some(({ key, value }) => value() !== saved[key]) || (device.value ?? "") !== saved.device;

export function saveWakeSettings() {
  const wrong = numbers.filter(({ key, value }) => !(value() >= LIMITS[key][0] && value() <= LIMITS[key][1]));
  for (const number of numbers) number.input.setAttribute("aria-invalid", String(wrong.includes(number)));
  setProblem(wrong.length ? t("wake.invalidSettings") : "");
  if (wrong.length) return false;
  saved = { threshold: threshold.value(), silence: silence.value(), device: device.value ?? "" };
  for (const [key, value] of Object.entries(saved)) prefs.write(`wake-${key}`, value);
  if (isWakeModeOn()) applyWakeMode();
  onDirtyChange();
  return true;
}

async function refreshDevices() {
  try {
    const audio = await persephone.getCapability("audio", { version: 1 });
    if (!audio) throw new Error(t("wake.audioUnavailable"));
    const found = (await audio.devices()).filter((item) => item.deviceId && !item.isDefault);
    devices = found.map((item, index) => ({ value: item.deviceId, label: item.label || t("wake.deviceNumber", { number: index + 1 }) }));
    showDevices(devices, device.value ?? saved.device);
  } catch (error) {
    setProblem(error?.message || t("error"));
  }
}

// ── The Wake Word board ────────────────────────────────────────────────────
// Recording a phrase belongs to the provider of the wake word. While its page is open this one is hidden; when it comes
// back, listening begins anew with what was recorded.
let isConfiguring = false,
  wasAway = false;
async function configureWakeWord() {
  setProblem("");
  try {
    const wake = await persephone.getCapability("speech.wake", { version: 1 });
    const provider = wakeProvider() || wake?.provider?.provider;
    const candidates = provider ? await persephone.capabilities.providers("persephone.wake-configure") : [];
    const canConfigure = candidates.some((candidate) => candidate.version === 1 && candidate.provider === provider);
    const configure = canConfigure && (await persephone.getCapability("persephone.wake-configure", { version: 1, provider }));
    if (!configure) {
      setProblem(t("wake.configureUnavailable"));
      return;
    }
    isConfiguring = true;
    wasAway = false;
    await configure.open({ phrase: "agent-wake", kind: "wake" });
  } catch (error) {
    isConfiguring = false;
    const isMissing = ["no-handler", "untrusted", "permission-denied"].includes(error?.code);
    setProblem(
      t(
        error?.message?.includes("wake-configure-busy")
          ? "wake.configureBusy"
          : isMissing
            ? "wake.configureUnavailable"
            : "wake.configureFailed",
      ),
    );
  }
}
persephone.page.onVisibilityChange((isVisible) => {
  if (!isConfiguring) return;
  if (!isVisible) {
    wasAway = true;
    return;
  }
  if (!wasAway) return;
  isConfiguring = wasAway = false;
  if (isWakeModeOn()) applyWakeMode();
});

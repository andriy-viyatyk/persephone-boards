// The tab "Agent profiles" of the configuration: a list of the profiles, and a form for the selected one. Several can be
// changed before they are saved.
import { Dialog, List, Select, Textarea, ask } from "../lib/ui-kit/core.js";
import { chooseFolder, dot, element, iconButton, textButton } from "./dom.js";
import { NEW_PROFILE, PROFILE_COLORS, applyProfiles, profileRequest } from "./profiles.js";
import { setAgentColor } from "./transcript.js";
import { engineName, state } from "./store.js";

const NAME_MAX_LENGTH = 60;
const INSTRUCTIONS_MAX_LENGTH = 16384;
const SUMMARY_MAX_LENGTH = 2048;
const PERMISSIONS = { "read-only": "readOnly", ask: "ask", "auto-edit": "autoEdit", "full-auto": "fullAuto" };
const permissionLabel = (mode) => t(`profiles.permission.${PERMISSIONS[mode] || "readOnly"}`);

// ── Data ───────────────────────────────────────────────────────────────────
// A record holds a profile as it is saved (`base`) and as it stands in the form (`draft`).
let records = [];
let selectedId = null;
let onDirtyChange = () => {};
const createRecord = (profile, isNew = false) => ({
  base: isNew ? null : structuredClone(profile),
  draft: structuredClone(profile),
  isDirty: isNew,
  isNew,
  error: "",
});
const recordOf = (id) => records.find((record) => record.draft.id === id);
export const hasUnsavedProfiles = () => records.some((record) => record.isDirty);

/** The profiles have changed on this page or elsewhere: what is being edited stays. */
export function editorProfilesChanged() {
  if (!root.isConnected) return;
  const before = recordOf(selectedId);
  const known = new Map(records.map((record) => [record.draft.id, record]));
  const next = state.profiles.map((profile) => {
    const record = known.get(profile.id);
    return record && (record.isDirty || JSON.stringify(record.base) === JSON.stringify(profile)) ? record : createRecord(profile);
  });
  records = [...next, ...records.filter((record) => record.isDirty && !next.includes(record))];
  if (recordOf(selectedId) !== before || !before) select(recordOf(selectedId) ? selectedId : (records[0]?.draft.id ?? null));
  else renderList();
}

// ── The view ───────────────────────────────────────────────────────────────
const root = element("div", "profiles");
const list = new List({
  label: t("profiles.title"),
  onChange: (id) => select(id),
  menu: (item) =>
    item
      ? [
          { label: t("profiles.duplicate"), icon: "duplicate", onClick: () => void duplicateProfile(recordOf(item.value)) },
          {
            label: t("profiles.delete"),
            icon: "delete",
            danger: true,
            startGroup: true,
            onClick: () => void deleteProfile(recordOf(item.value)),
          },
        ]
      : [],
});
const listColumn = element("div", "profiles-list");
const listBody = element("div", "profiles-list-body");
listBody.append(list.mount());
listColumn.append(
  textButton(t("profiles.newAgent"), () => addProfile(), { name: "new-profile" }),
  listBody,
);
const form = element("div", "profiles-form");
root.append(listColumn, form);
export const profilesView = root;

/** The components in the form, which end when another profile is shown. */
let formParts = [];
const keepPart = (component) => {
  formParts.push(component);
  return component.mount();
};

export function openProfiles(dirtyChanged) {
  onDirtyChange = dirtyChanged;
  records = state.profiles.map((profile) => createRecord(profile));
  select(records[0]?.draft.id ?? null);
}
function renderList() {
  list.update({
    value: selectedId,
    items: records.map(({ draft, isDirty }) => ({
      value: draft.id,
      label: draft.name || t("profiles.unnamed"),
      icon: colorDot(draft.color),
      trailing: isDirty ? () => element("span", "pk-tag", t("profiles.unsavedMarker")) : draft.roleTitle,
      tooltip: [draft.roleTitle, `${draft.model} · ${draft.effort}`, permissionLabel(draft.permissionMode), draft.cwd]
        .filter(Boolean)
        .join("\n"),
    })),
  });
  onDirtyChange();
}
function colorDot(color) {
  const node = dot();
  node.dataset.size = "large";
  setAgentColor(node, color);
  return node;
}
function select(id) {
  selectedId = id;
  renderList();
  renderForm();
}
function addProfile() {
  const record = createRecord({ id: crypto.randomUUID(), ...NEW_PROFILE }, true);
  records.push(record);
  select(record.draft.id);
  form.querySelector("input").focus();
}

// ── The form ───────────────────────────────────────────────────────────────
function createField(labelKey, { isWide = false, hintKey } = {}) {
  const field = element("div", `pk-field${isWide ? " wide" : ""}`);
  const label = element("span", "pk-field-label", t(labelKey));
  field.append(label);
  const add = (control) => {
    field.append(control);
    if (hintKey) field.append(element("span", "pk-field-hint", t(hintKey)));
    return field;
  };
  return { label, add };
}
function renderForm() {
  const record = recordOf(selectedId);
  for (const part of formParts.splice(0)) part.dispose();
  form.replaceChildren();
  if (!record) return;
  const { draft } = record;
  const change = (patch) => {
    Object.assign(draft, patch);
    record.isDirty = record.isNew || JSON.stringify(draft) !== JSON.stringify(record.base);
    record.error = "";
    error.hidden = true;
    showWarning();
    renderList();
  };

  const textInput = (key, labelKey) => {
    const { label, add } = createField(labelKey);
    const input = element("input", "pk-input");
    Object.assign(input, { value: draft[key], maxLength: NAME_MAX_LENGTH });
    nameBy(input, label);
    input.addEventListener("input", () => change({ [key]: input.value }));
    return add(input);
  };
  const textArea = (key, labelKey, hintKey, maxLength, minRows, maxRows) => {
    const { label, add } = createField(labelKey, { isWide: true, hintKey });
    // The kit's Textarea has no maxLength, so the service's limit is kept here.
    const area = new Textarea({
      label,
      value: draft[key],
      minRows,
      maxRows,
      onChange: (text) => {
        if (text.length > maxLength) area.update({ value: text.slice(0, maxLength) });
        change({ [key]: text.slice(0, maxLength) });
      },
    });
    return add(keepPart(area));
  };
  const select = (key, labelKey, items, onChange) => {
    const { label, add } = createField(labelKey);
    const control = new Select({ label, value: draft[key], items, onChange });
    return { control, field: add(keepPart(control)) };
  };

  // The models depend on the engine, and the efforts on the model: what isn't there any more is replaced by the first one.
  const models = () => (state.descriptions.get(draft.provider)?.models || []).filter((model) => model.id);
  const efforts = () => models().find((model) => model.id === draft.model)?.efforts || [];
  const modelItems = () => models().map((item) => ({ value: item.id, label: item.label || item.id }));
  const effortItems = () => efforts().map((level) => ({ value: level, label: level }));
  const setEngine = (patch) => {
    Object.assign(draft, patch);
    if (!models().some((item) => item.id === draft.model)) draft.model = models()[0]?.id || "";
    if (!efforts().includes(draft.effort)) draft.effort = efforts()[0] || "";
    model.control.update({ items: modelItems(), value: draft.model });
    effort.control.update({ items: effortItems(), value: draft.effort });
    change({});
  };
  const provider = select(
    "provider",
    "profiles.provider",
    state.catalog.map((item) => ({ value: item.provider, label: engineName(item) })),
    (value) => setEngine({ provider: value }),
  );
  const model = select("model", "profiles.model", modelItems(), (value) => setEngine({ model: value }));
  const effort = select("effort", "profiles.effort", effortItems(), (value) => change({ effort: value }));
  const permission = select(
    "permissionMode",
    "profiles.permission",
    Object.keys(PERMISSIONS).map((value) => ({ value, label: permissionLabel(value) })),
    (value) => change({ permissionMode: value }),
  );

  const warning = element("p", "message-bar wide");
  warning.dataset.tone = "warning";
  const showWarning = () => {
    const folder = draft.cwd.trim();
    warning.textContent = folder ? t("profiles.ownFolderWarning", { folder }) : t("profiles.sharedFolderWarning");
    warning.hidden = draft.permissionMode === "read-only";
  };
  const error = element("p", "message-bar wide", record.error);
  error.dataset.tone = "danger";
  error.setAttribute("role", "alert");
  error.hidden = !record.error;
  showWarning();

  const actions = element("div", "buttons wide");
  actions.append(
    textButton(t("profiles.duplicate"), () => void duplicateProfile(record), { size: "small", name: "duplicate-profile" }),
    textButton(t("profiles.delete"), () => void deleteProfile(record), { size: "small", variant: "danger", name: "delete-profile" }),
  );
  form.append(
    error,
    textInput("name", "profiles.name"),
    textInput("roleTitle", "profiles.roleTitle"),
    provider.field,
    permission.field,
    model.field,
    effort.field,
    warning,
    folderField(draft, change),
    colorField(draft, change),
    textArea("instructions", "profiles.instructions", "profiles.instructionsHint", INSTRUCTIONS_MAX_LENGTH, 5, 14),
    textArea("summary", "profiles.summary", "profiles.summaryHint", SUMMARY_MAX_LENGTH, 2, 6),
    actions,
  );
  form.scrollTop = 0;
}
let labelCount = 0;
function nameBy(input, label) {
  label.id ||= `profile-label-${++labelCount}`;
  input.setAttribute("aria-labelledby", label.id);
}
function folderField(draft, change) {
  const { label, add } = createField("profiles.cwd", { isWide: true, hintKey: "profiles.cwdHint" });
  const box = element("div", "pk-input"),
    input = element("input");
  Object.assign(input, {
    type: "text",
    value: draft.cwd,
    placeholder: t("profiles.cwdPlaceholder"),
    autocomplete: "off",
    spellcheck: false,
  });
  nameBy(input, label);
  input.addEventListener("input", () => change({ cwd: input.value }));
  const browse = iconButton(
    "folder",
    t("browseFolder"),
    async () => {
      const folder = await chooseFolder(t("profiles.cwd"), input.value.trim()).catch(() => undefined);
      if (!folder) return;
      input.value = folder;
      change({ cwd: folder });
    },
    { size: undefined },
  );
  box.append(input, browse);
  return add(box);
}
function colorField(draft, change) {
  const dots = element("fieldset", "pk-color-dots wide");
  dots.append(element("legend", "pk-field-label", t("profiles.color")));
  for (const color of ["", ...PROFILE_COLORS]) {
    const input = element("input", "pk-color-dot");
    Object.assign(input, {
      type: "radio",
      name: "profile-color",
      value: color,
      checked: draft.color === color,
      title: t(`color.${color || "none"}`),
    });
    input.setAttribute("aria-label", input.title);
    setAgentColor(input, color);
    input.addEventListener("change", () => change({ color }));
    dots.append(input);
  }
  return dots;
}

// ── Saving, duplicating, deleting ──────────────────────────────────────────
function validate(record) {
  const { name, roleTitle, instructions, summary } = record.draft;
  if (![name, roleTitle, instructions, summary].every((value) => value.trim())) return t("profiles.validation");
  const key = (text) => text.trim().toLocaleLowerCase();
  return records.some((other) => other !== record && key(other.draft.name) === key(name)) ? t("profiles.duplicateName") : "";
}
function showProblem(record, text) {
  record.error = text;
  select(record.draft.id);
}
async function saveRecord(record) {
  const problem = validate(record);
  if (problem) {
    showProblem(record, problem);
    return false;
  }
  const { draft } = record;
  Object.assign(draft, { name: draft.name.trim(), roleTitle: draft.roleTitle.trim() });
  try {
    const response = await profileRequest("save", { profile: draft });
    Object.assign(record, { base: structuredClone(draft), isDirty: false, isNew: false, error: "" });
    applyProfiles(response);
    return true;
  } catch (error) {
    showProblem(record, error.detail || error.message);
    return false;
  }
}
/** Returns false when one could not be saved: it is shown, with the reason. */
export async function saveProfiles() {
  for (const record of records.filter((item) => item.isDirty)) if (!(await saveRecord(record))) return false;
  return true;
}
/** Before something that loses changes: returns whether to go on. */
async function settle(record) {
  if (!record.isDirty) return true;
  const choice = await askUnsaved("profiles.unsavedTitle");
  if (choice === "save") return saveRecord(record);
  if (choice === "stay") return false;
  if (record.isNew) {
    records = records.filter((item) => item !== record);
    select(records[0]?.draft.id ?? null);
    return false;
  }
  Object.assign(record, { draft: structuredClone(record.base), isDirty: false, error: "" });
  select(record.draft.id);
  return true;
}
async function change(record, request) {
  try {
    const response = await request();
    applyProfiles(response);
    return response;
  } catch (error) {
    showProblem(record, error.detail || error.message);
    return undefined;
  }
}
async function duplicateProfile(record) {
  if (!(await settle(record))) return;
  const response = await change(record, () => profileRequest("duplicate", { profileId: record.draft.id }));
  if (response && recordOf(response.selectedId)) select(response.selectedId);
}
async function deleteProfile(record) {
  const { id, name, roleTitle } = record.base || record.draft;
  if (record.isNew) {
    await settle(record);
    return;
  }
  const isSure = await ask({
    title: t("profiles.deleteTitle"),
    text: t("profiles.deleteConfirm", { name, role: roleTitle }),
    action: t("profiles.delete"),
    danger: true,
  });
  if (!isSure) return;
  record.isDirty = false;
  await change(record, () => profileRequest("delete", { profileId: id }));
}
export async function resetProfiles() {
  const isSure = await ask({
    title: t("profiles.resetTitle"),
    text: t("profiles.resetConfirm"),
    action: t("profiles.reset"),
    danger: true,
  });
  if (!isSure) return;
  const response = await profileRequest("reset");
  records = [];
  applyProfiles(response);
}

/** Save, discard, or stay: resolves with “save”, “discard” or “stay”. */
export function askUnsaved(titleKey) {
  return new Promise((resolve) => {
    let choice = "stay";
    const choose = (value) => () => {
      choice = value;
    };
    const dialog = new Dialog({
      title: t(titleKey),
      content: t("profiles.unsavedMessage"),
      buttons: [
        { label: t("save"), variant: "primary", name: "save", onClick: choose("save") },
        { label: t("profiles.discard"), name: "discard", onClick: choose("discard") },
        { label: t("profiles.stay"), name: "stay" },
      ],
      onClose: () => resolve(choice),
    });
    dialog.open();
  });
}

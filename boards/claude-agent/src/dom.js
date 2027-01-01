// Small helpers for the page: elements, buttons of the kit, names of folders, dates and numbers.
import { icon } from "../lib/ui-kit/core.js";

export const $ = (selector) => document.querySelector(selector);

export function element(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A button of the kit with a text. `variant`: primary, quiet or danger. */
export function textButton(label, onClick, { variant, size, name } = {}) {
  const button = element("button", "pk-button", label);
  button.type = "button";
  if (variant) button.dataset.variant = variant;
  if (size) button.dataset.size = size;
  if (name) button.dataset.name = name;
  if (onClick) button.addEventListener("click", onClick);
  return button;
}

/** A button of the kit with an icon only; `label` is its tooltip and its name. */
export function iconButton(iconName, label, onClick, { size = "small", name } = {}) {
  const button = element("button", "pk-icon-button");
  button.type = "button";
  button.dataset.size = size;
  if (name) button.dataset.name = name;
  setButtonLabel(button, label);
  button.append(icon(iconName));
  if (onClick) button.addEventListener("click", onClick);
  return button;
}

export function setButtonLabel(button, label) {
  button.title = label;
  button.setAttribute("aria-label", label);
}

/** The icon of a button becomes a check mark for a moment: what it does has worked. */
export function showDone(button) {
  const before = [...button.childNodes];
  if (button.dataset.done) return;
  button.dataset.done = "true";
  button.replaceChildren(icon("check"));
  setTimeout(() => {
    button.replaceChildren(...before);
    delete button.dataset.done;
  }, 1200);
}

/** "working" in the words of the kit: a spinner that a screen reader can read. */
export function spinner(label) {
  const node = element("span", "pk-spinner");
  if (label) {
    node.setAttribute("role", "status");
    node.setAttribute("aria-label", label);
  }
  return node;
}

export function dot(tone, label) {
  const node = element("span", "pk-dot");
  if (tone) node.dataset.tone = tone;
  if (label) {
    node.setAttribute("role", "img");
    node.setAttribute("aria-label", label);
  }
  return node;
}

/**
 * A line in a text that opens what is below it. The kit has only collapsible panels, and these lines lie inside one.
 * Returns the <details>, with the parts that change: `label`, `detail` (muted, cut off) and `status` at the end.
 */
export function disclosure(className, { label = "", detail = "", body } = {}) {
  const root = element("details", `chat-disclosure ${className}`.trim());
  const summary = element("summary");
  const parts = {
    root,
    label: element("span", "label", label),
    detail: element("span", "detail", detail),
    status: element("span", "status"),
  };
  summary.append(icon("chevron-right"), parts.label, parts.detail, parts.status);
  root.append(summary);
  if (body) root.append(body);
  return parts;
}

export const folderName = (dir) =>
  (dir || "")
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() ||
  dir ||
  "";
/** Windows paths compare case-insensitively and with either slash. */
export const folderKey = (dir) =>
  (dir || "")
    .replace(/\//g, "\\")
    .replace(/[\\]+$/, "")
    .toLowerCase();

/**
 * Persephone's own Select Folder dialog, reached through the app scripting the board already holds. It waits for the
 * user, so the call gets an hour instead of the bridge's 30-second default.
 */
export async function chooseFolder(title, present) {
  const options = { title, ...(present ? { defaultPath: present } : {}) };
  const folders = await persephone.call("fs.showFolderDialog", { args: [options], timeoutMs: 3_600_000 });
  return folders?.[0];
}

/** Relative to today by calendar day: today, yesterday, -N days, then whole months, then whole years. */
export function formatWhen(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const dayOf = (day) => new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const days = Math.round((dayOf(now) - dayOf(date)) / 864e5);
  if (days <= 0) return t("whenToday");
  if (days === 1) return t("whenYesterday");
  const months =
    (now.getFullYear() - date.getFullYear()) * 12 + now.getMonth() - date.getMonth() - (now.getDate() < date.getDate() ? 1 : 0);
  if (months < 1) return t("whenDays", { count: days });
  if (months < 12) return t(months === 1 ? "whenMonth" : "whenMonths", { count: months });
  const years = Math.floor(months / 12);
  return t(years === 1 ? "whenYear" : "whenYears", { count: years });
}

export function formatWhenExact(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

export function formatTokens(value) {
  if (value >= 1e6) return `${+(value / 1e6).toFixed(1)}M`;
  return value >= 1000 ? `${+(value / 1000).toFixed(1)}k` : String(value);
}

// What Persephone draws around the board: the status bar below it, and the page toolbar above it.
import { openConfig } from "./config.js";
import { showChat } from "./layout.js";
import { prefs } from "./prefs.js";
import { refreshSessions } from "./session-list.js";
import { showNewSession } from "./sessions.js";
import { capabilities, current } from "./store.js";
import { setWakeMode } from "./wake.js";

// ── Status bar: plain text separated by thin dividers (the host caps the catalog at eight items) ──
// Model, effort and context fill show under the message box instead. The host has no divider item, and plain
// text in its start group stretches, so the two usage limits share one start item; the end group interleaves
// divider items, each shown only while both of its neighbours are.
const DIVIDER = "│";
const FOOTER_END = ["tokens", "turnCost", "sessionCost"];
const { statusBar } = persephone;
const footerText = new Map();

function setItem(id, text, patch = {}) {
  footerText.set(id, text || "");
  statusBar?.update(id, { text: text || "", hidden: !text, ...patch });
}
function updateDividers() {
  const shown = FOOTER_END.filter((id) => footerText.get(id));
  FOOTER_END.slice(0, -1).forEach((id, index) =>
    statusBar?.update(`divider${index}`, { hidden: !shown.includes(id) || shown.at(-1) === id }),
  );
}
function resetFooter() {
  footerText.clear();
  statusBar?.set([
    { id: "limits", type: "text", text: "", hidden: true },
    ...FOOTER_END.flatMap((id, index) => [
      ...(index ? [{ id: `divider${index - 1}`, type: "text", text: DIVIDER, tone: "muted", align: "end", hidden: true }] : []),
      { id, type: "text", text: "", tone: "muted", align: "end", hidden: true },
    ]),
  ]);
}

export const percentTone = (percent) => (percent >= 90 ? "error" : percent >= 70 ? "accent" : "normal");
function resetsTitle(label, resetsAt) {
  if (!resetsAt) return label;
  return `${label} — ${t("resets")} ${new Date(resetsAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
}
/** Both limits in one item, toned by the fuller one; the tooltip lists each reset time. */
export function updateFooter(status, view = current) {
  if (!capabilities(view).rateLimits) {
    setItem("limits", "");
    return;
  }
  const limits = [
    ["limit5h", "fiveHour", "5h"],
    ["limit7d", "sevenDay", "7d"],
  ]
    .map(([id, key, label]) => ({ id, label, limit: status.limits?.[key] }))
    .filter((entry) => entry.limit);
  setItem("limits", limits.map(({ label, limit }) => `${label} ${limit.percent}%`).join(`  ${DIVIDER}  `), {
    tone: percentTone(Math.max(0, ...limits.map(({ limit }) => limit.percent))),
    title: limits.map(({ id, limit }) => resetsTitle(t(id), limit.resetsAt)).join("\n"),
  });
}
function tokensText(usage) {
  const parts = [];
  if (Number.isFinite(usage.inputTokens)) parts.push(`in ${usage.inputTokens}`);
  if (Number.isFinite(usage.outputTokens)) parts.push(`out ${usage.outputTokens}`);
  if (usage.cachedTokens) parts.push(`cached ${usage.cachedTokens}`);
  return parts.join(" · ");
}
export function updateFooterUsage(usage, sessionCost, view = current) {
  if (!usage) return;
  const { tokenUsage, costUsage } = capabilities(view);
  setItem("tokens", tokenUsage ? tokensText(usage) : "", { title: t("lastTurnTokens") });
  setItem("turnCost", costUsage && Number.isFinite(usage.costUsd) ? `$${usage.costUsd.toFixed(4)}` : "", { title: t("lastTurnCost") });
  setItem("sessionCost", costUsage && sessionCost ? `${t("session")} $${sessionCost.toFixed(2)}` : "", { title: t("sessionCost") });
  updateDividers();
}
/** The footer shows the view on screen; each view keeps its last status and usage. */
export function renderFooter(view) {
  resetFooter();
  if (view.footer) updateFooter(view.footer, view);
  updateFooterUsage(view.usage, view.sessionCost, view);
}

// ── Page toolbar: the session folder in the text slot, every button on the right ──
persephone.toolbar.set([
  { id: "new-session", type: "button", label: t("newSession"), icon: { name: "plus" } },
  { id: "refresh-sessions", type: "button", title: t("refresh"), icon: { name: "refresh" } },
  { id: "configure", type: "button", label: t("configure"), icon: { name: "settings" } },
  { id: "wake-mode", type: "toggle", label: t("wake.mode"), value: prefs.read("wake-mode", false) },
]);
const actions = {
  "new-session": () => {
    showNewSession();
    showChat();
  },
  "refresh-sessions": () => void refreshSessions(),
  configure: () => void openConfig("instructions"),
  "wake-mode": (value) => setWakeMode(Boolean(value)),
};
persephone.toolbar.onAction(({ id, value }) => actions[id]?.(value));

export const updateToolbar = () => persephone.toolbar.setText(current?.cwd || "");
export const showWakeMode = (isOn) => persephone.toolbar.update([{ id: "wake-mode", value: isOn }]);

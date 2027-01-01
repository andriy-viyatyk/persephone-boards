// The context menus of the sidebar, and what they do: rename, delete, open in the terminal, the wake session.
import { ask, askText } from "../lib/ui-kit/core.js";
import { folderName } from "./dom.js";
import { discovery } from "./service.js";
import { isSearching, renderSessions } from "./session-list.js";
import { connectStoredSession, disconnect, manageSession, removeSession } from "./sessions.js";
import { showError } from "./status.js";
import { capabilities, participantSessionIds, state, viewFor } from "./store.js";
import { isWakeSession, markWakeSession } from "./wake.js";

export function sessionMenu(item) {
  const view = viewFor(item.id, item.provider);
  const isLive = Boolean(view?.channel);
  const canStore = Boolean(capabilities(view).sessionStore);
  return [
    { label: t("connect"), name: "connect", hidden: isLive || !canStore, onClick: () => void connectStoredSession(item) },
    { label: t("disconnect"), name: "disconnect", hidden: !isLive, onClick: () => disconnect(view) },
    {
      label: t("openTerminal"),
      name: "open-terminal",
      icon: "terminal",
      hidden: !canOpenTerminal(item),
      disabled: Boolean(view?.terminalPreparing || item.terminalPreparing),
      onClick: () => void openSessionInTerminal(item),
    },
    { label: t("rename"), name: "rename", icon: "rename", hidden: !canStore, onClick: () => void renameSession(item) },
    {
      label: t(isWakeSession(item) ? "wake.unmark" : "wake.mark"),
      name: "wake",
      hidden: !item.id,
      onClick: () => markWakeSession(isWakeSession(item) ? null : item),
    },
    {
      label: t("delete"),
      name: "delete",
      icon: "delete",
      danger: true,
      startGroup: true,
      hidden: !canStore,
      onClick: () => void deleteSession(item),
    },
  ];
}

export async function renameSession(item) {
  const title = (await askText({ title: t("renameSession"), label: t("profiles.name"), value: item.title, action: t("save") }))?.trim();
  if (!title || title === item.title) return;
  if (!(await manageSession(item, "rename", title))) return;
  item.title = title;
  const view = viewFor(item.id, item.provider);
  if (view) view.title = title;
  renderSessions();
}
async function deleteSession(item) {
  const isSure = await ask({
    title: t("deleteSession"),
    text: t("deleteConfirm", { title: item.title }),
    action: t("delete"),
    danger: true,
  });
  if (isSure) await removeSession(item);
}

function canOpenTerminal(item) {
  const canResume = state.descriptions.get(item.provider || "")?.capabilities?.resumeInTerminal === true;
  return (
    typeof persephone.openTerminal === "function" && canResume && Boolean(item.id && item.cwd) && !participantSessionIds().has(item.id)
  );
}
async function openSessionInTerminal(item) {
  const view = viewFor(item.id, item.provider);
  if (view?.terminalPreparing || item.terminalPreparing) return;
  if (view) view.terminalPreparing = true;
  item.terminalPreparing = true;
  try {
    const { message } = await discovery({ type: "prepare-terminal", provider: item.provider, sessionId: item.id, cwd: item.cwd });
    if (message?.type !== "terminal-prepared") throw new Error(message?.message || t("error"));
    // The service has acknowledged that its process (and any group participants) have exited.
    // Keep the selected transcript on its normal follow path before handing the session to Claude Code.
    if (view?.channel) disconnect(view);
    await persephone.openTerminal({ cwd: message.cwd, argv: message.argv });
  } catch (error) {
    showError(t("openTerminalError", { message: error?.message || t("error") }));
  } finally {
    if (view) view.terminalPreparing = false;
    item.terminalPreparing = false;
  }
}

// ── A folder ───────────────────────────────────────────────────────────────
const deletingFolders = new Set();
/** Deleting works on the whole folder, so it is offered only while no search hides a part of it. */
const canDeleteSessions = () => !isSearching() && Boolean(capabilities().sessionStore);

export function folderMenu(group) {
  const deleteItem = (labelKey, name, sessions, more) => {
    const targets = sessions.filter((item) => !isWakeSession(item));
    return {
      label: t(labelKey),
      name,
      danger: true,
      hidden: !canDeleteSessions(),
      disabled: !targets.length || deletingFolders.has(group.key),
      onClick: () => void deleteFolderSessions(group, targets, targets.length !== sessions.length),
      ...more,
    };
  };
  return [
    // "No folder" groups sessions without a working directory, so there is nothing to open.
    // A folder path opens as a new Persephone page with the File Explorer rooted at that folder.
    {
      label: t("folder.openInNewTab"),
      name: "open-folder",
      icon: "folder-open",
      hidden: !group.cwd,
      onClick: () => void openFolder(group.cwd),
    },
    deleteItem("folder.deleteAll", "delete-all", group.sessions, { icon: "delete", startGroup: true }),
    deleteItem("folder.deleteOlder", "delete-older", group.sessions.slice(1)),
  ];
}
async function openFolder(path) {
  try {
    await persephone.openRawLink(path);
  } catch (error) {
    showError(error.message);
  }
}
async function deleteFolderSessions(group, targets, keepsWakeSession) {
  if (deletingFolders.has(group.key) || !canDeleteSessions() || !targets.length) return;
  deletingFolders.add(group.key);
  try {
    const folder = group.cwd ? folderName(group.cwd) : t("noFolder");
    const question = t(targets.length === 1 ? "folder.deleteConfirmOne" : "folder.deleteConfirm", { count: targets.length, folder });
    const text = keepsWakeSession ? `${question} ${t("folder.wakeKept")}` : question;
    if (!(await ask({ title: t("folder.deleteTitle"), text, action: t("delete"), danger: true }))) return;
    let deleted = 0,
      firstError = "";
    for (const item of targets) {
      const result = await removeSession(item, { quiet: true });
      if (result === true) deleted++;
      else firstError ||= typeof result === "string" ? result : t("error");
    }
    if (deleted !== targets.length) showError(t("folder.deletePartial", { deleted, total: targets.length, reason: firstError }));
  } finally {
    deletingFolders.delete(group.key);
  }
}

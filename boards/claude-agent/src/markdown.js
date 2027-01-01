// Agents' answers: one viewer of the kit for each message. Their text is untrusted: the viewer takes out what could
// harm, and the two functions below decide where a link may lead and which images are shown.
import { MarkdownViewer } from "../lib/ui-kit/markdown-viewer.js";
import { current } from "./store.js";
import { showError } from "./status.js";

/**
 * A link may lead to the web, to a mail, or to a file; every other scheme stays a text. Only pictures that are in the
 * text itself are shown: one from the web tells its server that the text was read, and its address can carry data away.
 */
function resolveUrl(url, kind) {
  if (kind === "image") return /^data:image\//i.test(url) ? url : undefined;
  const scheme = /^([a-z][a-z\d+.-]+):/i.exec(url)?.[1].toLowerCase(); // two letters at least: C: is a drive
  return !scheme || ["http", "https", "mailto", "file"].includes(scheme) ? url : undefined;
}

/** Web links are routed by Persephone; a path opens as a page, relative to the working folder of the chat, at the line that #L12 says. */
function openLink(url) {
  let target = url,
    options;
  if (!/^(https?|mailto):/i.test(url)) {
    const [, path, line] = /^(.*?)(?:#L(\d+)(?:-L?\d+)?)?$/s.exec(url);
    if (line) options = { revealLine: Number(line) };
    target = path.replace(/^file:\/\/\/?/i, "");
    try {
      target = decodeURIComponent(target);
    } catch {
      /* not encoded */
    }
    const isAbsolute = /^[a-z]:[\\/]/i.test(target) || target.startsWith("\\\\") || target.startsWith("/");
    if (!isAbsolute && current?.cwd) target = `${current.cwd.replace(/[\\/]+$/, "")}\\${target.replace(/\//g, "\\")}`;
  }
  void Promise.resolve(persephone.openRawLink(target, options)).catch((error) => showError(error.message));
}

const openTable = (block) =>
  persephone.openContent({ editor: "grid-csv", language: "csv", title: "table.csv", content: block.csv, csvHeaderRow: true });

// One function for all viewers: with another one everything would be drawn anew.
const blockButtons = (block) =>
  block.kind === "table" ? [{ icon: "open-link", label: t("table.open"), name: "open-table", onClick: () => openTable(block) }] : [];

export const createViewer = (text) => new MarkdownViewer({ text, compact: true, onLink: openLink, resolveUrl, blockButtons });

/** The HTML of a message for the clipboard: without the buttons that the viewer has put on its blocks. */
export function viewerHtml(viewer) {
  const copy = viewer.root.cloneNode(true);
  for (const buttons of copy.querySelectorAll(".pk-markdown-buttons")) buttons.remove();
  return copy.innerHTML;
}

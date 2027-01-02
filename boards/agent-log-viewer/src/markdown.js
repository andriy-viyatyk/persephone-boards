// Prompts and answers: one viewer of the kit for each. Their text is untrusted: the viewer takes out what could harm,
// and the functions below decide where a link may lead and which images are shown.

import { notify } from "../lib/ui-kit/core.js";
import { MarkdownViewer } from "../lib/ui-kit/markdown-viewer.js";

/** Web, mail and files; any other scheme stays a text. An image from the web would tell its server that the log was read. */
function resolveUrl(url, kind) {
    if (kind === "image") return /^data:image\//i.test(url) ? url : undefined;
    if (/^(?:file:)?[\\/]{2}(?![\\/])/i.test(url)) return undefined; // on another computer, which would get the name of the user
    const scheme = /^([a-z][a-z\d+.-]+):/i.exec(url)?.[1].toLowerCase(); // two letters at least: C: is a drive
    return !scheme || ["http", "https", "mailto", "file"].includes(scheme) ? url : undefined;
}

/** A path opens as a page, relative to the working folder of the session, at the line that #L12 says. */
function openLink(url, folder) {
    let target = url;
    let options;
    if (!/^(https?|mailto):/i.test(url)) {
        const [, path, line] = /^(.*?)(?:#L(\d+)(?:-L?\d+)?)?$/s.exec(url);
        if (line) options = { revealLine: Number(line) };
        target = path.replace(/^file:\/\/\/?/i, "");
        try {
            target = decodeURIComponent(target);
        } catch {
            // it isn't encoded
        }
        if (/^[\\/]{2}/.test(target)) return; // the same as above, written so that it wasn't seen there
        const isAbsolute = /^([a-z]:[\\/]|\/)/i.test(target);
        if (!isAbsolute && folder) target = `${folder.replace(/[\\/]+$/, "")}/${target}`;
    }
    Promise.resolve(window.persephone.openRawLink(target, options)).catch((error) => notify(error.message, { tone: "danger" }));
}

/** `folderOf` is asked when a link is clicked: the working folder of the session. */
export const createViewer = (text, folderOf) =>
    new MarkdownViewer({ text, compact: true, resolveUrl, onLink: (url) => openLink(url, folderOf()) });

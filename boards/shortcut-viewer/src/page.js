// What is seen: the shortcut, or a message in place of it.

import { fillIcons, startTooltips } from "../lib/ui-kit/core.js";
import { byId, element, note, tag, visible } from "./elements.js";
import { t } from "./i18n.js";
import { fileName, hasHiddenArguments, shellObjectName, targetKind } from "./names.js";
import { sections } from "./sections.js";

fillIcons();
startTooltips();

export const isFileShown = () => !byId("viewer").hidden;

export function showFile(link, path) {
    byId("message").hidden = true;
    byId("viewer").hidden = false;
    showIdentity(link, path);
    // The place in the page stays, when the same file is read again.
    byId("sheet").replaceChildren(element("div", "sv-flow", ...warnings(link).map((text) => note(text, true)), ...sections(link)));
}

function showIdentity({ flags, header, linkInfo, target }, path) {
    const name = fileName(path).replace(/\.lnk$/i, "");
    document.title = name;
    byId("name").replaceChildren(...visible(name));
    byId("target").replaceChildren(...visible(target.advertised ? t("value.advertisedTarget") : target.path ?? (target.shellObject ? shellObjectName(target.shellObject) : "")));
    byId("target").classList.toggle("sv-code", Boolean(target.path) && !target.advertised);
    byId("kinds").replaceChildren(
        ...[
            tag(targetKind({ header, target })),
            flags.RunAsUser && tag(t("badge.admin"), "warning"),
            linkInfo?.network && tag(t("badge.network")),
            target.environmentPath && tag(t("badge.environment")),
            header.showCommand === 7 && tag(t("badge.minimized")),
            header.showCommand === 3 && tag(t("badge.maximized")),
        ].filter(Boolean),
    );
}

function warnings(link) {
    return [
        hasHiddenArguments(link) && t("note.hiddenArguments"),
        link.warnings.length > 0 && [t("section.warnings"), ...link.warnings].join("\n"),
    ].filter(Boolean);
}

/** In place of the file. */
export function showMessage(title, { text = "", tone = "", isBusy = false } = {}) {
    byId("viewer").hidden = true;
    byId("message").hidden = false;
    byId("message").dataset.tone = tone;
    byId("message-busy").hidden = !isBusy;
    byId("message-title").textContent = title;
    byId("message-text").textContent = text;
}

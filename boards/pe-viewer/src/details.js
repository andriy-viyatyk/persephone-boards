// What else a compiler has left in the file: texts about the version, debug information, the tools that were used. And the manifest.

import { copyButton, element, note, section, sheet } from "./elements.js";
import { formatNumber, hex } from "./format.js";
import { t } from "./i18n.js";

export const hasDetails = ({ versionInfo, debug, richHeader }) => Boolean(Object.keys(versionInfo?.strings ?? {}).length || debug.length || richHeader?.entries.length);

export function showDetails({ versionInfo, debug, richHeader }) {
    const pdb = debug.find(({ pdbPath }) => pdbPath);
    return {
        content: sheet(
            ...section(t("section.version"), Object.entries(versionInfo?.strings ?? {})),
            ...section(t("section.debug"), [
                ["PDB path", pdb?.pdbPath],
                ["PDB age", pdb?.age],
                ["Entries", debug.map(({ typeName }) => typeName).join(", ")],
            ]),
            ...(richHeader?.entries.length ? [richTable(richHeader)] : []),
        ),
    };
}

function richTable({ key, entries }) {
    const row = (tag, cells) => element("tr", "", ...cells.map((cell) => element(tag, "", cell)));
    const table = element(
        "table", "pe-table",
        element("thead", "", row("th", ["Product ID", "Build", "Count"])),
        element("tbody", "", ...entries.map(({ prodId, buildId, count }) => row("td", [hex(prodId, 4), String(buildId), formatNumber(count)]))),
    );
    return element("section", "pe-section", element("h3", "", t("section.richHeader")), note(t("note.richHeader", { key })), table);
}

export function showManifest({ manifest }) {
    const content = element("pre", "pe-manifest", manifest);
    content.tabIndex = 0;
    return { content, tools: [copyButton(manifest)] };
}

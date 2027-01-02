// What is seen: the program with the list of its parts, the selected part, or a message in place of both.

import { fillIcons, List, Select, Splitter, startClearButtons, startTooltips } from "../lib/ui-kit/core.js";
import { hasDetails, showDetails, showManifest } from "./details.js";
import { byId, element } from "./elements.js";
import { showExports } from "./exports.js";
import { formatNumber } from "./format.js";
import { showHeaders } from "./headers.js";
import { t } from "./i18n.js";
import { showImports } from "./imports.js";
import { showOverview } from "./overview.js";
import { showSections } from "./sections.js";
import { showSignature } from "./signature.js";

const SIDE_WIDTH = 250;
const OVERVIEW = "overview";

/**
 * The parts of a file. `show` gets what the parser has read, and the hashes, and returns { content, tools?, summary?, dispose? }: what fills the
 * panel, and the controls and a short text for its bar. `count` is shown in the list. `isThere`: without it the part is always there.
 */
const PARTS = [
    { value: OVERVIEW, label: "tab.overview", show: showOverview },
    { value: "headers", label: "tab.headers", show: showHeaders },
    { value: "sections", label: "tab.sections", show: showSections, count: (pe) => pe.sections.length },
    { value: "imports", label: "tab.imports", show: showImports, count: (pe) => pe.imports.length },
    { value: "exports", label: "tab.exports", show: showExports, count: (pe) => pe.exports?.functions.length ?? 0 },
    { value: "signature", label: "tab.signature", show: showSignature },
    { value: "manifest", label: "section.manifest", show: showManifest, isThere: (pe) => Boolean(pe.manifest) },
    { value: "details", label: "tab.details", show: showDetails, isThere: hasDetails },
];

fillIcons();
startTooltips();
startClearButtons();

let pe;
let hashes;
/** Parts that were shown already, by their value. They stay as the user has left them. */
const shown = new Map();

// The same twice: the select is for a narrow window, which has no room for the list.
const list = new List({ label: t("section.file"), onChange: showPart });
const select = new Select({ label: t("section.file"), onChange: showPart });
byId("parts").append(list.mount());
byId("part-select").append(select.mount());

/** So wide as the user has left it; `onResize` gets each new width. */
export function startSplitter(width, onResize) {
    byId("side").after(new Splitter({ label: t("kit.resize"), size: width || SIDE_WIDTH, defaultSize: SIDE_WIDTH, min: 170, minOther: 320, onChange: onResize }).mount());
}

export const isFileShown = () => !byId("viewer").hidden;

/** The selected part stays, when the other file has it too. */
export function showFile(parsed, startedHashes, fileName) {
    for (const part of shown.values()) part.dispose?.();
    shown.clear();
    pe = parsed;
    hashes = startedHashes;
    byId("message").hidden = true;
    byId("viewer").hidden = false;
    showProgram(fileName);
    const items = PARTS.map(({ value, label, count, isThere }) => {
        const number = count?.(pe);
        return { value, label: t(label), name: value, trailing: number === undefined ? undefined : formatNumber(number), disabled: number === 0 || isThere?.(pe) === false };
    });
    const selected = items.find(({ value, disabled }) => value === list.value && !disabled)?.value ?? OVERVIEW;
    list.update({ items });
    select.update({ items });
    showPart(selected);
}

function showProgram(fileName) {
    const { FileDescription: description, ProductName: product, CompanyName: company } = pe.versionInfo?.strings ?? {};
    const name = description || product || fileName;
    byId("icon").hidden = !pe.iconDataUrl;
    byId("icon").src = pe.iconDataUrl ?? "";
    byId("name").textContent = name;
    byId("product").textContent = [product, company].find((text) => text && text !== name) ?? "";
    const kinds = [pe.format.split(" ")[0], pe.coff.machineName.split(" ")[0], pe.security.isDll && "DLL", pe.isDotNet && ".NET"];
    byId("kinds").replaceChildren(...kinds.filter(Boolean).map((kind) => element("span", "pk-tag", kind)));
}

function showPart(value) {
    list.update({ value });
    select.update({ value });
    const { label, show } = PARTS.find((part) => part.value === value);
    byId("part-title").textContent = t(label);
    // The place first: a grid measures it when it is made.
    byId("part-content").replaceChildren();
    if (!shown.has(value)) shown.set(value, show(pe, hashes));
    const { content, tools = [], summary = "" } = shown.get(value);
    byId("part-summary").textContent = summary;
    byId("part-tools").replaceChildren(...tools);
    byId("part-content").append(content);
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

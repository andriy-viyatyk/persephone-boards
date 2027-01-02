// What most people want to know of a program, on one page.

import { icon } from "../lib/ui-kit/core.js";
import { element, entropyMeter, errorText, note, section, sheet, value } from "./elements.js";
import { formatBytes, formatDate } from "./format.js";
import { t } from "./i18n.js";

export function showOverview(pe, hashes) {
    const strings = pe.versionInfo?.strings ?? {};
    const fixed = pe.versionInfo?.fixed;
    const warnings = [
        pe.packerHints.length && t("badge.packed", { hints: pe.packerHints.join(", ") }),
        pe.highEntropyExec && t("note.highEntropy"),
    ].filter(Boolean);
    return {
        content: sheet(
            ...warnings.map((text) => note(text, true)),
            ...section(t("section.file"), [
                [t("field.type"), typeText(pe)],
                [t("field.description"), strings.FileDescription],
                [t("field.fileVersion"), fixed?.fileVersion ?? strings.FileVersion],
                [t("field.product"), strings.ProductName],
                [t("field.productVersion"), fixed?.productVersion ?? strings.ProductVersion],
                [t("field.company"), strings.CompanyName],
                [t("field.copyright"), strings.LegalCopyright],
                [t("field.comments"), strings.Comments],
                [t("field.originalName"), strings.OriginalFilename],
                [t("field.internalName"), strings.InternalName],
                [t("field.size"), formatBytes(pe.file.size)],
                [t("field.compiled"), compiledText(pe.coff)],
                [t("field.entropy"), entropyMeter(pe.entropy)],
            ]),
            ...section(t("section.security"), protections(pe)),
            ...section(t("section.hashes"), [
                ["SHA-256", later(hashes.sha256)],
                ["SHA-1", later(hashes.sha1)],
                ["MD5", later(hashes.md5)],
                ["Imphash", pe.imphash && value(pe.imphash, "pe-code")],
            ]),
        ),
    };
}

function typeText({ isDotNet, security, optional }) {
    const type = security.isDll ? "type.dll" : { 1: "type.driver", 2: "type.windows", 3: "type.console" }[optional.subsystem] ?? "type.other";
    return (isDotNet ? ".NET · " : "") + t(type);
}

export const compiledText = ({ compileTime, isReproducible }) => (compileTime ? formatDate(compileTime) : isReproducible ? t("compiled.reproducible") : t("compiled.none"));

/** Only what this kind of file can have. */
function protections({ security, format, signature }) {
    const is64Bit = format.startsWith("PE32+");
    return [
        ["ASLR", security.aslr],
        ["High-entropy ASLR", is64Bit ? security.highEntropyVa : null],
        ["DEP", security.dep],
        ["Control Flow Guard", security.cfg],
        ["SafeSEH", security.safeSeh],
    ]
        .filter(([, isOn]) => isOn !== null)
        .map(([name, isOn]) => [name, onOrOff(isOn)])
        .concat([[t("section.signature"), t(signature.present ? "signature.present" : "signature.none")]]);
}

function onOrOff(isOn) {
    const node = element("span", "pe-state", icon(isOn ? "check" : "close"), t(isOn ? "state.on" : "state.off"));
    node.toggleAttribute("data-on", isOn);
    return node;
}

/** A hash that is still being calculated. */
function later(hash) {
    const node = element("div", "pe-muted", t("state.computing"));
    hash.then((text) => node.replaceWith(value(text, "pe-code")), (error) => (node.textContent = errorText(error)));
    return node;
}

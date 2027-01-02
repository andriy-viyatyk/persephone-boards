// The headers, field by field. Their names, and those of the flags, are those of the PE format in every language.

import { section, sheet } from "./elements.js";
import { formatBytes, formatNumber, hex } from "./format.js";
import { t } from "./i18n.js";
import { compiledText } from "./overview.js";

export function showHeaders({ coff, optional, format, dataDirectories }) {
    const flags = (names) => names.join(", ") || "—";
    return {
        content: sheet(
            ...section(t("section.coff"), [
                ["Machine", `${coff.machineName} · ${hex(coff.machine, 4)}`],
                ["Sections", formatNumber(coff.numberOfSections)],
                ["Timestamp", `${hex(coff.timeDateStamp, 8)} · ${compiledText(coff)}`],
                ["Characteristics", flags(coff.characteristicsFlags)],
            ]),
            ...section(t("section.optional"), [
                ["Magic", `${format} · ${hex(optional.magic)}`],
                ["Linker version", `${optional.majorLinkerVersion}.${optional.minorLinkerVersion}`],
                ["Entry point", hex(optional.addressOfEntryPoint, 8)],
                ["Image base", hex(optional.imageBase)],
                ["Section alignment", hex(optional.sectionAlignment)],
                ["File alignment", hex(optional.fileAlignment)],
                ["Size of image", formatBytes(optional.sizeOfImage)],
                ["Size of headers", formatBytes(optional.sizeOfHeaders)],
                ["Checksum", hex(optional.checkSum, 8)],
                ["Subsystem", `${optional.subsystemName} · ${optional.subsystem}`],
                ["OS version", optional.osVersion],
                ["Image version", optional.imageVersion],
                ["Subsystem version", optional.subsystemVersion],
                ["DLL characteristics", flags(optional.dllCharacteristicsFlags)],
            ]),
            ...section(t("section.directories"), dataDirectories.filter(({ rva, size }) => rva || size).map(({ name, rva, size }) => [name, `${hex(rva, 8)} · ${formatBytes(size)}`])),
        ),
    };
}

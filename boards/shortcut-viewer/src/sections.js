// What was read, as names with their values. A section without anything in it isn't there.

import { code, element, section, tags, value, word } from "./elements.js";
import { formatBytes, formatDate, formatDosDate, hex } from "./format.js";
import { t } from "./i18n.js";
import { hotKeyName, isAddress, networkName, parentFolder, shellObjectName, targetKind, targetLine, windowName } from "./names.js";

/** In the order of what most people look for. */
export const sections = (link) => [shortcut, target, location, items, properties, tracking, consoleWindow, other, flags].flatMap((show) => show(link));

const blockOf = ({ extra }, kind) => extra.blocks.find((block) => block.kind === kind);

/** What the tab “Shortcut” of the Properties dialog has. */
function shortcut(link) {
    const { flags: flag, header, strings, target: { advertised, path, shellObject } } = link;
    const isFile = path && !advertised && !isAddress(path);
    return section(t("section.shortcut"), [
        [t("field.targetType"), word(targetKind(link))],
        [t("field.targetLocation"), isFile && code(parentFolder(path))],
        [t("field.target"), code(targetLine(link)) ?? word(advertised ? t("value.advertisedTarget") : shellObject ? shellObjectName(shellObject) : t("value.none"))],
        [t("field.startIn"), code(strings.workingDir)],
        [t("field.hotKey"), word(hotKeyName(header.hotKey))],
        [t("field.run"), word(windowName(header.showCommand))],
        [t("field.comment"), strings.name],
        [t("field.icon"), iconOf(link)],
        [t("field.runAsAdmin"), yesOrNo(flag.RunAsUser)],
        [t("field.separateMemory"), flag.RunInSeparateProcess && yesOrNo(true)],
    ].map(([name, content]) => [name, content || undefined]));
}

function iconOf(link) {
    const path = blockOf(link, "iconEnvironment")?.target || link.strings.iconLocation;
    if (!path) return word(t("value.ownIcon"));
    return code(path, link.header.iconIndex ? t("value.icon", { index: link.header.iconIndex }) : "");
}

const yesOrNo = (isOn) => word(t(isOn ? "value.yes" : "value.no"));

/** What the file says about its target. Paths are there only when “Target” doesn't say the same. */
function target(link) {
    const { header, strings, target: { advertised, path, environmentPath } } = link;
    const known = blockOf(link, "knownFolder");
    const special = blockOf(link, "specialFolder");
    const hasFacts = Boolean(header.created || header.modified || header.accessed || header.targetSize);
    return section(t("section.target"), [
        [t(advertised ? "field.iconPath" : "field.path"), advertised || environmentPath || strings.arguments ? code(path) : undefined],
        [t("field.environmentPath"), advertised ? code(environmentPath) : undefined],
        [t("field.arguments"), code(strings.arguments)],
        [t("field.relativePath"), code(strings.relativePath)],
        [t("field.knownFolder"), known?.name ?? special?.name ?? (known && code(`{${known.id}}`))],
        [t("field.size"), hasFacts && !(header.fileAttributes & 0x10) ? formatBytes(header.targetSize) : undefined],
        [t("field.created"), formatDate(header.created)],
        [t("field.modified"), formatDate(header.modified)],
        [t("field.accessed"), formatDate(header.accessed)],
        [t("field.attributes"), tags(header.attributeNames)],
    ], { note: hasFacts ? t("section.target.note") : "" });
}

function location({ linkInfo }) {
    if (!linkInfo) return [];
    const { volume, localBasePath, network, commonPathSuffix } = linkInfo;
    const serial = volume && hex(volume.serialNumber, 8).slice(2);
    return section(t("section.location"), [
        [t("field.driveType"), volume && word(t(`drive.${volume.driveType <= 6 ? volume.driveType : 0}`))],
        [t("field.volumeLabel"), volume?.label],
        [t("field.serialNumber"), serial && code(`${serial.slice(0, 4)}-${serial.slice(4)}`)],
        [t("field.localPath"), commonPathSuffix ? code(localBasePath) : undefined], // otherwise it is the target
        [t("field.networkShare"), code(network?.netName)],
        [t("field.device"), network?.deviceName],
        [t("field.providerType"), network?.providerType == null ? undefined : networkName(network.providerType)],
        [t("field.pathSuffix"), code(commonPathSuffix)],
    ]);
}

const items = ({ idList }) => section(t("section.idList"), (idList?.items ?? []).map(itemRow));

function itemRow(item) {
    const { kind, type, clsid, name, fileSize, modified } = item;
    const facts = [kind === "file" && formatBytes(fileSize), formatDosDate(modified)].filter(Boolean).join(" · ");
    const text = name || (clsid && `{${clsid}}`);
    return [kind === "other" ? t("item.other", { type: hex(type, 2) }) : t(`item.${kind}`), text ? value(text, { more: facts }) : word(t("value.none"))];
}

function properties({ extra }) {
    const all = extra.blocks.filter((block) => block.kind === "propertyStore").flatMap((block) => block.properties);
    return section(t("section.properties"), all.map(({ name, formatId, key, value: content }) => [name || `{${formatId}} ${key}`, propertyValue(content)]));
}

function propertyValue(content) {
    if (content === null || content === "") return word(t("value.none"));
    if (content instanceof Date) return formatDate(content) ?? word(t("value.none"));
    return typeof content === "boolean" ? yesOrNo(content) : code(String(content));
}

function tracking(link) {
    const tracker = blockOf(link, "tracker");
    if (!tracker) return [];
    const { machineId, mac, objectTime, volumeId, objectId, birthVolumeId, birthObjectId } = tracker;
    return section(t("section.tracking"), [
        [t("field.machine"), code(machineId)],
        [t("field.mac"), code(mac)],
        [t("field.objectCreated"), formatDate(objectTime)],
        [t("field.volumeId"), code(`{${volumeId}}`)],
        [t("field.objectId"), code(`{${objectId}}`)],
        [t("field.birthVolumeId"), birthVolumeId === volumeId ? undefined : code(`{${birthVolumeId}}`)],
        [t("field.birthObjectId"), birthObjectId === objectId ? undefined : code(`{${birthObjectId}}`)],
    ], { note: t("section.tracking.note") });
}

function consoleWindow(link) {
    const block = blockOf(link, "console");
    if (!block) return [];
    const height = block.fontSize >>> 16;
    const options = ["fullScreen", "quickEdit", "insertMode", "autoPosition"].filter((name) => block[name]).map((name) => t(`console.${name}`));
    if (block.historyNoDup) options.push(t("console.noDuplicates"));
    return section(t("section.console"), [
        [t("field.font"), block.faceName && block.faceName + (height ? `, ${height} px` : "")],
        [t("field.colors"), colorsOf(block)],
        [t("field.bufferSize"), block.bufferSize.join(" × ")],
        [t("field.windowSize"), block.windowSize.join(" × ")],
        [t("field.windowOrigin"), block.autoPosition ? undefined : block.windowOrigin.join(", ")],
        [t("field.cursorSize"), t("console.cursor", { size: block.cursorSize })],
        [t("field.history"), t("console.history", { buffers: block.historyBuffers, size: block.historyBufferSize })],
        [t("field.options"), tags(options)],
    ]);
}

/** A sample in the colours of the window, and all sixteen that it has. */
function colorsOf({ colors, fillAttributes }) {
    const css = (index) => `rgb(${colors[index].join(" ")})`;
    const sample = element("span", "sv-code", "C:\\>");
    sample.style.color = css(fillAttributes & 15);
    sample.style.background = css((fillAttributes >> 4) & 15);
    const all = colors.map((color, index) => {
        const node = element("span");
        node.style.background = css(index);
        node.title = "#" + color.map((part) => part.toString(16).toUpperCase().padStart(2, "0")).join("");
        return node;
    });
    return element("div", "sv-colors", sample, ...all);
}

function other({ extra, trailingSize }) {
    const rows = {
        codePage: ({ codePage }) => [t("field.codePage"), String(codePage)],
        darwin: ({ id }) => [t("field.darwinId"), code(id)],
        shim: ({ layer }) => [t("field.shimLayer"), code(layer)],
    };
    const unknown = ({ signature, size }) => [t("field.unknownBlock", { signature: hex(signature, 8) }), word(formatBytes(size))];
    return section(t("section.other"), [
        ...extra.blocks.filter(({ kind }) => kind in rows).map((block) => rows[block.kind](block)),
        ...extra.blocks.filter(({ kind }) => kind === "vistaIdList").flatMap((block) => block.items.map(itemRow)),
        ...extra.blocks.filter(({ kind }) => kind === "unknown" || kind === "unreadable").map(unknown),
        [t("field.trailing"), trailingSize ? word(formatBytes(trailingSize)) : undefined],
    ]);
}

const flags = ({ header, fileSize }) => section(t("section.flags"), [
    ["", tags(header.flagNames)],
    [t("field.flagsValue"), code(hex(header.flags, 8))],
    [t("field.shortcutFile"), word(formatBytes(fileSize))],
]);

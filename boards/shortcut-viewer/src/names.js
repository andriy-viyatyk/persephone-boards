// The words for what the file has as numbers and flags.

import { hex } from "./format.js";
import { t } from "./i18n.js";

const PROGRAMS = /^(exe|com|bat|cmd|msc|cpl|scr|ps1|vbs|js|msi)$/i;
const ADDRESS = /^[a-z][a-z0-9+.-]*:\/\//i;
const SHOWN_IN_WINDOWS = 260; // characters of the target that the Properties dialog shows

const KEYS = {
    0x08: "Backspace", 0x09: "Tab", 0x0d: "Enter", 0x13: "Pause", 0x1b: "Esc", 0x20: "Space",
    0x21: "Page Up", 0x22: "Page Down", 0x23: "End", 0x24: "Home", 0x25: "Left", 0x26: "Up",
    0x27: "Right", 0x28: "Down", 0x2d: "Insert", 0x2e: "Delete", 0x6a: "Num *", 0x6b: "Num +",
    0x6d: "Num -", 0x6e: "Num .", 0x6f: "Num /", 0x90: "Num Lock", 0x91: "Scroll Lock",
    0xba: ";", 0xbb: "=", 0xbc: ",", 0xbd: "-", 0xbe: ".", 0xbf: "/", 0xc0: "`", 0xdb: "[",
    0xdc: "\\", 0xdd: "]", 0xde: "'",
};

// WNNC_NET_* in wnnc.h of the Windows SDK.
const NETWORKS = {
    0x00020000: "Microsoft Windows Network (SMB)", 0x002e0000: "WebDAV", 0x00360000: "Remote Desktop", 0x003b0000: "DFS",
    0x003f0000: "VMware", 0x00420000: "NFS", 0x00430000: "Google Drive", 0x00480000: "9P (WSL)",
};

export const fileName = (path) => path.split(/[\\/]/).at(-1) || path;

export const parentFolder = (path) => path.match(/^(.+)[\\/][^\\/]+$/)?.[1].replace(/^([a-z]:)$/i, "$1\\");

export const isAddress = (path) => ADDRESS.test(path);

export const networkName = (type) => NETWORKS[type] ?? hex(type, 8);

export const shellObjectName = (names) => t("value.shellObject", { name: names.join(" › ") });

/** What the Properties dialog calls “Target type”. */
export function targetKind({ header, target }) {
    const { advertised, path, shellObject } = target;
    if (advertised) return t("kind.advertised");
    if (!path) return t(shellObject ? "kind.shellObject" : "kind.unknown");
    if (isAddress(path)) return t("kind.webLink");
    if (header.fileAttributes & 0x10) return t("kind.folder");
    const extension = fileName(path).match(/\.([^.]+)$/)?.[1];
    if (!extension) return t("kind.file");
    return PROGRAMS.test(extension) ? `${t("kind.application")} (.${extension.toLowerCase()})` : t("kind.typedFile", { ext: extension.toUpperCase() });
}

/** The box “Target” of the Properties dialog: the path, in quotes when it has a space, and the arguments. */
export function targetLine({ target, strings }) {
    const path = target.environmentPath || target.path;
    if (target.advertised || !path) return undefined;
    const quoted = /\s/.test(path) && !/^".*"$/.test(path) ? `"${path}"` : path;
    return strings.arguments ? `${quoted} ${strings.arguments}` : quoted;
}

/** Whether there is more than the Properties dialog shows, or a gap that moves the rest out of sight. */
export function hasHiddenArguments({ target, strings }) {
    const text = strings.arguments ?? "";
    return /\s{10,}|[\n\r]/.test(text) || (text !== "" && (targetLine({ target, strings })?.length ?? text.length) > SHOWN_IN_WINDOWS);
}

export function hotKeyName(hotKey) {
    if (!hotKey) return t("value.notSet");
    const { key, modifiers } = hotKey;
    return [modifiers & 2 && "Ctrl", modifiers & 4 && "Alt", modifiers & 1 && "Shift", keyName(key)].filter(Boolean).join(" + ");
}

function keyName(key) {
    if ((key >= 0x30 && key <= 0x39) || (key >= 0x41 && key <= 0x5a)) return String.fromCharCode(key);
    if (key >= 0x70 && key <= 0x87) return `F${key - 0x6f}`;
    if (key >= 0x60 && key <= 0x69) return `Num ${key - 0x60}`;
    return KEYS[key] ?? hex(key, 2);
}

export function windowName(showCommand) {
    if (showCommand === 1) return t("run.normal");
    if (showCommand === 3) return t("run.maximized");
    return [2, 6, 7].includes(showCommand) ? t("run.minimized") : t("run.other", { value: showCommand });
}

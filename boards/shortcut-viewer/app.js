// Shortcut Viewer — a "simple" custom-editor board for Windows shortcuts (.lnk).
//
// Persephone hands us a file PATH; we read the bytes, parse them with lnk-parser.js (offline,
// no network) and render one read-only page: what Windows' Properties → Shortcut tab shows,
// then everything else the file records. Untrusted strings only ever reach the DOM as text nodes.

const P = window.persephone;
const t = (key, params) => P.i18n.t(key, params);
const numberFormat = new Intl.NumberFormat(P.locale.code);
const dateFormat = new Intl.DateTimeFormat(P.locale.code, { dateStyle: "medium", timeStyle: "medium" });

const nameEl = document.getElementById("name");
const reloadBtn = document.getElementById("reload");
const stateEl = document.getElementById("state");
const panelEl = document.getElementById("panel");

document.title = t("document.title");
nameEl.textContent = t("document.title");
reloadBtn.title = t("toolbar.reload.title");

let currentPath = "";

// ── DOM helpers ─────────────────────────────────────────────────────────────────────────────

function el(tag, props, ...children) {
    const e = document.createElement(tag);
    if (props) {
        for (const k in props) {
            const v = props[k];
            if (v == null) continue;
            if (k === "class") e.className = v;
            else if (k.startsWith("on")) e.addEventListener(k.slice(2).toLowerCase(), v);
            else e.setAttribute(k, v);
        }
    }
    for (const c of children.flat()) {
        if (c == null || c === false) continue;
        e.appendChild(typeof c === "object" ? c : document.createTextNode(String(c)));
    }
    return e;
}

// Rows whose value is null/undefined/"" are skipped, so a card lists only what the file has.
function kv(rows) {
    const table = el("table", { class: "kv" });
    for (const [k, v] of rows) {
        if (v == null || v === "") continue;
        table.appendChild(el("tr", null, el("th", null, k), withCopyButton(el("td", null, v))));
    }
    return table.rows.length ? table : null;
}

function dataTable(headers, rows) {
    return el("table", { class: "data" },
        el("thead", null, el("tr", null, ...headers.map((h) => el("th", null, h)))),
        el("tbody", null, ...rows.map((r) => el("tr", null, ...r.map((c) => withCopyButton(el("td", null, c == null ? t("value.none") : c)))))));
}

function card(title, ...body) {
    const content = body.filter(Boolean);
    if (!content.length) return null;
    return el("section", { class: "card" }, el("h3", null, title), ...content);
}

function chip(text, kind) {
    return el("span", { class: "chip" + (kind ? " " + kind : "") }, text);
}

// Agent Chat's copy and copied icons (boards/claude-agent/app.js).
const COPY_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5"/></svg>';
const COPIED_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7"/></svg>';

// A value the user may want to paste elsewhere: monospace text marked with data-copy. The cell that
// holds it gets a copy button at its end (withCopyButton), shown while the pointer is over the row.
function code(text) {
    if (text == null || text === "") return null;
    const value = String(text);
    return el("span", { class: "mono", "data-copy": value }, value);
}

function copyButton(value) {
    const button = el("button", { class: "copy-btn", type: "button", title: t("copy.title"), "aria-label": t("copy.title") });
    button.innerHTML = COPY_ICON; // static markup, no file data
    button.addEventListener("click", async (event) => {
        event.stopPropagation();
        if (!(await copy(value))) return;
        button.innerHTML = COPIED_ICON;
        button.classList.add("copied");
        setTimeout(() => { button.innerHTML = COPY_ICON; button.classList.remove("copied"); }, 1200);
    });
    return button;
}

function withCopyButton(cell) {
    const marked = cell.querySelector("[data-copy]");
    if (marked) cell.appendChild(copyButton(marked.dataset.copy));
    return cell;
}

async function copy(text) {
    try {
        try { await navigator.clipboard.writeText(text); } catch { await P.clipboard.writeText(text); }
        return true;
    } catch (err) {
        P.notify(t("toast.copy.error", { error: err && err.message ? err.message : err }), "error");
        return false;
    }
}

// ── formatters ──────────────────────────────────────────────────────────────────────────────

const hex = (n, pad) => "0x" + (n >>> 0).toString(16).toUpperCase().padStart(pad || 0, "0");

function formatDate(d) {
    if (!d || isNaN(d.getTime())) return null;
    return dateFormat.format(d);
}

// Shell items store FAT date/time converted from the file's UTC time, not local time.
function formatDosDate(d) {
    if (!d) return null;
    return formatDate(new Date(Date.UTC(d.year, d.month - 1, d.day, d.hour, d.min, d.sec)));
}

function formatBytes(n) {
    if (n == null) return null;
    if (n < 1024) return t("value.bytes", { size: numberFormat.format(n) });
    const units = ["KB", "MB", "GB"];
    let v = n, i = -1;
    do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
    return v.toFixed(v < 10 ? 2 : 1) + " " + units[i] + " (" + t("value.bytes", { size: numberFormat.format(n) }) + ")";
}

function fileName(p) {
    const parts = String(p).split(/[\\/]/);
    return parts[parts.length - 1] || p;
}

function parentFolder(p) {
    const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
    return i > 0 ? p.slice(0, i) : null;
}

// Virtual-key code → the key name Windows shows in the "Shortcut key" box.
function keyName(vk) {
    if ((vk >= 0x30 && vk <= 0x39) || (vk >= 0x41 && vk <= 0x5a)) return String.fromCharCode(vk);
    if (vk >= 0x70 && vk <= 0x87) return "F" + (vk - 0x6f);
    if (vk >= 0x60 && vk <= 0x69) return "Num " + (vk - 0x60);
    const named = {
        0x08: "Backspace", 0x09: "Tab", 0x0d: "Enter", 0x13: "Pause", 0x1b: "Esc", 0x20: "Space",
        0x21: "Page Up", 0x22: "Page Down", 0x23: "End", 0x24: "Home", 0x25: "Left", 0x26: "Up",
        0x27: "Right", 0x28: "Down", 0x2d: "Insert", 0x2e: "Delete", 0x6a: "Num *", 0x6b: "Num +",
        0x6d: "Num -", 0x6e: "Num .", 0x6f: "Num /", 0x90: "Num Lock", 0x91: "Scroll Lock",
        0xba: ";", 0xbb: "=", 0xbc: ",", 0xbd: "-", 0xbe: ".", 0xbf: "/", 0xc0: "`", 0xdb: "[",
        0xdc: "\\", 0xdd: "]", 0xde: "'",
    };
    return named[vk] || hex(vk, 2);
}

function formatHotKey(hk) {
    if (!hk) return t("value.notSet");
    const parts = [];
    if (hk.modifiers & 0x02) parts.push("Ctrl");
    if (hk.modifiers & 0x04) parts.push("Alt");
    if (hk.modifiers & 0x01) parts.push("Shift");
    parts.push(keyName(hk.key));
    return parts.join(" + ");
}

function runMode(showCommand) {
    if (showCommand === 1) return t("run.normal");
    if (showCommand === 3) return t("run.maximized");
    if (showCommand === 7 || showCommand === 2 || showCommand === 6) return t("run.minimized");
    return t("run.other", { value: showCommand });
}

function shellObjectName(item) {
    return item.name ? t("value.shellObject", { name: item.name }) : t("value.unknownShellObject", { clsid: "{" + item.clsid + "}" });
}

// What the Properties dialog calls "Target type".
function targetKind(lnk) {
    const target = lnk.target;
    if (target.advertised) return t("kind.advertised");
    if (target.path && /^[a-z][a-z0-9+.-]*:\/\//i.test(target.path)) return t("kind.webLink");
    if (!target.path) return target.shellObject ? t("kind.shellObject") : t("kind.unknown");
    if (lnk.header.fileAttributes & 0x10) return t("kind.folder");
    const ext = (fileName(target.path).match(/\.([^.]+)$/) || [])[1];
    if (!ext) return t("kind.file");
    if (/^(exe|com|bat|cmd|msc|cpl|scr|ps1|vbs|js|msi)$/i.test(ext)) return t("kind.application") + " (." + ext.toLowerCase() + ")";
    return t("kind.typedFile", { ext: ext.toUpperCase() });
}

// The "Target" box: the program path (quoted when it contains a space) followed by its arguments,
// written with the environment variables when the shortcut stores them.
function targetLine(lnk) {
    if (lnk.target.advertised) return null;
    const path = lnk.target.environmentPath || lnk.target.path;
    if (!path) return null;
    const shown = /\s/.test(path) && !/^".*"$/.test(path) ? '"' + path + '"' : path;
    return lnk.strings.arguments ? shown + " " + lnk.strings.arguments : shown;
}

// ── state overlay ───────────────────────────────────────────────────────────────────────────

function showState(message, isError) {
    stateEl.textContent = message;
    stateEl.classList.toggle("error", !!isError);
    stateEl.classList.add("show");
    panelEl.textContent = "";
}
function hideState() { stateEl.classList.remove("show", "error"); }

// ── cards ───────────────────────────────────────────────────────────────────────────────────

const LINK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 15l6-6"/><path d="M10 9h5v5"/></svg>';

function buildIdentity(lnk) {
    const icon = el("div", { class: "id-icon" });
    icon.innerHTML = LINK_ICON; // static markup, no file data
    const f = lnk.flags;
    const badges = el("div", { class: "badges" }, chip(targetKind(lnk), "info"));
    if (f.RunAsUser) badges.appendChild(chip(t("badge.admin"), "warn"));
    if (lnk.linkInfo && lnk.linkInfo.network) badges.appendChild(chip(t("badge.network")));
    if (lnk.target.environmentPath) badges.appendChild(chip(t("badge.environment")));
    if (lnk.header.showCommand === 7) badges.appendChild(chip(t("badge.minimized")));
    if (lnk.header.showCommand === 3) badges.appendChild(chip(t("badge.maximized")));

    const subtitle = lnk.target.advertised ? t("value.advertisedTarget")
        : lnk.target.path || (lnk.target.shellObject ? shellObjectName(lnk.target.shellObject) : null);
    return el("section", { class: "card" }, el("div", { class: "id-row" }, icon,
        el("div", { class: "id-text" },
            el("div", { class: "id-title" }, fileName(currentPath).replace(/\.lnk$/i, "")),
            subtitle ? el("div", { class: "id-sub" + (lnk.target.path && !lnk.target.advertised ? " mono" : "") }, subtitle) : null,
            badges)));
}

// "{location}, icon {index}" with only the location copyable.
function iconParts(location, index) {
    const text = t("value.iconIndex", { location: "\u0000", index });
    const [before, after] = text.split("\u0000");
    return [before, code(location), after];
}

function buildShortcut(lnk) {
    const s = lnk.strings;
    const path = lnk.target.path;
    const iconEnv = lnk.extra.blocks.find((b) => b.kind === "iconEnvironment");
    const iconLocation = (iconEnv && iconEnv.target) || s.iconLocation;
    const icon = iconLocation
        ? el("span", null, ...iconParts(iconLocation, lnk.header.iconIndex))
        : t("value.ownIcon");
    return card(t("section.shortcut"), kv([
        [t("field.targetType"), targetKind(lnk)],
        [t("field.targetLocation"), path && !lnk.target.advertised && !/^[a-z][a-z0-9+.-]*:\/\//i.test(path) ? code(parentFolder(path)) : null],
        [t("field.target"), code(targetLine(lnk))
            || (lnk.target.advertised ? t("value.advertisedTarget") : null)
            || (lnk.target.shellObject ? shellObjectName(lnk.target.shellObject) : t("value.none"))],
        [t("field.arguments"), lnk.target.advertised ? code(lnk.strings.arguments) : null],
        [t("field.startIn"), code(s.workingDir)],
        [t("field.hotKey"), formatHotKey(lnk.header.hotKey)],
        [t("field.run"), runMode(lnk.header.showCommand)],
        [t("field.comment"), s.name || null],
        [t("field.icon"), icon],
        [t("field.runAsAdmin"), lnk.flags.RunAsUser ? t("value.yes") : t("value.no")],
        [t("field.separateMemory"), lnk.flags.RunInSeparateProcess ? t("value.yes") : null],
    ]));
}

function buildTarget(lnk) {
    const h = lnk.header;
    const known = lnk.extra.blocks.find((b) => b.kind === "knownFolder");
    const special = lnk.extra.blocks.find((b) => b.kind === "specialFolder");
    const hasTimes = h.created || h.modified || h.accessed || h.targetSize;
    const table = kv([
        [lnk.target.advertised ? t("field.iconPath") : t("field.path"), code(lnk.target.path)],
        [t("field.environmentPath"), code(lnk.target.environmentPath)],
        [t("field.arguments"), code(lnk.strings.arguments)],
        [t("field.relativePath"), code(lnk.strings.relativePath)],
        [t("field.knownFolder"), known ? (known.name ? known.name + " " : "") + "{" + known.id + "}" : null],
        [t("field.specialFolder"), special ? "CSIDL " + special.id : null],
        [t("field.size"), hasTimes ? formatBytes(h.targetSize) : null],
        [t("field.created"), formatDate(h.created)],
        [t("field.modified"), formatDate(h.modified)],
        [t("field.accessed"), formatDate(h.accessed)],
        [t("field.attributes"), h.attributeNames.length ? el("div", { class: "chips" }, ...h.attributeNames.map((a) => chip(a))) : null],
    ]);
    return card(t("section.target"), table, hasTimes ? el("p", { class: "note" }, t("section.target.note")) : null);
}

const NETWORK_PROVIDERS = { 0x00020000: "Microsoft Windows Network (LANMAN)", 0x00170000: "NFS", 0x00300000: "WebDAV", 0x00430000: "RDP / Terminal Services" };

function buildLocation(lnk) {
    const li = lnk.linkInfo;
    if (!li) return null;
    const v = li.volume, n = li.network;
    const serial = v ? (v.serialNumber >>> 0).toString(16).toUpperCase().padStart(8, "0") : null;
    return card(t("section.location"), kv([
        [t("field.driveType"), v ? t("drive." + (v.driveType <= 6 ? v.driveType : 0)) : null],
        [t("field.volumeLabel"), v && v.label ? v.label : null],
        [t("field.serialNumber"), serial ? code(serial.slice(0, 4) + "-" + serial.slice(4)) : null],
        [t("field.localPath"), code(li.localBasePath)],
        [t("field.networkShare"), n ? code(n.netName) : null],
        [t("field.device"), n && n.deviceName ? n.deviceName : null],
        [t("field.providerType"), n && n.providerType != null ? (NETWORK_PROVIDERS[n.providerType] || hex(n.providerType, 8)) : null],
        [t("field.pathSuffix"), code(li.commonPathSuffix)],
    ]));
}

function itemKindLabel(item) {
    if (item.kind === "other") return t("item.other", { type: hex(item.type, 2) });
    return t("item." + item.kind);
}

function itemRows(items) {
    return items.map((item, i) => [
        String(i + 1),
        itemKindLabel(item),
        item.kind === "root" ? (item.name || "{" + item.clsid + "}") : (item.name ? code(item.name) : null),
        item.kind === "file" ? formatBytes(item.fileSize) : null,
        formatDosDate(item.modified),
    ]);
}

function buildIdList(lnk) {
    const items = (lnk.idList && lnk.idList.items) || [];
    if (!items.length) return null;
    return card(t("section.idList"), dataTable(
        [t("column.index"), t("column.kind"), t("column.name"), t("column.size"), t("column.modified")],
        itemRows(items)));
}

function buildTracking(lnk) {
    const tr = lnk.extra.blocks.find((b) => b.kind === "tracker");
    if (!tr) return null;
    return card(t("section.tracking"), kv([
        [t("field.machine"), code(tr.machineId)],
        [t("field.mac"), code(tr.mac)],
        [t("field.objectCreated"), formatDate(tr.objectTime)],
        [t("field.volumeId"), code("{" + tr.volumeId + "}")],
        [t("field.objectId"), code("{" + tr.objectId + "}")],
        [t("field.birthVolumeId"), tr.birthVolumeId !== tr.volumeId ? code("{" + tr.birthVolumeId + "}") : null],
        [t("field.birthObjectId"), tr.birthObjectId !== tr.objectId ? code("{" + tr.birthObjectId + "}") : null],
    ]), el("p", { class: "note" }, t("section.tracking.note")));
}

function propertyValue(value) {
    if (value == null) return null;
    if (value instanceof Date) return formatDate(value);
    if (typeof value === "boolean") return value ? t("value.yes") : t("value.no");
    return code(String(value));
}

function buildProperties(lnk) {
    const props = lnk.extra.blocks.filter((b) => b.kind === "propertyStore").flatMap((b) => b.properties);
    if (!props.length) return null;
    return card(t("section.properties"), dataTable(
        [t("column.property"), t("column.value")],
        props.map((p) => [
            p.name ? el("span", { title: "{" + p.formatId + "} " + p.key }, p.name) : el("span", { class: "mono" }, "{" + p.formatId + "} " + p.key),
            propertyValue(p.value),
        ])));
}

function buildConsole(lnk) {
    const c = lnk.extra.blocks.find((b) => b.kind === "console");
    if (!c) return null;
    const options = [
        c.fullScreen && t("console.fullScreen"), c.quickEdit && t("console.quickEdit"),
        c.insertMode && t("console.insertMode"), c.autoPosition && t("console.autoPosition"),
        c.historyNoDup && t("console.noDuplicates"),
    ].filter(Boolean);
    const fontHeight = (c.fontSize >>> 16) || null;
    return card(t("section.console"), kv([
        [t("field.font"), c.faceName ? c.faceName + (fontHeight ? ", " + fontHeight + " px" : "") : null],
        [t("field.bufferSize"), c.bufferSize.join(" × ")],
        [t("field.windowSize"), c.windowSize.join(" × ")],
        [t("field.windowOrigin"), c.autoPosition ? null : c.windowOrigin.join(", ")],
        [t("field.cursorSize"), t("console.cursor", { size: c.cursorSize })],
        [t("field.history"), t("console.history", { buffers: c.historyBuffers, size: c.historyBufferSize })],
        [t("field.options"), options.length ? el("div", { class: "chips" }, ...options.map((o) => chip(o))) : null],
    ]));
}

function buildOther(lnk) {
    const rows = [];
    for (const b of lnk.extra.blocks) {
        if (b.kind === "codePage") rows.push([t("field.codePage"), String(b.codePage)]);
        else if (b.kind === "darwin") rows.push([t("field.darwinId"), code(b.id)]);
        else if (b.kind === "shim") rows.push([t("field.shimLayer"), code(b.layer)]);
        else if (b.kind === "iconEnvironment") rows.push([t("field.iconEnvironment"), code(b.target)]);
        else if (b.kind === "unknown" || b.kind === "unreadable") rows.push([t("field.unknownBlock", { signature: hex(b.signature, 8) }), t("value.bytes", { size: numberFormat.format(b.size) })]);
    }
    const vista = lnk.extra.blocks.find((b) => b.kind === "vistaIdList");
    return card(t("section.other"), kv(rows),
        vista && vista.items.length ? dataTable(
            [t("column.index"), t("column.kind"), t("column.name"), t("column.size"), t("column.modified")],
            itemRows(vista.items)) : null);
}

function buildFlags(lnk) {
    const names = lnk.header.flagNames;
    return card(t("section.flags"),
        names.length ? el("div", { class: "chips" }, ...names.map((n) => chip(n))) : null,
        kv([
            [t("field.flagsValue"), code(hex(lnk.header.flags, 8))],
            [t("field.shortcutFile"), formatBytes(lnk.fileSize)],
        ]));
}

function buildWarnings(lnk) {
    if (!lnk.warnings.length) return null;
    return card(t("section.warnings"), el("ul", { class: "plain warn-text" }, ...lnk.warnings.map((w) => el("li", null, w))));
}

function render(lnk) {
    panelEl.textContent = "";
    panelEl.appendChild(el("div", { class: "cards" },
        buildIdentity(lnk),
        buildShortcut(lnk),
        buildTarget(lnk),
        buildLocation(lnk),
        buildIdList(lnk),
        buildProperties(lnk),
        buildTracking(lnk),
        buildConsole(lnk),
        buildOther(lnk),
        buildFlags(lnk),
        buildWarnings(lnk)));
}

// ── load ────────────────────────────────────────────────────────────────────────────────────

async function load() {
    try {
        const path = await P.getFilePath();
        currentPath = path || "";
        if (!currentPath) {
            nameEl.textContent = t("document.title");
            showState(t("state.noFile"));
            return;
        }
        nameEl.textContent = fileName(currentPath);
        reloadBtn.disabled = false;
        showState(t("state.loading"));

        const bytes = await P.readFile(currentPath, { encoding: "binary" });
        let lnk;
        try {
            lnk = window.LnkParser.parse(bytes);
        } catch (err) {
            if (err && err.message === "NOT_LNK") throw new Error(t("error.notLnk"));
            throw err;
        }
        hideState();
        render(lnk);
    } catch (err) {
        const message = err && err.message ? err.message : String(err);
        showState(t("state.openError") + "\n" + message, true);
        P.notify(t("toast.openError", { error: message }), "error");
    }
}

reloadBtn.addEventListener("click", load);
load();

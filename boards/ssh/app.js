"use strict";

const t = (key, params) => persephone.i18n.t(key, params);
const byId = (id) => document.getElementById(id);
const form = byId("connection-form");
const dialog = byId("connection-dialog");
const confirmDialog = byId("confirm-dialog");
const notice = byId("notice");
const STORAGE_KEY = "SSH_CONNECTIONS";
const TREE_TYPE = "ssh/connection";
const TREE_PROVIDER_INSTALLED = true;
const TERMINAL_CAPABILITY = "terminal.session";

let connections = [];
let storageReady = false;
let storageMalformed = false;
let currentId = null;
let originalAuthMethod = null;
let savedPassword = "";
let savedPassphrase = "";
let formRevision = 0;
let testBusy = false;
let pendingTrust = null;
let refreshPending = new Set();
let queuedConfirm = null;
const { AVGrid, showMenu } = window.AVGrid;
// Column order and widths survive a board reload in the board's persistent storage (board pages
// run in a non-persistent browser session, so localStorage would not).
const LAYOUT_KEY = "grid-layout";
const LAYOUT_SAVE_DELAY_MS = 300;
// A check in the icon column, not `selected`: a selected menu item opens highlighted, as if hovered.
const CHECK_ICON = "<svg viewBox=\"0 0 16 16\" width=\"14\" height=\"14\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"m3 8.5 3 3 7-7\"/></svg>";
let grid = null;
let layout = { order: [], widths: {} };
let layoutTimer = null;

function setNotice(message, kind = "") {
    notice.textContent = message || "";
    notice.className = `notice ${kind}`;
    notice.hidden = !message;
}

function errorText(error, fallbackKey = "errors.storage") {
    const code = error?.code;
    const keys = {
        "permission-denied": "errors.permission",
        "service-unavailable": "errors.serviceUnavailable",
        "host-key-untrusted": "errors.hostKeyUntrusted",
        "host-key-changed": "errors.hostKeyChanged",
        "auth-failed": "errors.authFailed",
        "host-unreachable": "errors.hostUnreachable",
        timeout: "errors.timeout",
        "invalid-key": "errors.invalidKey",
        "agent-unavailable": "errors.agentUnavailable",
        "invalid-connection": "errors.invalidConnection",
        "service-error": "errors.service",
        "board-vars-declined": "errors.varsDeclined",
        "board-vars-unavailable": "errors.varsUnavailable",
        "window-unavailable": "errors.varsUnavailable",
        "unknown-connection": "errors.unknownConnection",
        "invalid-path": "errors.invalidRemotePath",
        "invalid-href": "errors.invalidRemotePath",
    };
    return t(keys[code] || fallbackKey, { code: code || "unknown" });
}

function secretNames(id) {
    const token = String(id).toUpperCase().replaceAll("-", "_");
    return { password: `SSH_${token}_PASSWORD`, passphrase: `SSH_${token}_PASSPHRASE` };
}

function hasDeleteApi() {
    return typeof persephone.var?.delete === "function";
}

async function deleteSecret(name) {
    if (!hasDeleteApi()) throw Object.assign(new Error(t("errors.bridgeDelete")), { code: "bridge-too-old" });
    await persephone.var.delete(name);
}

function validateStartFolder(value) {
    if (value === "" || value === "/") return true;
    if (!value.startsWith("/") || value.includes("\\") || value.includes("\0")) return false;
    return value.slice(1).split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function validRecord(value) {
    return value && typeof value === "object" && typeof value.id === "string"
        && typeof value.name === "string" && typeof value.host === "string"
        && Number.isInteger(value.port) && value.port >= 1 && value.port <= 65535
        && typeof value.user === "string" && ["agent", "key", "password"].includes(value.authMethod)
        && typeof value.keyPath === "string" && typeof value.startFolder === "string"
        && typeof value.writable === "boolean"
        && (value.hostKey === null || (value.hostKey && typeof value.hostKey.algorithm === "string"
            && typeof value.hostKey.sha256 === "string"));
}

async function loadConnections() {
    storageReady = false;
    byId("retry-load").hidden = true;
    try {
        const raw = await persephone.var.get(STORAGE_KEY);
        if (raw === undefined || raw === null || raw === "") connections = [];
        else {
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed) || !parsed.every(validRecord)) throw new Error("invalid-json-shape");
            connections = parsed;
        }
        storageMalformed = false;
        storageReady = true;
        setNotice(hasDeleteApi() ? "" : t("errors.bridgeDelete"), hasDeleteApi() ? "" : "error");
        renderConnections();
    } catch (error) {
        if (error?.message === "invalid-json-shape" || error instanceof SyntaxError) {
            storageMalformed = true;
            setNotice(t("errors.malformed"), "error");
        } else setNotice(errorText(error), "error");
        byId("retry-load").hidden = false;
        renderConnections();
    }
}

function accessLabel(connection) { return t(connection.writable ? "states.writable" : "states.readOnly"); }
function hostKeyLabel(connection) { return t(connection.hostKey ? "states.trusted" : "states.untrusted"); }

function gridColumns() {
    const defs = [
        { key: "name", name: t("columns.name"), width: 200 },
        { key: "host", name: t("fields.host"), width: 220 },
        { key: "port", name: t("fields.port"), width: 70, dataType: "number" },
        { key: "user", name: t("fields.user"), width: 130 },
        { key: "authMethod", name: t("columns.authMethod"), width: 130, formatValue: (_, c) => t(`auth.${c.authMethod}`) },
        { key: "startFolder", name: t("columns.startFolder"), width: 170, formatValue: (_, c) => c.startFolder || "~" },
        { key: "hostKey", name: t("columns.hostKey"), width: 110, dataType: "string", formatValue: (_, c) => hostKeyLabel(c),
            sortValue: (c) => hostKeyLabel(c), cellClass: (cell) => cell.row.hostKey ? undefined : "conn-warning" },
        { key: "writable", name: t("columns.access"), width: 110, dataType: "string", align: "left", formatValue: (_, c) => accessLabel(c) },
    ];
    for (const column of defs) {
        const width = layout.widths[column.key];
        if (Number.isFinite(width) && width > 0) column.width = width;
    }
    const rank = (key) => { const index = layout.order.indexOf(key); return index < 0 ? Number.MAX_SAFE_INTEGER : index; };
    return defs.map((column, index) => ({ column, index }))
        .sort((a, b) => rank(a.column.key) - rank(b.column.key) || a.index - b.index)
        .map(({ column }) => column);
}

function saveLayoutSoon() {
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => { persephone.storage.set(LAYOUT_KEY, layout).catch(() => {}); }, LAYOUT_SAVE_DELAY_MS);
}

async function loadLayout() {
    try {
        const saved = await persephone.storage.get(LAYOUT_KEY);
        if (saved && Array.isArray(saved.order) && saved.widths && typeof saved.widths === "object") {
            layout = { order: saved.order.filter((key) => typeof key === "string"), widths: { ...saved.widths } };
        }
    } catch { /* first run or storage unavailable: default layout */ }
}

function openOrTest(connection) {
    // Without a trusted host key the tree cannot open; the editor's test is where the key is trusted.
    if (connection.hostKey) openTree(connection);
    else openForm(connection, true);
}

function menuItems(event) {
    const connection = event.row;
    if (event.target !== "cell" || !connection) return [];
    const items = [
        { id: "ssh-open", label: t("actions.open"), disabled: !TREE_PROVIDER_INSTALLED || !connection.hostKey, onClick: () => openTree(connection) },
        { id: "ssh-terminal", label: t("actions.openTerminal"), disabled: !connection.hostKey, onClick: () => openTerminal(connection) },
        { id: "ssh-edit", label: t("actions.edit"), onClick: () => openForm(connection) },
        { id: "ssh-test", label: t("actions.test"), onClick: () => openForm(connection, true) },
        { id: "ssh-writable", label: t("fields.writable"), icon: connection.writable ? CHECK_ICON : undefined, startGroup: true, onClick: () => toggleWritable(connection) },
    ];
    if (refreshPending.has(connection.id)) items.push({ id: "ssh-retry-refresh", label: t("actions.retryRefresh"), onClick: () => refreshTree(connection) });
    return items;
}

function showGridMenu(event, items) {
    // Keep copy and delete from the grid's own items; paste and insert never apply to this list.
    // Delete is relabelled because the grid's own label is English-only.
    const own = items.filter((item) => item.id?.startsWith("ssh-"));
    const kept = items.filter((item) => ["avg-copy", "avg-copy-as", "avg-delete-rows"].includes(item.id));
    const copy = kept.find((item) => item.id === "avg-copy");
    if (copy) copy.startGroup = true;
    const remove = kept.find((item) => item.id === "avg-delete-rows");
    if (remove) { remove.label = t("actions.delete"); remove.startGroup = true; remove.disabled = !hasDeleteApi(); }
    const all = [...own, ...kept];
    if (all.length) showMenu({ anchor: { x: event.x, y: event.y }, items: all });
}

function createGrid() {
    grid = AVGrid.create("#grid", {
        rows: connections,
        columns: gridColumns(),
        getRowKey: (connection) => connection.id,
        name: "connections",
        injectStyles: false,
        canDeleteRows: true,
        filterBar: true,
        rowClass: (row) => refreshPending.has(row.row.id) ? "conn-pending" : undefined,
        onCellDoubleClick: (cell) => openOrTest(cell.row),
        getContextMenuItems: menuItems,
        onGridContextMenu: showGridMenu,
        onDeleteRows: (event) => { deleteConnections(event.rows); return false; },
        onColumnResize: (key, width) => { layout.widths[key] = Math.round(width); saveLayoutSoon(); },
        onColumnsChange: (columns) => {
            const order = columns.map((column) => String(column.key));
            if (order.join() !== layout.order.join()) { layout.order = order; saveLayoutSoon(); }
        },
    });
}

function renderConnections() {
    byId("add-button").disabled = !storageReady;
    if (grid) { grid.setRows(storageReady ? connections : []); grid.refresh(); }
    const empty = byId("empty-state");
    if (!storageReady) empty.textContent = storageMalformed ? t("errors.malformed") : t("states.loading");
    else empty.textContent = t("connections.empty");
    empty.hidden = storageReady && connections.length > 0;
}

function showDialog(target) {
    if (!target.open) target.showModal();
}

function closeForm() {
    if (dialog.open) dialog.close();
    currentId = null;
    pendingTrust = null;
    form.reset();
    byId("test-result").hidden = true;
    byId("form-error").hidden = true;
}

function updateAuthFields() {
    const method = form.elements.authMethod.value;
    document.querySelectorAll(".auth-key").forEach((element) => { element.hidden = method !== "key"; });
    document.querySelectorAll(".auth-password").forEach((element) => { element.hidden = method !== "password"; });
    document.querySelectorAll(".secret-clear").forEach((element) => { element.hidden = method !== originalAuthMethod; });
}

async function openForm(connection = null, runTest = false) {
    if (!storageReady || storageMalformed) return;
    form.reset();
    currentId = connection?.id || null;
    originalAuthMethod = connection?.authMethod || null;
    savedPassword = "";
    savedPassphrase = "";
    pendingTrust = null;
    formRevision = 0;
    byId("form-error").hidden = true;
    byId("test-result").hidden = true;
    byId("dialog-title").textContent = t(connection ? "dialog.editTitle" : "dialog.addTitle");
    if (connection) {
        Object.entries({ name: connection.name, host: connection.host, port: connection.port, user: connection.user,
            authMethod: connection.authMethod, keyPath: connection.keyPath, startFolder: connection.startFolder,
            writable: connection.writable }).forEach(([key, value]) => { form.elements[key].value = value; });
        try {
            const vars = secretNames(connection.id);
            if (connection.authMethod === "password") savedPassword = (await persephone.var.get(vars.password)) || "";
            if (connection.authMethod === "key") savedPassphrase = (await persephone.var.get(vars.passphrase)) || "";
        } catch (error) {
            setNotice(errorText(error), "error");
            return;
        }
    } else {
        form.elements.port.value = "22";
        form.elements.writable.checked = false;
    }
    form.elements.password.placeholder = connection?.authMethod === "password" ? t("fields.secretUnchanged") : t("fields.secretEnter");
    form.elements.passphrase.placeholder = connection?.authMethod === "key" ? t("fields.secretUnchanged") : t("fields.secretEnter");
    updateAuthFields();
    showDialog(dialog);
    if (runTest) await testConnection();
}

function formValues() {
    const method = form.elements.authMethod.value;
    const rawPort = form.elements.port.value.trim();
    const port = Number(rawPort);
    const sameMethod = method === originalAuthMethod;
    const clearPassword = sameMethod && form.elements.clearPassword.checked;
    const clearPassphrase = sameMethod && form.elements.clearPassphrase.checked;
    const password = method === "password"
        ? (form.elements.password.value || (sameMethod && !clearPassword ? savedPassword : "")) : "";
    const passphrase = method === "key"
        ? (form.elements.passphrase.value || (sameMethod && !clearPassphrase ? savedPassphrase : "")) : "";
    return {
        id: currentId,
        name: form.elements.name.value.trim(),
        host: form.elements.host.value.trim(),
        port,
        user: form.elements.user.value.trim(),
        authMethod: method,
        keyPath: form.elements.keyPath.value.trim(),
        startFolder: form.elements.startFolder.value.trim(),
        writable: form.elements.writable.checked,
        password,
        passphrase,
        clearPassword,
        clearPassphrase,
    };
}

function validateValues(value, forTest = false) {
    if (!value.name || !value.host || !value.user) return t("errors.required");
    if (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535) return t("errors.port");
    if (!validateStartFolder(value.startFolder)) return t("errors.startFolder");
    if (value.authMethod === "key" && !value.keyPath) return t("errors.keyPath");
    if (value.authMethod === "password" && !value.password
        && (forTest || !currentId || originalAuthMethod !== "password" || !value.clearPassword)) return t("errors.passwordRequired");
    return "";
}

function recordFrom(value, hostKey) {
    const record = {
        id: value.id || crypto.randomUUID(), name: value.name, host: value.host, port: value.port,
        user: value.user, authMethod: value.authMethod, keyPath: value.authMethod === "key" ? value.keyPath : "",
        startFolder: value.startFolder, writable: value.writable, hostKey: hostKey || null,
    };
    return record;
}

async function saveValues(value, hostKeyOverride = undefined) {
    const validation = validateValues(value, false);
    if (validation) throw Object.assign(new Error(validation), { code: "invalid-connection", validation });
    if (!storageReady || storageMalformed) throw Object.assign(new Error("storage-unavailable"), { code: "storage-unavailable" });
    const existing = connections.find((item) => item.id === value.id);
    const id = value.id || crypto.randomUUID();
    value.id = id; // Retain the same identity if a partial write needs a retry.
    const vars = secretNames(id);
    const methodChanged = existing && existing.authMethod !== value.authMethod;
    const clearedPassword = value.clearPassword || value.authMethod !== "password";
    const clearedPassphrase = value.clearPassphrase || value.authMethod !== "key";
    if (value.authMethod === "password" && value.password) await persephone.var.set(vars.password, value.password);
    if (value.authMethod === "key" && value.passphrase) await persephone.var.set(vars.passphrase, value.passphrase);
    if (clearedPassword && (methodChanged || value.clearPassword || existing?.authMethod === "password")) await deleteSecret(vars.password);
    if (clearedPassphrase && (methodChanged || value.clearPassphrase || existing?.authMethod === "key")) await deleteSecret(vars.passphrase);

    const keepKey = existing?.hostKey && existing.host === value.host && existing.port === value.port
        ? existing.hostKey : null;
    const next = recordFrom(value, hostKeyOverride === undefined ? keepKey : hostKeyOverride);
    const index = connections.findIndex((item) => item.id === id);
    const updated = connections.slice();
    if (index >= 0) updated[index] = next;
    else updated.push(next);
    await persephone.var.set(STORAGE_KEY, JSON.stringify(updated));
    connections = updated;
    currentId = id;
    savedPassword = value.authMethod === "password" && !value.clearPassword ? value.password : "";
    savedPassphrase = value.authMethod === "key" && !value.clearPassphrase ? value.passphrase : "";
    originalAuthMethod = value.authMethod;
    renderConnections();
    return next;
}

function showFormError(error) {
    const target = byId("form-error");
    target.textContent = error.validation || errorText(error);
    target.hidden = false;
}

function formatFingerprint(fingerprint) {
    return fingerprint ? `${fingerprint.algorithm} · ${fingerprint.sha256}` : "";
}

function showTestResult(result, error = null) {
    const target = byId("test-result");
    target.replaceChildren();
    target.hidden = false;
    target.className = `test-result ${result?.ok ? "success" : "error"}`;
    const text = document.createElement("div");
    if (result?.ok) text.textContent = t("results.connected", { banner: result.banner || "" });
    else text.textContent = error ? errorText(error, "errors.test") : errorText({ code: result?.code }, "errors.test");
    target.append(text);
    if (result?.fingerprint) {
        const fp = document.createElement("span");
        fp.className = "fingerprint";
        fp.textContent = `${t("results.fingerprint")}: ${formatFingerprint(result.fingerprint)}`;
        target.append(fp);
    }
}

async function testConnection() {
    if (testBusy) return;
    const value = formValues();
    const validation = validateValues(value, true);
    if (validation) { showFormError(Object.assign(new Error(validation), { validation })); return; }
    const revision = formRevision;
    const existing = connections.find((item) => item.id === currentId);
    const priorHostKey = existing && existing.host === value.host && existing.port === value.port ? existing.hostKey : null;
    const connection = { ...value, hostKey: priorHostKey };
    delete connection.clearPassword;
    delete connection.clearPassphrase;
    testBusy = true;
    pendingTrust = null;
    byId("test-button").disabled = true;
    byId("trust-button").hidden = true;
    byId("form-error").hidden = true;
    byId("test-result").hidden = false;
    byId("test-result").className = "test-result";
    byId("test-result").textContent = t("states.testing");
    try {
        const result = await persephone.service.request({ op: "test", connection });
        if (revision !== formRevision) return;
        showTestResult(result);
        if (["host-key-untrusted", "host-key-changed"].includes(result?.code) && result.fingerprint) {
            pendingTrust = { fingerprint: result.fingerprint, host: value.host, port: value.port, revision };
            byId("trust-button").hidden = false;
            byId("trust-button").textContent = result.code === "host-key-changed" ? t("actions.replaceTrust") : t("actions.trust");
        }
    } catch (error) {
        if (revision === formRevision) showTestResult(null, error);
    } finally {
        testBusy = false;
        byId("test-button").disabled = false;
    }
}

async function trustFingerprint() {
    const pending = pendingTrust;
    if (!pending || pending.revision !== formRevision || pending.host !== form.elements.host.value.trim()
        || pending.port !== Number(form.elements.port.value)) return;
    const replacing = connections.some((item) => item.id === currentId && item.hostKey
        && (item.hostKey.sha256 !== pending.fingerprint.sha256 || item.hostKey.algorithm !== pending.fingerprint.algorithm));
    const accepted = await askConfirm({
        title: t(replacing ? "confirm.replaceTitle" : "confirm.trustTitle"),
        message: t(replacing ? "confirm.replaceFingerprint" : "confirm.trustFingerprint", { fingerprint: formatFingerprint(pending.fingerprint) }),
        accept: t(replacing ? "actions.replaceTrust" : "actions.trust"),
    });
    if (!accepted || pending.revision !== formRevision) return;
    try {
        const record = await saveValues(formValues(), pending.fingerprint);
        setNotice(t("notices.trusted", { name: record.name }), "success");
        pendingTrust = null;
        byId("trust-button").hidden = true;
        showTestResult({ ok: false, code: "host-key-untrusted", fingerprint: record.hostKey });
    } catch (error) { showFormError(error); }
}

function askConfirm({ title, message, accept }) {
    return new Promise((resolve) => {
        queuedConfirm = resolve;
        byId("confirm-title").textContent = title;
        byId("confirm-message").textContent = message;
        byId("confirm-accept").textContent = accept;
        showDialog(confirmDialog);
    });
}

confirmDialog.addEventListener("close", () => {
    const resolve = queuedConfirm;
    queuedConfirm = null;
    if (resolve) resolve(confirmDialog.returnValue === "accept");
});

async function deleteConnections(targets) {
    if (!targets.length) return;
    if (!hasDeleteApi()) { setNotice(t("errors.bridgeDelete"), "error"); return; }
    const accepted = await askConfirm({
        title: t("confirm.deleteTitle"),
        message: targets.length === 1
            ? t("confirm.deleteMessage", { name: targets[0].name })
            : t("confirm.deleteManyMessage", { count: targets.length }),
        accept: t("actions.delete"),
    });
    if (!accepted) return;
    try {
        for (const connection of targets) {
            const vars = secretNames(connection.id);
            await deleteSecret(vars.password);
            await deleteSecret(vars.passphrase);
        }
        const removed = new Set(targets.map((connection) => connection.id));
        const next = connections.filter((item) => !removed.has(item.id));
        await persephone.var.set(STORAGE_KEY, JSON.stringify(next));
        connections = next;
        removed.forEach((id) => refreshPending.delete(id));
        renderConnections();
        setNotice(targets.length === 1
            ? t("notices.deleted", { name: targets[0].name })
            : t("notices.deletedMany", { count: targets.length }), "success");
    } catch (error) {
        setNotice(t("errors.deleteRetry", { detail: errorText(error) }), "error");
    }
}

async function openTree(connection) {
    if (!TREE_PROVIDER_INSTALLED || !connection.hostKey) return;
    try {
        let rootPath = connection.startFolder;
        if (!rootPath) {
            const home = await persephone.service.request({ op: "home", connectionId: connection.id });
            if (!home || typeof home.path !== "string" || !home.path.startsWith("/")
                || home.path.includes("\\") || home.path.includes("\0")
                || (home.path !== "/" && home.path.slice(1).split("/").some((part) => !part || part === "." || part === ".."))) {
                throw Object.assign(new Error("invalid-path"), { code: "invalid-path" });
            }
            rootPath = home.path;
        }
        await persephone.openTree({ type: TREE_TYPE, config: { connectionId: connection.id },
            rootPath, title: connection.name });
    } catch (error) { setNotice(errorText(error, "errors.openTree"), "error"); }
}

// The Terminal board opens a fresh page per request and finds this board's provider from the
// connection ID alone. A failed open resolves with `{ error }` and discards its page.
async function openTerminal(connection) {
    if (!connection.hostKey) return;
    try {
        const reply = await persephone.capabilities.invoke(TERMINAL_CAPABILITY, { connection: connection.id }, { version: 1 });
        const failure = reply?.result?.error;
        if (failure) setNotice(t("errors.openTerminal", { detail: failure.message || failure.code || "" }), "error");
    } catch (error) {
        setNotice(error?.code === "no-handler" ? t("errors.terminalMissing")
            : t("errors.openTerminal", { detail: error?.message || error?.code || "" }), "error");
    }
}

async function refreshTree(connection) {
    if (typeof persephone.refreshTree !== "function") {
        refreshPending.add(connection.id);
        renderConnections();
        setNotice(t("errors.refreshUnavailable"), "error");
        return;
    }
    try {
        await persephone.refreshTree({ type: TREE_TYPE, config: { connectionId: connection.id } });
        refreshPending.delete(connection.id);
        renderConnections();
        setNotice(t("notices.refreshDone", { name: connection.name }), "success");
    } catch (error) {
        refreshPending.add(connection.id);
        renderConnections();
        setNotice(t("errors.refreshFailed", { detail: errorText(error) }), "error");
    }
}

async function toggleWritable(connection) {
    try {
        const saved = { ...connection, writable: !connection.writable };
        const next = connections.map((item) => item.id === saved.id ? saved : item);
        await persephone.var.set(STORAGE_KEY, JSON.stringify(next));
        connections = next;
        renderConnections();
        setNotice(t("notices.writableSaved", { state: saved.writable ? t("states.writable") : t("states.readOnly") }), "success");
        await refreshTree(saved);
    } catch (error) {
        setNotice(t("errors.writableSave", { detail: errorText(error) }), "error");
    }
}

byId("add-button").addEventListener("click", () => openForm());
byId("retry-load").addEventListener("click", loadConnections);
byId("close-dialog").addEventListener("click", closeForm);
byId("cancel-button").addEventListener("click", closeForm);
byId("test-button").addEventListener("click", testConnection);
byId("trust-button").addEventListener("click", trustFingerprint);
form.elements.authMethod.addEventListener("change", updateAuthFields);
form.addEventListener("input", (event) => {
    if (event.target.name !== "clearPassword" && event.target.name !== "clearPassphrase") formRevision += 1;
    pendingTrust = null;
    byId("trust-button").hidden = true;
});
form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
        const saved = await saveValues(formValues());
        setNotice(t("notices.saved", { name: saved.name }), "success");
        closeForm();
    } catch (error) { showFormError(error); }
});
dialog.addEventListener("cancel", (event) => { event.preventDefault(); closeForm(); });
document.querySelectorAll("[data-i18n]").forEach((node) => { node.textContent = t(node.dataset.i18n); });
document.title = t("app.title");
loadLayout().then(() => { createGrid(); return loadConnections(); });

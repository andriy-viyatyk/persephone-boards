import { secretName, validateDraft, validStartFolder, normalizeScmUrl, loadConnections, persistConnections } from "./scripts/connections.mjs";
const $ = (id) => document.getElementById(id);
const t = (key, params) => persephone.i18n.t(key, params);
const form = $("connection-form"), dialog = $("connection-dialog"), confirmDialog = $("confirm-dialog");
let connections = [], storageReady = false, currentId = null, savedPassword = "", revision = 0, refreshRetryId = null;
const pendingSecretCleanup = new Set();
const pendingDeletion = new Set();
const treeType = "kudu/connection";
const terminalCapability = "terminal.session";
const { AVGrid, showMenu } = window.AVGrid;
// Column order and widths survive a board reload in the board's persistent storage (board pages
// run in a non-persistent browser session, so localStorage would not).
const LAYOUT_KEY = "grid-layout";
const LAYOUT_SAVE_DELAY_MS = 300;
let grid = null, layout = { order: [], widths: {} }, layoutTimer = null;

function notice(message, kind = "") { const node = $("notice"); node.textContent = message || ""; node.className = `notice ${kind}`; node.hidden = !message; }
function errorText(code) {
    const keys = {
        "host-unreachable":"errors.hostUnreachable", timeout:"errors.timeout", "auth-failed":"errors.authFailed",
        "cli-missing":"errors.cliMissing", "cli-login":"errors.cliLogin", "token-host":"errors.tokenHost",
        "invalid-connection":"errors.invalidConnection", "invalid-operation":"errors.service",
        "service-error":"errors.service", "service-unavailable":"errors.serviceUnavailable",
        "permission-denied":"errors.serverPermission", "provider-read-only":"errors.readOnly",
        "file-not-found":"errors.pathNotFound", conflict:"errors.conflict", precondition:"errors.precondition",
        "too-large":"errors.tooLarge", "server-error":"errors.serverError", "board-vars-declined":"errors.varsDeclined",
        "board-vars-unavailable":"errors.varsUnavailable", "window-unavailable":"errors.varsUnavailable"
    };
    return t(keys[code] || "errors.service");
}
function invalidateTest() { revision++; $("test-result").hidden = true; }
function formDraft(password = form.elements.password.value || (form.elements.clearPassword.checked ? "" : savedPassword)) {
    const rawUrl = form.elements.scmUrl.value;
    return {
        name: form.elements.name.value.trim(), scmUrl: normalizeScmUrl(rawUrl) || rawUrl.trim(),
        authMethod: form.elements.authMethod.value,
        tenant: form.elements.authMethod.value === "azure-cli" ? form.elements.tenant.value.trim() : "",
        user: form.elements.authMethod.value === "publishing" ? form.elements.user.value : "",
        password: form.elements.authMethod.value === "publishing" ? password : "",
        startFolder: form.elements.startFolder.value.trim(), writable: form.elements.writable.checked
    };
}
function setFormError(message) { const node = $("form-error"); node.textContent = message || ""; node.hidden = !message; }
function updateAuthFields() {
    const publishing = form.elements.authMethod.value === "publishing";
    document.querySelectorAll(".auth-azure").forEach((node) => { node.hidden = publishing; });
    document.querySelectorAll(".auth-publishing").forEach((node) => { node.hidden = !publishing; });
    // "Clear saved password" only makes sense when editing a connection that already has one.
    const hasSavedSecret = Boolean(currentId && connections.find((c) => c.id === currentId)?.authMethod === "publishing");
    document.querySelectorAll(".secret-clear").forEach((node) => { node.hidden = !publishing || !hasSavedSecret; });
    $("unencrypted-warning").hidden = !publishing || !/^http:/iu.test(form.elements.scmUrl.value.trim());
}
async function load() {
    $("retry-load").hidden = true; storageReady = false;
    try { connections = await loadConnections(); storageReady = true; notice(""); render(); }
    catch (e) { connections = []; notice(e?.message === "malformed" || e instanceof SyntaxError ? t("errors.malformed") : errorText(e?.code), "error"); $("retry-load").hidden = false; render(); }
}
function authLabel(c) { return t(c.authMethod === "azure-cli" ? "auth.azureCli" : "auth.publishing"); }
function isPending(c) { return pendingDeletion.has(c.id) || pendingSecretCleanup.has(c.id) || refreshRetryId === c.id; }
function columns() {
    const defs = [
        { key: "name", name: t("columns.name"), width: 200 },
        { key: "scmUrl", name: t("columns.scmUrl"), width: 340, cellClass: (cell) => /^http:/iu.test(cell.row.scmUrl) ? "conn-warning" : undefined },
        { key: "authMethod", name: t("columns.authMethod"), width: 160, formatValue: (_, c) => authLabel(c) },
        { key: "startFolder", name: t("columns.startFolder"), width: 180, formatValue: (_, c) => `/${c.startFolder}` },
        { key: "writable", name: t("columns.access"), width: 110, dataType: "string", align: "left", formatValue: (_, c) => t(c.writable ? "states.writable" : "states.readOnly") },
    ];
    for (const d of defs) { const w = layout.widths[d.key]; if (Number.isFinite(w) && w > 0) d.width = w; }
    const rank = (key) => { const i = layout.order.indexOf(key); return i < 0 ? Number.MAX_SAFE_INTEGER : i; };
    return defs.map((d, i) => ({ d, i })).sort((a, b) => rank(a.d.key) - rank(b.d.key) || a.i - b.i).map(({ d }) => d);
}
function saveLayoutSoon() {
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => { persephone.storage.set(LAYOUT_KEY, layout).catch(() => {}); }, LAYOUT_SAVE_DELAY_MS);
}
async function loadLayout() {
    try {
        const saved = await persephone.storage.get(LAYOUT_KEY);
        if (saved && Array.isArray(saved.order) && saved.widths && typeof saved.widths === "object") layout = { order: saved.order.filter((k) => typeof k === "string"), widths: { ...saved.widths } };
    } catch { /* first run or storage unavailable: default layout */ }
}
function menuItems(e) {
    const c = e.row;
    if (e.target !== "cell" || !c) return [];
    const items = [
        { id: "kudu-open", label: t("actions.open"), onClick: () => openTree(c) },
        { id: "kudu-terminal", label: t("actions.openTerminal"), onClick: () => openTerminal(c) },
        { id: "kudu-edit", label: t("actions.edit"), onClick: () => openEditor(c) },
    ];
    if (pendingDeletion.has(c.id)) items.push({ id: "kudu-retry", label: t("actions.retry"), onClick: () => removeConnections([c], false) });
    else if (pendingSecretCleanup.has(c.id)) items.push({ id: "kudu-retry", label: t("actions.retry"), onClick: () => retrySecretCleanup(c.id) });
    if (refreshRetryId === c.id) items.push({ id: "kudu-retry-refresh", label: t("actions.retry"), onClick: () => refreshAfterSave(c) });
    return items;
}
function showGridMenu(e, items) {
    // Keep copy and delete from the grid's own items; the rest (paste, insert) never applies to a
    // read-only list. Delete is relabelled because the grid's own label is English-only.
    const builtIn = items.filter((item) => !item.id?.startsWith("kudu-"));
    const kept = builtIn.filter((item) => item.id === "avg-copy" || item.id === "avg-copy-as" || item.id === "avg-delete-rows");
    const del = kept.find((item) => item.id === "avg-delete-rows");
    if (del) { del.label = t("actions.delete"); del.startGroup = true; }
    const copy = kept.find((item) => item.id === "avg-copy");
    if (copy) copy.startGroup = true;
    const own = items.filter((item) => item.id?.startsWith("kudu-"));
    const all = [...own, ...kept];
    if (all.length) showMenu({ anchor: { x: e.x, y: e.y }, items: all });
}
function createGrid() {
    grid = AVGrid.create("#grid", {
        rows: connections, columns: columns(), getRowKey: (c) => c.id, name: "connections",
        injectStyles: false, canDeleteRows: true, filterBar: true,
        rowClass: (r) => isPending(r.row) ? "conn-pending" : undefined,
        onCellDoubleClick: (cell) => openTree(cell.row),
        getContextMenuItems: menuItems,
        onGridContextMenu: showGridMenu,
        onDeleteRows: (e) => { removeConnections(e.rows); return false; },
        onColumnResize: (key, width) => { layout.widths[key] = Math.round(width); saveLayoutSoon(); },
        onColumnsChange: (cols) => { const order = cols.map((c) => String(c.key)); if (order.join() !== layout.order.join()) { layout.order = order; saveLayoutSoon(); } },
    });
}
function render() {
    $("add-button").disabled = !storageReady;
    if (grid) { grid.setRows(connections); grid.refresh(); }
    const empty = $("empty-state");
    empty.textContent = !storageReady ? $("notice").textContent || t("connections.empty") : t("connections.empty");
    empty.hidden = storageReady && connections.length > 0;
}
function resetEditor(c = null) {
    currentId = c?.id || null; savedPassword = ""; form.reset();
    form.elements.name.value = c?.name ?? ""; form.elements.scmUrl.value = c?.scmUrl ?? "";
    form.elements.authMethod.value = c?.authMethod ?? "azure-cli"; form.elements.tenant.value = c?.tenant ?? "";
    form.elements.user.value = c?.user ?? ""; form.elements.startFolder.value = c?.startFolder ?? "site/wwwroot";
    form.elements.writable.checked = c?.writable ?? false; form.elements.password.value = ""; form.elements.clearPassword.checked = false;
    $("password-hint").textContent = c ? t("fields.passwordUnchanged") : t("fields.passwordRequired");
    $("dialog-title").textContent = c ? t("actions.editTitle") : t("actions.addTitle");
    $("test-result").hidden = true; setFormError(""); updateAuthFields(); revision++;
}
async function openEditor(c = null) {
    resetEditor(c);
    try { if (c?.authMethod === "publishing") savedPassword = await getSecret(c.id); }
    catch (e) { notice(errorText(e?.code), "error"); return; }
    $("password-hint").textContent = c ? t("fields.passwordUnchanged") : t("fields.passwordRequired");
    dialog.showModal(); form.elements.name.focus();
}
async function getSecret(id) { return await persephone.var.get(secretName(id)) || ""; }
function confirm(title, message, accept) {
    $("confirm-title").textContent = title; $("confirm-message").textContent = message; $("confirm-accept").textContent = accept;
    return new Promise((resolve) => { const done = () => { confirmDialog.removeEventListener("close", done); resolve(confirmDialog.returnValue === "accept"); }; confirmDialog.addEventListener("close", done); confirmDialog.showModal(); });
}
async function removeConnections(targets, ask = true) {
    if (!targets.length) return;
    if (ask) {
        const message = targets.length === 1 ? t("confirm.deleteMessage", { name: targets[0].name }) : t("confirm.deleteManyMessage", { count: targets.length });
        if (!(await confirm(t("confirm.deleteTitle"), message, t("actions.delete")))) return;
    }
    const removed = new Set();
    for (const c of targets) {
        if (c.authMethod === "publishing") {
            try { await persephone.var.delete(secretName(c.id)); pendingSecretCleanup.delete(c.id); }
            catch { pendingDeletion.add(c.id); continue; }
        }
        removed.add(c.id);
    }
    try {
        if (removed.size) {
            const rows = connections.filter((row) => !removed.has(row.id));
            await persistConnections(rows); connections = rows;
            for (const id of removed) pendingDeletion.delete(id);
        }
        if (targets.some((c) => pendingDeletion.has(c.id))) notice(t("errors.secretDeleteRetry"), "error");
        render();
    } catch (e) { notice(errorText(e?.code), "error"); render(); }
}
async function retrySecretCleanup(id) {
    try { await persephone.var.delete(secretName(id)); pendingSecretCleanup.delete(id); notice(""); render(); }
    catch { notice(t("errors.secretDeleteRetry"), "error"); }
}
function validate(requirePassword = false) {
    const d = formDraft();
    if (!d.name || !validStartFolder(d.startFolder)) return false;
    return !validateDraft(d, { requirePassword: requirePassword && d.authMethod === "publishing" });
}
async function save(event) {
    event.preventDefault(); setFormError("");
    if (!storageReady) { setFormError(t("errors.malformed")); return; }
    const clearingExistingSecret = Boolean(currentId && form.elements.clearPassword.checked && connections.find((c) => c.id === currentId)?.authMethod === "publishing");
    if (!validate(!clearingExistingSecret)) { setFormError(t("errors.validation")); return; }
    const d = formDraft(), prior = connections.find((c) => c.id === currentId), id = currentId || crypto.randomUUID();
    const record = { id, name: d.name, scmUrl: d.scmUrl, authMethod: d.authMethod, tenant: d.tenant, user: d.user, startFolder: d.startFolder, writable: d.writable };
    const secret = form.elements.password.value, clear = form.elements.clearPassword.checked, switchingAway = Boolean(prior?.authMethod === "publishing" && d.authMethod !== "publishing");
    const rows = prior ? connections.map((row) => row.id === id ? record : row) : [...connections, record];
    let recordPersisted = false;
    try {
        if (d.authMethod === "publishing" && secret && !clear) await persephone.var.set(secretName(id), secret);
        await persistConnections(rows); recordPersisted = true; connections = rows; currentId = id; render(); dialog.close(); notice(t("states.saved"), "success");
        if ((clear || switchingAway) && prior?.authMethod === "publishing") {
            try { await persephone.var.delete(secretName(id)); pendingSecretCleanup.delete(id); }
            catch { pendingSecretCleanup.add(id); notice(t("errors.secretDeleteRetry"), "error"); render(); }
        }
        savedPassword = clear || switchingAway ? "" : (secret || savedPassword);
        if (prior) await refreshAfterSave(record);
    } catch (e) {
        if (recordPersisted) { dialog.close(); render(); notice(t("errors.savedSecretRetry"), "error"); }
        else setFormError(errorText(e?.code));
    }
}
async function refreshAfterSave(c) {
    if (typeof persephone.refreshTree !== "function") { refreshRetryId = c.id; notice(t("errors.refreshUnavailable"), "error"); render(); return; }
    try { await persephone.refreshTree({ type: treeType, config: { connectionId: c.id } }); refreshRetryId = null; notice(t("states.refreshed"), "success"); }
    catch { refreshRetryId = c.id; notice(t("errors.refreshFailed"), "error"); }
    render();
}
async function openTree(c) {
    try {
        const rootPath = c.startFolder ? `/${c.startFolder}` : "/";
        await persephone.openTree({ type: treeType, config: { connectionId: c.id }, rootPath, title: c.name });
    } catch (e) { notice(errorText(e?.code), "error"); }
}
async function openTerminal(c) {
    try {
        const reply = await persephone.capabilities.invoke(terminalCapability, { connection: c.id }, { version: 1 });
        const failure = reply?.result?.error;
        if (failure) notice(t("errors.openTerminal", { detail: failure.message || failure.code || "" }), "error");
    } catch (error) {
        notice(error?.code === "no-handler" ? t("errors.terminalMissing")
            : t("errors.openTerminal", { detail: error?.message || error?.code || "" }), "error");
    }
}
async function testConnection() {
    setFormError(""); if (!validate(true)) { setFormError(t("errors.validation")); return; }
    const draft = formDraft(), rev = revision;
    $("test-button").disabled = true; $("test-button").textContent = t("actions.testing"); $("test-result").hidden = true;
    try {
        const result = await persephone.service.request({ op: "test", connection: draft });
        if (revision !== rev) return;
        const panel = $("test-result"); panel.replaceChildren(); panel.hidden = false;
        if (result?.ok) { panel.className = "test-result success"; panel.textContent = t(result.method === "azure-cli" ? "states.testAzureCli" : "states.testPublishing"); }
        else { panel.className = "test-result error"; panel.textContent = errorText(result?.code); }
    } catch (e) { if (revision === rev) { $("test-result").hidden = false; $("test-result").className = "test-result error"; $("test-result").textContent = errorText(e?.code); } }
    finally { $("test-button").disabled = false; $("test-button").textContent = t("actions.test"); }
}
form.addEventListener("submit", save);
form.addEventListener("input", () => { invalidateTest(); setFormError(""); updateAuthFields(); });
form.addEventListener("change", (event) => { if (event.target === form.elements.authMethod) updateAuthFields(); invalidateTest(); });
$("add-button").addEventListener("click", () => openEditor()); $("retry-load").addEventListener("click", load);
$("test-button").addEventListener("click", testConnection);
$("cancel-button").addEventListener("click", () => dialog.close()); $("close-dialog").addEventListener("click", () => dialog.close());
document.querySelectorAll("[data-i18n]").forEach((node) => { node.textContent = t(node.dataset.i18n); });
document.querySelectorAll("[data-i18n-aria-label]").forEach((node) => { node.setAttribute("aria-label", t(node.dataset.i18nAriaLabel)); });
document.title = t("app.title");
loadLayout().then(() => { createGrid(); return load(); });

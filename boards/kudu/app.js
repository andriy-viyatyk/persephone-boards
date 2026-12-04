import { secretName, validateDraft, validStartFolder, normalizeScmUrl, loadConnections, persistConnections } from "./scripts/connections.mjs";
const $ = (id) => document.getElementById(id);
const t = (key, params) => persephone.i18n.t(key, params);
const form = $("connection-form"), dialog = $("connection-dialog"), confirmDialog = $("confirm-dialog"), list = $("connection-list");
let connections = [], storageReady = false, currentId = null, savedPassword = "", revision = 0, refreshRetryId = null;
const pendingSecretCleanup = new Set();
const pendingDeletion = new Set();
const treeType = "kudu/connection";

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
function render() {
    list.replaceChildren(); $("add-button").disabled = !storageReady;
    if (!storageReady || !connections.length) {
        const empty = document.createElement("p"); empty.className = "empty-state";
        empty.textContent = !storageReady ? $("notice").textContent || t("connections.empty") : t("connections.empty"); list.append(empty); return;
    }
    for (const c of connections) {
        const card = document.createElement("article"); card.className = "connection-card";
        const top = document.createElement("div"); top.className = "connection-top";
        const heading = document.createElement("div"), title = document.createElement("h3"), meta = document.createElement("p");
        title.textContent = c.name; meta.className = "connection-meta";
        const url = new URL(c.scmUrl);
        meta.textContent = `${c.scmUrl} · ${t(c.authMethod === "azure-cli" ? "auth.azureCli" : "auth.publishing")} · ${t(c.writable ? "states.writable" : "states.readOnly")}${url.protocol === "http:" ? ` · ${t("warnings.unencrypted")}` : ""}`;
        heading.append(title, meta); top.append(heading); card.append(top);
        const actions = document.createElement("div"); actions.className = "connection-actions";
        actions.append(button("actions.open", () => openTree(c)), button("actions.edit", () => openEditor(c)), button("actions.delete", () => removeConnection(c), "p-btn p-btn-danger"));
        if (pendingDeletion.has(c.id)) actions.append(button("actions.retry", () => removeConnection(c)));
        else if (pendingSecretCleanup.has(c.id)) actions.append(button("actions.retry", () => retrySecretCleanup(c.id)));
        if (refreshRetryId === c.id) actions.append(button("actions.retry", () => refreshAfterSave(c)));
        card.append(actions); list.append(card);
    }
}
function button(key, action, cls = "p-btn p-btn-quiet") { const b = document.createElement("button"); b.type = "button"; b.className = cls; b.textContent = t(key); b.addEventListener("click", action); return b; }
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
async function removeConnection(c) {
    if (!(await confirm(t("confirm.deleteTitle"), t("confirm.deleteMessage", { name: c.name }), t("actions.delete")))) return;
    try {
        if (c.authMethod === "publishing") {
            try { await persephone.var.delete(secretName(c.id)); pendingSecretCleanup.delete(c.id); }
            catch { pendingDeletion.add(c.id); notice(t("errors.secretDeleteRetry"), "error"); render(); return; }
        }
        const rows = connections.filter((row) => row.id !== c.id);
        await persistConnections(rows); pendingDeletion.delete(c.id); connections = rows; render();
    } catch (e) { notice(errorText(e?.code), "error"); }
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
load();

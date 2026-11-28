import { secretName, validateDraft, validStartFolder, loadConnections, persistConnections } from "./scripts/connections.mjs";
const $ = (id) => document.getElementById(id);
const t = (key, params) => persephone.i18n.t(key, params);
const form = $("connection-form"), dialog = $("connection-dialog"), confirmDialog = $("confirm-dialog"), list = $("connection-list");
let connections = [], storageReady = false, currentId = null, savedPassword = "", revision = 0, busy = false, pendingCert = null, trustCleared = false, refreshRetryId = null;
const treeType = "ftp/connection";
const treeProviderInstalled = true;

function notice(message, kind = "") { const node = $("notice"); node.textContent = message || ""; node.className = `notice ${kind}`; node.hidden = !message; }
function errorText(code) {
    const keys = { "host-unreachable":"errors.hostUnreachable", "connection-failed":"errors.hostUnreachable", timeout:"errors.timeout", "auth-failed":"errors.authFailed", "tls-untrusted":"errors.tlsUntrusted", "cert-changed":"errors.certChanged", "invalid-connection":"errors.invalidConnection", "invalid-operation":"errors.service", "service-error":"errors.service", "service-unavailable":"errors.serviceUnavailable", "permission-denied":"errors.serverPermission", "provider-read-only":"errors.readOnly", "file-not-found":"errors.pathNotFound", "board-vars-declined":"errors.varsDeclined", "board-vars-unavailable":"errors.varsUnavailable", "window-unavailable":"errors.varsUnavailable" };
    return t(keys[code] || "errors.service", { code: code || "unknown" });
}
function invalidateTest() { revision++; pendingCert = null; delete form.dataset.pendingCertificate; $("test-result").hidden = true; $("trust-button").hidden = true; }
function updateProtocol(oldProtocol, oldPort) {
    const newProtocol = form.elements.protocol.value;
    const oldDefault = oldProtocol === "ftps-implicit" ? 990 : 21;
    const newDefault = newProtocol === "ftps-implicit" ? 990 : 21;
    if (Number(oldPort) === oldDefault) form.elements.port.value = String(newDefault);
}
function endpointChanged(a, b) { return !a || a.host !== b.host || a.port !== Number(b.port) || a.protocol !== b.protocol; }
function formDraft(password = form.elements.password.value) {
    const draft = { name: form.elements.name.value.trim(), host: form.elements.host.value.trim(), port: Number(form.elements.port.value), protocol: form.elements.protocol.value,
        user: form.elements.user.value, password, startFolder: form.elements.startFolder.value, writable: form.elements.writable.checked };
    const saved = connections.find((row) => row.id === currentId);
    if (form.dataset.pendingCertificate) { try { draft.certificate = JSON.parse(form.dataset.pendingCertificate); } catch { /* ignore malformed pending state */ } }
    else if (saved && !trustCleared && !endpointChanged(saved, draft)) draft.certificate = saved.certificate;
    return draft;
}
function setFormError(message) { const node = $("form-error"); node.textContent = message || ""; node.hidden = !message; }
async function load() {
    $("retry-load").hidden = true;
    storageReady = false;
    try { connections = await loadConnections(); storageReady = true; notice(""); render(); }
    catch (e) { connections = []; notice(e?.message === "malformed" || e instanceof SyntaxError ? t("errors.malformed") : errorText(e?.code), "error"); $("retry-load").hidden = false; render(); }
}
function render() {
    list.replaceChildren();
    $("add-button").disabled = !storageReady;
    if (!storageReady) { const empty = document.createElement("p"); empty.className = "empty-state"; empty.textContent = $("notice").textContent || t("connections.empty"); list.append(empty); return; }
    if (!connections.length) { const empty = document.createElement("p"); empty.className = "empty-state"; empty.textContent = t("connections.empty"); list.append(empty); return; }
    for (const c of connections) {
        const card = document.createElement("article"); card.className = "connection-card";
        const top = document.createElement("div"); top.className = "connection-top";
        const heading = document.createElement("div"), title = document.createElement("h3"), meta = document.createElement("p");
        title.textContent = c.name; meta.className = "connection-meta"; meta.textContent = `${c.user || t("fields.anonymous")} @ ${c.host}:${c.port} · ${t(`protocol.${c.protocol === "ftp" ? "ftp" : c.protocol === "ftps-explicit" ? "explicit" : "implicit"}`)}${c.protocol === "ftp" ? ` · ${t("warnings.unencrypted")}` : ""}`;
        heading.append(title, meta); const pill = document.createElement("span"); pill.className = `status-pill${c.certificate ? " trusted" : ""}`; pill.textContent = c.certificate ? t("states.certificateTrusted") : t("states.noPin"); top.append(heading, pill); card.append(top);
        const actions = document.createElement("div"); actions.className = "connection-actions";
        const open = button("actions.open", () => openTree(c), "p-btn"); open.disabled = !treeProviderInstalled;
        const edit = button("actions.edit", () => openEditor(c)); const remove = button("actions.delete", () => removeConnection(c), "p-btn p-btn-danger");
        actions.append(open, edit, remove);
        const openHint = document.createElement("small"); openHint.className = "muted open-hint"; openHint.textContent = t("states.openUnavailable"); openHint.hidden = treeProviderInstalled;
        if (refreshRetryId === c.id) actions.append(button("actions.retry", () => refreshAfterSave(c)));
        card.append(actions, openHint); list.append(card);
    }
}
function button(key, action, cls = "p-btn p-btn-quiet") { const b = document.createElement("button"); b.type = "button"; b.className = cls; b.textContent = t(key); b.addEventListener("click", action); return b; }
function resetEditor(c = null) {
    currentId = c?.id || null; savedPassword = ""; pendingCert = null; trustCleared = false; delete form.dataset.pendingCertificate; delete form.dataset.pendingSaveId; form.reset();
    form.elements.port.value = String(c?.port ?? 21); form.elements.protocol.value = c?.protocol ?? "ftp";
    form.elements.name.value = c?.name ?? ""; form.elements.host.value = c?.host ?? ""; form.elements.user.value = c?.user ?? "";
    form.elements.startFolder.value = c?.startFolder ?? ""; form.elements.writable.checked = c?.writable ?? false;
    form.elements.password.value = ""; form.elements.clearPassword.checked = false;
    $("password-hint").textContent = c ? t("fields.passwordUnchanged") : t("fields.passwordOptional");
    $("dialog-title").textContent = c ? t("actions.editTitle") : t("actions.addTitle");
    $("plain-warning").hidden = form.elements.protocol.value !== "ftp";
    $("test-result").hidden = true; $("trust-button").hidden = true; setFormError(""); revision++;
}
async function openEditor(c = null) {
    resetEditor(c);
    try { if (c) savedPassword = await getSecret(c.id); }
    catch (e) { notice(errorText(e?.code), "error"); return; }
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
        await persephone.var.delete(secretName(c.id));
        await persistConnections(connections.filter((row) => row.id !== c.id));
        connections = connections.filter((row) => row.id !== c.id);
        render();
    } catch (e) { notice(errorText(e?.code), "error"); }
}
function validate() {
    const d = formDraft(); if (!d.name || !d.host || !Number.isInteger(d.port) || d.port < 1 || d.port > 65535 || /[\u0000-\u001f\u007f]/u.test(d.user) || /[\u0000-\u001f\u007f]/u.test(d.password) || !validStartFolder(d.startFolder)) return false;
    return !validateDraft({ ...d, password: d.password || "" });
}
async function save(event) {
    event.preventDefault(); setFormError("");
    if (!storageReady) { setFormError(t("errors.malformed")); return; }
    if (!validate()) { setFormError(t("errors.validation")); return; }
    const d = formDraft(); const prior = connections.find((c) => c.id === currentId);
    const endpointChangedValue = endpointChanged(prior, d); const id = currentId || form.dataset.pendingSaveId || crypto.randomUUID();
    form.dataset.pendingSaveId = id;
    let pendingCertificate = null; try { if (form.dataset.pendingCertificate) pendingCertificate = JSON.parse(form.dataset.pendingCertificate); } catch { /* discard malformed UI state */ }
    const record = { id, name:d.name, host:d.host, port:d.port, protocol:d.protocol, user:d.user, startFolder:d.startFolder, writable:d.writable,
        certificate: (endpointChangedValue || trustCleared) ? (pendingCertificate || null) : (pendingCertificate || prior?.certificate || null) };
    const secret = form.elements.password.value; const clear = form.elements.clearPassword.checked;
    try {
        if (secret && !clear) await persephone.var.set(secretName(id), secret);
        const rows = prior ? connections.map((row) => row.id === id ? record : row) : [...connections, record];
        await persistConnections(rows); connections = rows; currentId = id;
        if (clear) await persephone.var.delete(secretName(id));
        savedPassword = clear ? "" : (secret || savedPassword);
        delete form.dataset.pendingCertificate; delete form.dataset.pendingSaveId; dialog.close(); render(); notice(t("states.saved"), "success");
        if (prior && prior.writable !== record.writable) await refreshAfterSave(record);
    } catch (e) {
        if (connections.some((row) => row.id === id) && !clear) { dialog.close(); render(); notice(t("errors.savedSecretRetry", { code:e?.code || "unknown" }), "error"); }
        else setFormError(clear ? t("errors.savedSecretRetry", { code:e?.code || "unknown" }) : errorText(e?.code));
    }
}
async function refreshAfterSave(c) {
    if (typeof persephone.refreshTree !== "function") { refreshRetryId = c.id; notice(t("errors.refreshUnavailable"), "error"); render(); return; }
    try { await persephone.refreshTree({ type:treeType, config:{ connectionId:c.id } }); refreshRetryId = null; notice(t("states.refreshed"), "success"); }
    catch { refreshRetryId = c.id; notice(t("errors.refreshFailed"), "error"); }
    render();
}
async function openTree(c) {
    if (!treeProviderInstalled) return;
    try {
        const rootPath = c.startFolder || (await persephone.service.request({ op:"home", connectionId:c.id })).path;
        await persephone.openTree({ type:treeType, config:{ connectionId:c.id }, rootPath, title:c.name });
    } catch (e) { notice(errorText(e?.code), "error"); }
}
async function testConnection() {
    setFormError(""); if (!validate()) { setFormError(t("errors.validation")); return; }
    const draft = formDraft(form.elements.password.value || (form.elements.clearPassword.checked ? "" : savedPassword));
    const rev = revision; busy = true; $("test-button").disabled = true; $("test-button").textContent = t("actions.testing");
    $("test-result").hidden = true; $("trust-button").hidden = true; pendingCert = null;
    try {
        const result = await persephone.service.request({ op:"test", connection:draft });
        if (revision !== rev) return;
        const panel = $("test-result"); panel.replaceChildren(); panel.hidden = false;
        if (result?.ok) { panel.className = "test-result success"; panel.textContent = t("states.testOk"); }
        else {
            panel.className = "test-result error"; panel.textContent = errorText(result?.code);
            if ((result?.code === "tls-untrusted" || result?.code === "cert-changed") && result.certificate?.pem && result.certificate?.sha256) {
                pendingCert = result.certificate; const detail = document.createElement("p"); detail.textContent = t("states.certificateDetails", { subject:result.certificate.subject || "—", issuer:result.certificate.issuer || "—", validFrom:result.certificate.validFrom || "—", validTo:result.certificate.validTo || "—" });
                const fingerprint = document.createElement("code"); fingerprint.className = "fingerprint"; fingerprint.textContent = result.certificate.sha256; panel.append(detail, fingerprint); $("trust-button").hidden = false;
            }
        }
    } catch (e) { if (revision === rev) { $("test-result").hidden = false; $("test-result").className = "test-result error"; $("test-result").textContent = errorText(e?.code); } }
    finally { busy = false; $("test-button").disabled = false; $("test-button").textContent = t("actions.test"); }
}
async function trustCertificate() {
    const certificate = pendingCert; if (!certificate || !validate()) return;
    const host = form.elements.host.value.trim(), port = Number(form.elements.port.value), protocol = form.elements.protocol.value;
    const confirmed = await confirm(t("confirm.trustTitle"), t("confirm.trustMessage", { host, port, fingerprint:certificate.sha256, subject:certificate.subject || "—" }), t("actions.trust"));
    if (!confirmed || certificate !== pendingCert) return;
    const c = formDraft(); const old = connections.find((row) => row.id === currentId);
    pendingCert = null;
    if (old && !endpointChanged(old, c)) { const rows = connections.map((row) => row.id === old.id ? { ...row, certificate } : row); await persistConnections(rows); connections = rows; render(); }
    else form.dataset.pendingCertificate = JSON.stringify(certificate);
    $("trust-button").hidden = true; $("test-result").hidden = false; $("test-result").className = "test-result"; $("test-result").textContent = t("states.trustSavedRetest");
    await testConnection();
}
form.addEventListener("submit", save);
form.addEventListener("input", (event) => {
    const prior = connections.find((row) => row.id === currentId);
    if (prior && ["host", "port", "protocol"].includes(event.target.name) && endpointChanged(prior, formDraft(""))) trustCleared = true;
    invalidateTest(); setFormError("");
});
form.addEventListener("change", (event) => {
    if (event.target === form.elements.protocol) updateProtocol(event.target.dataset.oldProtocol || "ftp", event.target.dataset.oldPort || form.elements.port.value);
    event.target.dataset.oldProtocol = form.elements.protocol.value; event.target.dataset.oldPort = form.elements.port.value;
    $("plain-warning").hidden = form.elements.protocol.value !== "ftp"; invalidateTest();
});
$("add-button").addEventListener("click", () => openEditor()); $("retry-load").addEventListener("click", load);
$("test-button").addEventListener("click", testConnection); $("trust-button").addEventListener("click", trustCertificate);
$("cancel-button").addEventListener("click", () => dialog.close()); $("close-dialog").addEventListener("click", () => dialog.close());
$("connection-dialog").addEventListener("close", () => { pendingCert = null; });
$("dialog-title").setAttribute("aria-live", "polite");
$("close-dialog").setAttribute("aria-label", t("actions.close"));
document.querySelectorAll("[data-i18n]").forEach((node) => { node.textContent = t(node.dataset.i18n); });
document.title = t("app.title");
load();

"use strict";

const t = (key, params) => persephone.i18n.t(key, params);
const byId = (id) => document.getElementById(id);
const form = byId("connection-form");
const dialog = byId("connection-dialog");
const confirmDialog = byId("confirm-dialog");
const list = byId("connection-list");
const notice = byId("notice");
const STORAGE_KEY = "SSH_CONNECTIONS";
const TREE_TYPE = "ssh/connection";
const TREE_PROVIDER_INSTALLED = true;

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

function renderConnections() {
    list.replaceChildren();
    if (!storageReady) {
        const loading = document.createElement("p");
        loading.className = "empty-state";
        loading.textContent = storageMalformed ? t("errors.malformed") : t("states.loading");
        list.append(loading);
        byId("add-button").disabled = true;
        return;
    }
    byId("add-button").disabled = false;
    if (connections.length === 0) {
        const empty = document.createElement("p");
        empty.className = "empty-state";
        empty.textContent = t("connections.empty");
        list.append(empty);
        return;
    }
    for (const connection of connections) {
        const card = document.createElement("article");
        card.className = "connection-card";
        const top = document.createElement("div");
        top.className = "connection-top";
        const titleBlock = document.createElement("div");
        const title = document.createElement("h3");
        title.textContent = connection.name;
        const meta = document.createElement("p");
        meta.className = "connection-meta";
        meta.textContent = `${connection.user}@${connection.host}:${connection.port} | ${t(`auth.${connection.authMethod}`)}`;
        titleBlock.append(title, meta);
        const trust = document.createElement("span");
        trust.className = `status-pill ${connection.hostKey ? "trusted" : ""}`;
        trust.textContent = connection.hostKey ? t("states.keyTrusted") : t("states.keyUntrusted");
        top.append(titleBlock, trust);
        card.append(top);
        const writeLabel = document.createElement("label");
        writeLabel.className = "switch-field card-writable";
        const writeToggle = document.createElement("input");
        writeToggle.type = "checkbox";
        writeToggle.checked = connection.writable;
        writeToggle.setAttribute("aria-label", t("a11y.writable", { name: connection.name }));
        writeToggle.addEventListener("change", () => toggleWritable(connection, writeToggle));
        const writeText = document.createElement("span");
        writeText.textContent = t("fields.writable");
        writeLabel.append(writeToggle, writeText);
        card.append(writeLabel);
        const buttons = document.createElement("div");
        buttons.className = "connection-actions";
        const action = (key, labelKey, handler, disabled = false, css = "p-btn p-btn-quiet") => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = css;
            button.textContent = t(labelKey);
            button.disabled = disabled;
            button.addEventListener("click", handler);
            button.setAttribute("aria-label", t(key, { name: connection.name }));
            buttons.append(button);
            return button;
        };
        action("a11y.edit", "actions.edit", () => openForm(connection));
        action("a11y.test", "actions.test", () => openForm(connection, true));
        action("a11y.open", "actions.open", () => openTree(connection), !TREE_PROVIDER_INSTALLED || !connection.hostKey);
        action("a11y.delete", "actions.delete", () => deleteConnection(connection), !hasDeleteApi(), "p-btn p-btn-danger");
        if (refreshPending.has(connection.id)) action("a11y.retryRefresh", "actions.retryRefresh", () => refreshTree(connection));
        card.append(buttons);
        list.append(card);
    }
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

async function deleteConnection(connection) {
    if (!hasDeleteApi()) { setNotice(t("errors.bridgeDelete"), "error"); return; }
    const accepted = await askConfirm({
        title: t("confirm.deleteTitle"),
        message: t("confirm.deleteMessage", { name: connection.name }),
        accept: t("actions.delete"),
    });
    if (!accepted) return;
    try {
        const vars = secretNames(connection.id);
        await deleteSecret(vars.password);
        await deleteSecret(vars.passphrase);
        const next = connections.filter((item) => item.id !== connection.id);
        await persephone.var.set(STORAGE_KEY, JSON.stringify(next));
        connections = next;
        refreshPending.delete(connection.id);
        renderConnections();
        setNotice(t("notices.deleted", { name: connection.name }), "success");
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

async function toggleWritable(connection, toggle = null) {
    try {
        const saved = { ...connection, writable: toggle ? toggle.checked : !connection.writable };
        const next = connections.map((item) => item.id === saved.id ? saved : item);
        await persephone.var.set(STORAGE_KEY, JSON.stringify(next));
        connections = next;
        renderConnections();
        setNotice(t("notices.writableSaved", { state: saved.writable ? t("states.writable") : t("states.readOnly") }), "success");
        await refreshTree(saved);
    } catch (error) {
        if (toggle) toggle.checked = connection.writable;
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
loadConnections();

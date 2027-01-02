// What a connection is in this board: an SSH server. Everything else of the page is the same as in the boards ftp and kudu.

import { widthFor } from "./elements.js";
import { t } from "./i18n.js";

const { var: variables } = window.persephone;
const RECORDS = "SSH_CONNECTIONS";
const AUTH_METHODS = ["agent", "key", "password"];

const secretNames = (id) => ["PASSWORD", "PASSPHRASE"].map((name) => `SSH_${id.toUpperCase().replaceAll("-", "_")}_${name}`);
const fingerprint = ({ algorithm, sha256 }) => `${algorithm} · ${sha256}`;
const isSet = (value) => (value ? undefined : t("fields.empty"));

function isStartFolder(value) {
    if (value === "" || value === "/") return true;
    return value.startsWith("/") && !/[\\\0]/.test(value) && value.slice(1).split("/").every((part) => part && part !== "." && part !== "..");
}

// The service has the same check, and a few more (scripts/connections.mjs). What only it refuses is shown here, so that it can be repaired.
function isRecord(value) {
    return Boolean(value) && ["id", "name", "host", "user", "keyPath", "startFolder"].every((key) => typeof value[key] === "string")
        && isPort(value.port) && AUTH_METHODS.includes(value.authMethod) && typeof value.writable === "boolean"
        && (value.hostKey === null || (typeof value.hostKey?.algorithm === "string" && typeof value.hostKey.sha256 === "string"));
}

const isPort = (value) => Number.isInteger(value) && value >= 1 && value <= 65535;

export const kind = {
    treeType: "ssh/connection",
    hasTerminal: true,

    // ---- what is stored ----

    async load() {
        const text = await variables.get(RECORDS);
        if (!text) return [];
        let records;
        try {
            records = JSON.parse(text);
        } catch {
            // the same as another wrong value
        }
        if (!Array.isArray(records) || !records.every(isRecord)) throw Object.assign(new Error("malformed"), { code: "malformed" });
        return records;
    },
    persist: (records) => variables.set(RECORDS, JSON.stringify(records)),
    secretNames,
    secretName: ({ id, authMethod }) => ({ password: secretNames(id)[0], key: secretNames(id)[1] })[authMethod] ?? null,

    // ---- the grid ----

    columns: () => [
        { key: "host", name: t("fields.host"), width: 185 },
        { key: "port", name: t("fields.port"), width: 60, dataType: "number" },
        { key: "user", name: t("fields.user"), width: 95 },
        { key: "authMethod", name: t("columns.authMethod"), width: widthFor([t("columns.authMethod"), ...AUTH_METHODS.map((method) => t(`auth.${method}`))]), formatValue: (column, { authMethod }) => t(`auth.${authMethod}`) },
        { key: "startFolder", name: t("columns.startFolder"), width: 140, formatValue: (column, { startFolder }) => startFolder || "~" },
        {
            key: "hostKey", name: t("columns.hostKey"), dataType: "string",
            width: widthFor([t("columns.hostKey"), t("states.trusted"), t("states.untrusted")], 16),
            formatValue: (column, { hostKey }) => t(hostKey ? "states.trusted" : "states.untrusted"),
            sortValue: ({ hostKey }) => (hostKey ? 1 : 0),
            render: ({ row, highlight }) =>
                row.hostKey
                    ? `<span class="pk-grid-cell-text">${highlight(t("states.trusted"))}</span>`
                    : `<span class="pk-grid-cell-text"><span class="pk-dot" data-tone="warning"></span> ${highlight(t("states.untrusted"))}</span>`,
        },
    ],
    /** Without one the service says which folder is the user's own. */
    rootPath: ({ startFolder }) => startFolder,

    // ---- the form ----

    fields: () => [
        { name: "name", label: t("fields.name"), check: ({ name }) => isSet(name) },
        { name: "host", label: t("fields.host"), width: "most", check: ({ host }) => isSet(host) },
        { name: "port", label: t("fields.port"), width: "rest", isNumber: true, initial: 22, check: ({ port }) => (isPort(port) ? undefined : t("errors.port")) },
        { name: "user", label: t("fields.user"), check: ({ user }) => isSet(user) },
        { name: "authMethod", label: t("columns.authMethod"), initial: "agent", choices: AUTH_METHODS.map((value) => ({ value, label: t(`auth.${value}`) })) },
        { name: "keyPath", label: t("fields.keyPath"), isShown: ({ authMethod }) => authMethod === "key", check: ({ keyPath }) => isSet(keyPath) },
        { name: "passphrase", label: t("fields.passphrase"), isSecret: true, clearLabel: t("fields.clearPassphrase"), isShown: ({ authMethod }) => authMethod === "key" },
        { name: "password", label: t("fields.password"), isSecret: true, isRequired: true, clearLabel: t("fields.clearPassword"), isShown: ({ authMethod }) => authMethod === "password" },
        {
            name: "startFolder", label: t("columns.startFolder"), placeholder: "/srv/app", hint: t("fields.startFolderHint"),
            check: ({ startFolder }) => (isStartFolder(startFolder) ? undefined : t("errors.startFolder")),
        },
        { name: "writable", label: t("fields.writable"), isCheckbox: true },
    ],
    record: ({ name, host, port, user, authMethod, keyPath, startFolder, writable }) => ({
        name, host, port, user, authMethod, keyPath: authMethod === "key" ? keyPath : "", startFolder, writable,
    }),

    // ---- the test ----

    draft: (record, secret) => ({ ...record, password: record.authMethod === "password" ? secret : "", passphrase: record.authMethod === "key" ? secret : "" }),
    successText: () => t("results.connected"),
    trust: {
        field: "hostKey",
        isNeeded: ({ hostKey }) => !hostKey,
        isSameServer: (a, b) => a.host === b.host && a.port === b.port,
        codes: ["host-key-untrusted", "host-key-changed"],
        found: ({ fingerprint: found }) => found || null,
        text: (isChanged) => t(isChanged ? "errors.hostKeyChanged" : "errors.hostKeyUntrusted"),
        fingerprint,
        rows: (key) => [[t("results.fingerprint"), fingerprint(key)]],
        label: () => t("actions.trust"),
        replaceLabel: () => t("actions.replaceTrust"),
        question: (record, key) => ({ title: t("confirm.replaceTitle"), text: t("confirm.replaceFingerprint", { fingerprint: fingerprint(key) }) }),
    },
    errors: {
        "host-key-untrusted": "errors.hostKeyUntrusted",
        "host-key-changed": "errors.hostKeyChanged",
        "invalid-key": "errors.invalidKey",
        "agent-unavailable": "errors.agentUnavailable",
        "permission-denied": "errors.permission",
        "unknown-connection": "errors.unknownConnection",
        "invalid-path": "errors.invalidRemotePath",
        "invalid-href": "errors.invalidRemotePath",
    },
};

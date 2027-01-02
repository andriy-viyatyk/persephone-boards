// What a connection is in this board: an FTP or FTPS server. Everything else of the page is the same as in the boards kudu and ssh.

import { loadConnections, persistConnections, secretName, validStartFolder } from "../scripts/connections.mjs";
import { widthFor } from "./elements.js";
import { t } from "./i18n.js";

const PROTOCOLS = { ftp: "protocol.ftp", "ftps-explicit": "protocol.explicit", "ftps-implicit": "protocol.implicit" };
const CONTROL = /[\u0000-\u001f\u007f]/;

const defaultPort = (protocol) => (protocol === "ftps-implicit" ? 990 : 21);
const protocolText = (protocol) => t(PROTOCOLS[protocol]);
const isSet = (value) => (value ? undefined : t("fields.empty"));
const hasNoControl = (value) => (CONTROL.test(value) ? t("errors.invalidConnection") : undefined);

export const kind = {
    treeType: "ftp/connection",
    hasTerminal: false,

    // ---- what is stored ----

    async load() {
        try {
            return await loadConnections();
        } catch (error) {
            if (error instanceof SyntaxError || error?.message === "malformed") throw Object.assign(new Error("malformed"), { code: "malformed" });
            throw error;
        }
    },
    persist: persistConnections,
    secretNames: (id) => [secretName(id)],
    secretName: ({ id }) => secretName(id),

    // ---- the grid ----

    columns: () => [
        { key: "host", name: t("fields.host"), width: 180 },
        { key: "port", name: t("fields.port"), width: 60, dataType: "number" },
        {
            key: "protocol", name: t("fields.protocol"), width: widthFor([t("fields.protocol"), ...Object.keys(PROTOCOLS).map(protocolText)], 16),
            formatValue: (column, { protocol }) => protocolText(protocol),
            render: ({ row, highlight }) =>
                `<span class="pk-grid-cell-text">${row.protocol === "ftp" ? `<span class="pk-dot" data-tone="warning"></span> ` : ""}${highlight(protocolText(row.protocol))}</span>`,
        },
        { key: "user", name: t("columns.user"), width: 105, formatValue: (column, { user }) => user || t("fields.anonymous") },
        { key: "startFolder", name: t("columns.startFolder"), width: 125 },
        {
            key: "certificate", name: t("columns.certificate"), dataType: "string",
            width: widthFor(["columns.certificate", "states.pinned", "states.notPinned"].map((key) => t(key))),
            formatValue: (column, { protocol, certificate }) => (protocol === "ftp" ? "" : t(certificate ? "states.pinned" : "states.notPinned")),
            sortValue: ({ protocol, certificate }) => (protocol === "ftp" ? 0 : certificate ? 2 : 1),
        },
    ],
    /** Without one the service says in which folder the server begins. */
    rootPath: ({ startFolder }) => startFolder,

    // ---- the form ----

    fields: () => [
        { name: "name", label: t("fields.name"), check: ({ name }) => isSet(name) },
        { name: "protocol", label: t("fields.protocol"), initial: "ftp", choices: Object.keys(PROTOCOLS).map((value) => ({ value, label: protocolText(value) })) },
        { name: "host", label: t("fields.host"), width: "most", check: ({ host }) => isSet(host) ?? (/\s/.test(host) ? t("errors.invalidConnection") : hasNoControl(host)) },
        {
            name: "port", label: t("fields.port"), width: "rest", isNumber: true, initial: 21,
            check: ({ port }) => (Number.isInteger(port) && port >= 1 && port <= 65535 ? undefined : t("errors.port")),
        },
        {
            name: "user", label: t("columns.user"), placeholder: t("fields.anonymous"),
            // The service refuses a password without a user.
            check: ({ user, password }) => (password && !user ? t("fields.empty") : hasNoControl(user)),
        },
        { name: "password", label: t("fields.password"), isSecret: true, clearLabel: t("fields.clearPassword"), check: ({ password }) => hasNoControl(password) },
        {
            name: "startFolder", label: t("columns.startFolder"), placeholder: "/srv/app", hint: t("fields.startFolderHint"),
            check: ({ startFolder }) => (validStartFolder(startFolder) ? undefined : t("errors.startFolder")),
        },
        { name: "writable", label: t("fields.writable"), isCheckbox: true },
    ],
    /** The port goes with the protocol, as long as the user hasn't entered one of their own. */
    onInput({ protocol, port }, before, set) {
        if (protocol !== before.protocol && port === defaultPort(before.protocol)) set("port", defaultPort(protocol));
    },
    warningAfter: "protocol",
    warning({ protocol }) {
        return protocol === "ftp" ? t("warnings.plain") : undefined;
    },
    record: ({ name, host, port, protocol, user, startFolder, writable }) => ({ name, host, port, protocol, user, startFolder, writable }),

    // ---- the test ----

    draft: (record, password) => ({ ...record, password }),
    successText: () => t("states.testOk"),
    trust: {
        field: "certificate",
        /** Most certificates are known to the system, so one opens without asking. */
        isNeeded: () => false,
        isSameServer: (a, b) => a.host === b.host && a.port === b.port && a.protocol === b.protocol,
        codes: ["tls-untrusted", "cert-changed"],
        found: ({ certificate }) => (certificate?.pem && certificate.sha256 ? certificate : null),
        text: (isChanged) => t(isChanged ? "errors.certChanged" : "errors.tlsUntrusted"),
        fingerprint: ({ sha256 }) => sha256,
        rows: ({ subject, issuer, validFrom, validTo, sha256 }) =>
            [
                [t("certificate.subject"), subject],
                [t("certificate.issuer"), issuer],
                [t("certificate.validFrom"), validFrom],
                [t("certificate.validTo"), validTo],
                ["SHA-256", sha256],
            ].filter(([, value]) => value),
        label: () => t("actions.trust"),
        replaceLabel: () => t("actions.trust"),
        question: ({ host, port }, { subject, sha256 }) => ({
            title: t("confirm.trustTitle"),
            text: t("confirm.trustMessage", { host, port, subject: subject || "—", fingerprint: sha256 }),
        }),
    },
    errors: {
        "tls-untrusted": "errors.tlsUntrusted",
        "cert-changed": "errors.certChanged",
        "permission-denied": "errors.serverPermission",
        "provider-read-only": "errors.readOnly",
        "file-not-found": "errors.pathNotFound",
    },
};

// What a connection is in this board: an app of Azure App Service. Everything else of the page is the same as in the boards ftp and ssh.

import { allowBearerHost, loadConnections, normalizeScmUrl, persistConnections, secretName, validStartFolder, validTenant } from "../scripts/connections.mjs";
import { widthFor } from "./elements.js";
import { t } from "./i18n.js";

const AUTH_METHODS = { "azure-cli": "auth.azureCli", publishing: "auth.publishing" };
const CONTROL = /[\u0000-\u001f\u007f]/;

const authText = (method) => t(AUTH_METHODS[method]);
const isPublishing = ({ authMethod }) => authMethod === "publishing";
const isUnencrypted = (url) => /^http:/i.test(url.trim());
const isSet = (value) => (!value ? t("fields.empty") : CONTROL.test(value) ? t("errors.invalidConnection") : undefined);

export const kind = {
    treeType: "kudu/connection",
    hasTerminal: true,

    // ---- what is stored ----

    async load() {
        try {
            return await loadConnections();
        } catch (error) {
            if (error?.message === "malformed") throw Object.assign(error, { code: "malformed" });
            throw error;
        }
    },
    persist: persistConnections,
    secretNames: (id) => [secretName(id)],
    secretName: (record) => (isPublishing(record) ? secretName(record.id) : null),

    // ---- the grid ----

    columns: () => [
        {
            key: "scmUrl", name: t("columns.scmUrl"), width: 340,
            render: ({ row, highlight }) =>
                `<span class="pk-grid-cell-text">${isUnencrypted(row.scmUrl) ? `<span class="pk-dot" data-tone="warning"></span> ` : ""}${highlight(row.scmUrl)}</span>`,
        },
        { key: "authMethod", name: t("columns.authMethod"), width: widthFor([t("columns.authMethod"), ...Object.keys(AUTH_METHODS).map(authText)]), formatValue: (column, { authMethod }) => authText(authMethod) },
        { key: "startFolder", name: t("columns.startFolder"), width: 140, formatValue: (column, { startFolder }) => `/${startFolder}` },
    ],
    rootPath: ({ startFolder }) => `/${startFolder}`,

    // ---- the form ----

    fields: () => [
        { name: "name", label: t("fields.name"), check: ({ name }) => isSet(name) },
        {
            name: "scmUrl", label: t("fields.scmUrl"), placeholder: "my-app",
            check: ({ scmUrl, authMethod }) => {
                const url = normalizeScmUrl(scmUrl);
                if (!url) return t("errors.scmUrl");
                // A token of the Azure CLI goes to hosts of Azure only.
                return authMethod === "azure-cli" && !allowBearerHost(url) ? t("errors.tokenHost") : undefined;
            },
        },
        { name: "authMethod", label: t("fields.authMethod"), initial: "azure-cli", choices: Object.keys(AUTH_METHODS).map((value) => ({ value, label: authText(value) })) },
        {
            name: "tenant", label: t("fields.tenant"), placeholder: "contoso.onmicrosoft.com", isShown: (values) => !isPublishing(values),
            check: ({ tenant }) => (validTenant(tenant) ? undefined : t("errors.tenant")),
        },
        { name: "user", label: t("fields.user"), isShown: isPublishing, check: ({ user }) => isSet(user) },
        {
            name: "password", label: t("fields.password"), isSecret: true, isRequired: true, clearLabel: t("fields.clearPassword"), isShown: isPublishing,
            check: ({ password }) => (CONTROL.test(password) ? t("errors.invalidConnection") : undefined),
        },
        {
            name: "startFolder", label: t("columns.startFolder"), initial: "site/wwwroot", hint: t("fields.startFolderHint"),
            check: ({ startFolder }) => (validStartFolder(startFolder) ? undefined : t("errors.startFolder")),
        },
        { name: "writable", label: t("fields.writable"), isCheckbox: true },
    ],
    warningAfter: "scmUrl",
    warning: (values) => (isPublishing(values) && isUnencrypted(values.scmUrl) ? t("warnings.unencrypted") : undefined),
    record: (values) => ({
        name: values.name,
        scmUrl: normalizeScmUrl(values.scmUrl) ?? values.scmUrl,
        authMethod: values.authMethod,
        tenant: isPublishing(values) ? "" : values.tenant,
        user: isPublishing(values) ? values.user : "",
        startFolder: values.startFolder,
        writable: values.writable,
    }),

    // ---- the test ----

    draft: (record, password) => ({ ...record, password }),
    successText: ({ method }) => t(method === "azure-cli" ? "states.testAzureCli" : "states.testPublishing"),
    errors: {
        "cli-missing": "errors.cliMissing",
        "cli-login": "errors.cliLogin",
        "token-host": "errors.tokenHost",
        "permission-denied": "errors.serverPermission",
        "provider-read-only": "errors.readOnly",
        "file-not-found": "errors.pathNotFound",
        conflict: "errors.conflict",
        precondition: "errors.precondition",
        "too-large": "errors.tooLarge",
        "server-error": "errors.serverError",
    },
};

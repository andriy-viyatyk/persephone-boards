// What was read, as the things that the page lists: certificates, requests, keys, and what can't be read.

import { t } from "./i18n.js";

const DAY = 86400000;

/**
 * `parsed` is what cert-parser.js returns. An entry has `key`, `kind` ("certificate", "csr", "private-key", "unsupported", "error"),
 * `name`, and `record` or `label` and `error`; a certificate also `sha1`, `sha256` and `state`.
 */
export async function contentsOf(parsed) {
    const entries = await Promise.all(parsed.certs.map(async (record) => {
        const [sha1, sha256] = await Promise.all([fingerprint(record.der, "SHA-1"), fingerprint(record.der, "SHA-256")]);
        return { key: sha256, kind: "certificate", name: certificateName(record), record, sha1, sha256, state: stateOf(record) };
    }));
    // The same certificate may be there twice. Otherwise its key is the same after the file has changed, and it stays selected.
    const seen = new Set();
    for (const [index, entry] of entries.entries()) {
        if (seen.has(entry.key)) entry.key += ` ${index}`;
        seen.add(entry.key);
    }
    for (const [index, row] of parsed.rows.entries()) {
        const isRequest = row.kind === "csr";
        entries.push({ key: `${row.kind} ${index}`, kind: row.kind, name: isRequest ? row.name || t("input.csr") : row.label, label: row.label, error: row.error, record: row });
    }
    // A PKCS#12 file only says that there is a key.
    if (parsed.privateKey && !parsed.rows.some((row) => row.kind === "private-key")) entries.push({ key: "private-key", kind: "private-key", name: "PRIVATE KEY", label: parsed.format });
    return entries;
}

// A certificate of a website may have no subject at all: then its first name says what it is for.
function certificateName({ name, extensions }) {
    const firstName = extensions.find((extension) => extension.oid === "2.5.29.17")?.decoded?.split("\n")[0].replace(/^[^:]*: /, "");
    return name || firstName || t("certificate.fallback");
}

// Of the original bytes, and not of a certificate that was written again.
async function fingerprint(bytes, algorithm) {
    const digest = new Uint8Array(await crypto.subtle.digest(algorithm, bytes));
    return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(":");
}

/** Only what the dates say. Nothing here knows whether the certificate is trusted. */
function stateOf({ notBefore, notAfter }) {
    const start = new Date(notBefore).getTime();
    const end = new Date(notAfter).getTime();
    const now = Date.now();
    if (end < now) return { text: t("validity.expired"), tone: "danger" };
    if (start > now) return { text: t("validity.notYet"), tone: "warning" };
    if (end - now < 30 * DAY) return { text: t("validity.expiring"), tone: "warning" };
    return { text: t("validity.within"), tone: "success" };
}

// What is seen of one certificate or request.

import { copyButton, dot, element, section, value } from "./elements.js";
import { locale, t } from "./i18n.js";

// The extensions that most people look for, in this order, with their translated names.
const COMMON = {
    "2.5.29.17": "field.subject.alternative.names",
    "2.5.29.15": "field.key.usage",
    "2.5.29.37": "field.extended.key.usage",
    "2.5.29.19": "field.basic.constraints",
    "2.5.29.35": "field.authority.key.identifier",
    "2.5.29.14": "field.subject.key.identifier",
    "2.5.29.31": "field.crl.distribution.points",
    "1.3.6.1.5.5.7.1.1": "field.authority.information.access",
    "2.5.29.32": "field.certificate.policies",
};

/** `site`: title and address of the website, or nothing for a file. */
export function showOverview({ record, state, sha1, sha256 }, site) {
    const decoded = (oid) => record.extensions.find((extension) => extension.oid === oid)?.decoded;
    const status = element("span");
    status.append(dot(state.tone), " ", state.text);
    return [
        ...section(t("status.siteCertificate"), site ? [[t("field.title"), site.title], [t("field.opened.from"), site.sourceUrl]] : []),
        ...section(t("card.identityValidity"), [
            [t("field.subject"), record.subject || t("count.none")],
            [t("field.issuer"), record.issuer || t("count.none")],
            [t("field.status"), status],
            [t("field.valid.from"), showDate(record.notBefore)],
            [t("field.valid.until"), showDate(record.notAfter)],
            [t("field.serial.number"), record.serial],
            [t("field.public.key"), record.publicKeyDetails],
            [t("field.signature.algorithm"), record.signatureAlgorithm],
            [t("field.x.509.version"), record.version],
        ]),
        ...section(t("fingerprints.title"), [["SHA-256", sha256], ["SHA-1", sha1]]),
        ...section(t("card.commonExtensions"), Object.entries(COMMON).map(([oid, name]) => [t(name), decoded(oid)])),
    ];
}

export function showExtensions({ record }) {
    if (!record.extensions.length) return [element("p", "cv-note", t("extensions.empty"))];
    return section("", record.extensions.map(extensionRow));
}

export function showPem({ record }) {
    const pem = pemOf(record.der);
    const node = element("section", "cv-section");
    const size = `${new Intl.NumberFormat(locale).format(record.der.length)} ${t("common.bytes")}`;
    const head = element("div", "cv-pem-head");
    head.append(element("h2", "", t("certificate.pem.title")), element("span", "cv-note", `${t("field.der.size")}: ${size}`), copyButton(pem, t("action.copy")));
    node.append(head, element("pre", "cv-pem", pem));
    return [node];
}

export function showRequest({ record }) {
    return [
        ...section(t("input.csr"), [
            [t("field.subject"), record.subject || t("count.none")],
            [t("field.public.key"), record.publicKeyDetails],
            [t("field.signature.algorithm"), record.signatureAlgorithm],
        ]),
        ...section(t("field.requested.extensions"), record.extensions.map(extensionRow)),
    ];
}

function extensionRow({ oid, name, critical, decoded, rawHex }) {
    const known = COMMON[oid] ? t(COMMON[oid]) : name || t("extension.unknown");
    const head = element("span", "cv-extension", known);
    if (critical) head.append(" ", element("span", "pk-tag", t("extension.critical")));
    const raw = rawHex ? [value(rawHex, "cv-raw")] : [];
    return [[head, element("span", "cv-oid", oid)], decoded ? [value(decoded), ...raw] : [element("span", "cv-note", t("extensions.raw")), ...raw]];
}

// In UTC, as certificates are compared, and how far away it is.
function showDate(date) {
    const time = new Date(date);
    if (Number.isNaN(time.getTime())) return t("date.unavailable");
    const node = value(time.toISOString().replace("T", " ").replace(".000Z", " UTC"));
    node.lastChild.before(element("span", "cv-note", fromNow(time)));
    return node;
}

function fromNow(time) {
    const days = Math.round((time - Date.now()) / 86400000);
    const [amount, unit] = Math.abs(days) < 60 ? [days, "day"] : Math.abs(days) < 730 ? [days / 30.44, "month"] : [days / 365.25, "year"];
    return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(Math.round(amount), unit);
}

function pemOf(der) {
    let binary = "";
    for (const byte of der) binary += String.fromCharCode(byte);
    return ["-----BEGIN CERTIFICATE-----", ...btoa(binary).match(/.{1,64}/g), "-----END CERTIFICATE-----"].join("\n");
}

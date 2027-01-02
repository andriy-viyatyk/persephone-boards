import basicFtp from "../lib/basic-ftp.bundle.cjs";
import { tlsOptions, probeCertificate, validPin } from "./tls.mjs";
import { validateDraft } from "./connections.mjs";

const { Client } = basicFtp;
const errorCode = (error) => {
    const code = String(error?.code || "").toUpperCase();
    if (code === "ETIMEDOUT" || /timeout|timed out/iu.test(error?.message || "")) return "timeout";
    if (["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "ECONNRESET", "EAI_AGAIN"].includes(code)) return "host-unreachable";
    if (code === "CERT_CHANGED" || error?.message === "cert-changed") return "cert-changed";
    if (["ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT", "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "ERR_TLS_CERT_SIGNATURE_ALGORITHM_UNSUPPORTED"].includes(code)) return "tls-verification";
    if (/certificate|certificat|self.signed|unknown.ca|unable.to.verify|hostname|issuer|certificate verify/iu.test(`${code} ${error?.message || ""}`)) return "tls-verification";
    if (/^4\d\d|^5\d\d/u.test(String(error?.message || ""))) return "auth-failed";
    return "service-error";
};
export async function createAuthenticatedClient(record, password, timeoutMs = 12_000, onCreate) {
    const client = new Client(timeoutMs);
    onCreate?.(client);
    client.ftp.verbose = false;
    try {
        if (record.protocol === "ftps-implicit") await client.connectImplicitTLS(record.host, Number(record.port), tlsOptions(record.host, record.certificate));
        else {
            await client.connect(record.host, Number(record.port));
            if (record.protocol === "ftps-explicit") await client.useTLS(tlsOptions(record.host, record.certificate));
        }
        // TLS peer validation finishes before login; explicitly pass empty passwords as-is.
        // Without a user it is an anonymous login, whose name and password basic-ftp knows.
        try { await (record.user ? client.login(record.user, password) : client.login()); }
        catch (error) {
            // Keep a non-secret marker for watch retry policy; public errors remain normalized.
            if (error && typeof error === "object" && /\b(?:530|532)\b/u.test(String(error?.message || ""))) error.internalCategory = "authentication";
            throw error;
        }
        await client.useDefaultSettings();
        return client;
    } catch (error) {
        try { client.close(); } catch { /* best effort */ }
        throw error;
    }
}
export async function testDraft(draft) {
    const invalid = validateDraft(draft);
    if (invalid) return { ok:false, code:invalid };
    if (draft.certificate && !validPin(draft.certificate)) return { ok:false, code:"invalid-connection" };
    if (!draft.user && draft.password) return { ok:false, code:"invalid-connection" };
    let client;
    try {
        client = await createAuthenticatedClient(draft, draft.password, 12_000);
        return { ok:true };
    } catch (error) {
        let code = errorCode(error);
        if (draft.protocol !== "ftp" && ["tls-verification", "cert-changed"].includes(code)) {
            let certificate = null;
            try { certificate = await probeCertificate(draft.host, Number(draft.port), draft.protocol); } catch { /* certificate evidence is optional; never infer a fingerprint */ }
            if (draft.certificate) return { ok:false, code:"cert-changed", ...(certificate ? { certificate } : {}) };
            if (code === "tls-verification" || certificate) return { ok:false, code:"tls-untrusted", ...(certificate ? { certificate } : {}) };
        }
        return { ok:false, code };
    } finally { try { client?.close(); } catch { /* close is best effort */ } }
}

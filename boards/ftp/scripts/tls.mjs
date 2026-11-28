import tls from "node:tls";
import net from "node:net";
import { createHash, X509Certificate } from "node:crypto";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex").toUpperCase().match(/.{2}/gu).join(":");
const dnsName = (host) => !net.isIP(host);
export function tlsOptions(host, pin) {
    if (!pin) return { rejectUnauthorized: true, ...(dnsName(host) ? { servername: host } : {}) };
    const expected = pin.sha256.toUpperCase();
    return { ca:[pin.pem], allowPartialTrustChain:true, rejectUnauthorized:true,
        ...(dnsName(host) ? { servername:host } : {}),
        checkServerIdentity(_hostname, cert) {
            if (!cert?.raw || sha256(cert.raw) !== expected) return new Error("cert-changed");
            return undefined;
        } };
}
export function certificateDetails(cert) {
    const raw = cert?.raw;
    if (!Buffer.isBuffer(raw) || raw.length === 0) return null;
    const x509 = new X509Certificate(raw);
    const pem = `-----BEGIN CERTIFICATE-----\n${raw.toString("base64").match(/.{1,64}/gu).join("\n")}\n-----END CERTIFICATE-----\n`;
    return { sha256:sha256(raw), pem, subject:x509.subject, issuer:x509.issuer, validFrom:x509.validFrom, validTo:x509.validTo };
}
export function validPin(pin) {
    if (!pin || typeof pin.pem !== "string" || typeof pin.sha256 !== "string") return false;
    try {
        const cert = new X509Certificate(pin.pem);
        return sha256(cert.raw) === pin.sha256;
    } catch { return false; }
}
function waitForData(socket, predicate, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
        let data = "";
        const timer = setTimeout(() => finish(new Error("timeout")), timeoutMs); timer.unref?.();
        const onData = (chunk) => { data += chunk.toString("utf8"); if (predicate(data)) finish(null, data); };
        const onError = (error) => finish(error);
        const onClose = () => finish(new Error("host-unreachable"));
        const finish = (error, value) => { clearTimeout(timer); socket.off("data", onData); socket.off("error", onError); socket.off("close", onClose); error ? reject(error) : resolve(value); };
        socket.on("data", onData); socket.once("error", onError); socket.once("close", onClose);
    });
}
export async function probeCertificate(host, port, protocol) {
    let socket;
    try {
        if (protocol === "ftps-implicit") {
            socket = tls.connect({ host, port, rejectUnauthorized:false, ...(dnsName(host) ? { servername:host } : {}) });
            await new Promise((resolve, reject) => { socket.once("secureConnect", resolve); socket.once("error", reject); });
        } else {
            socket = net.createConnection({ host, port });
            await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
            await waitForData(socket, (value) => /(?:^|\r\n)220[ -]/u.test(value));
            socket.write("AUTH TLS\r\n");
            const response = await waitForData(socket, (value) => /(?:^|\r\n)\d{3}[ -]/u.test(value));
            if (!/(?:^|\r\n)234[ -]/u.test(response)) throw new Error("tls-probe-rejected");
            socket.removeAllListeners("data");
            const rawSocket = socket; socket = tls.connect({ socket:rawSocket, rejectUnauthorized:false, ...(dnsName(host) ? { servername:host } : {}) });
            await new Promise((resolve, reject) => { socket.once("secureConnect", resolve); socket.once("error", reject); });
        }
        const details = certificateDetails(socket.getPeerCertificate(true));
        if (!details) throw new Error("certificate-missing");
        return details;
    } finally { socket?.destroy(); }
}

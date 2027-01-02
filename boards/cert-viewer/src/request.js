// A request of Persephone to show the certificates of a website: { title, certificates, source }, and what the page keeps of it.

/** Checks a request and returns what is kept of it: { title, certificates, sourceUrl }. */
export function readRequest(request) {
    if (request.id !== "certificate.view") throw new Error(`Unsupported capability request: ${request.id || "(missing id)"}`);
    if (request.version !== 1) throw new Error(`Unsupported certificate.view version: ${request.version}`);
    const { title, certificates, source } = request.payload || {};
    if (source !== undefined && typeof source?.url !== "string") throw new Error("The certificate request source needs a URL.");
    return checkChain({ title, certificates, sourceUrl: source?.url });
}

/** The same check for what the page has kept. */
export function checkChain(chain) {
    const { title, certificates, sourceUrl } = chain || {};
    if (typeof title !== "string" || !title.trim()) throw new Error("The certificate request needs a non-empty title.");
    if (!Array.isArray(certificates) || !certificates.length) throw new Error("The certificate request needs a non-empty certificates array.");
    if (sourceUrl !== undefined && typeof sourceUrl !== "string") throw new Error("The certificate source URL is invalid.");
    return { title, certificates, sourceUrl };
}

/** The certificates of a chain in the order they came: the one of the website first. */
export function parseChain({ title, certificates }) {
    return window.CertParser.parseCertificateChain(certificates.map(decode), title);
}

function decode(text, index) {
    let binary;
    try {
        binary = atob(text);
    } catch (error) {
        throw new Error(`Certificate ${index + 1} is not valid base64.`);
    }
    if (btoa(binary) !== text) throw new Error(`Certificate ${index + 1} is not canonical base64.`);
    return Uint8Array.from(binary, (letter) => letter.charCodeAt(0));
}

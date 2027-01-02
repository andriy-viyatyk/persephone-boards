// Where the certificates come from, one after the other: a request of Persephone, the file of the page, or the request that the page has kept.

import { contentsOf } from "./contents.js";
import { errorText } from "./elements.js";
import { t } from "./i18n.js";
import { isReportShown, showMessage, showReport, startSplitter } from "./page.js";
import { askPassword } from "./password.js";
import { checkChain, parseChain, readRequest } from "./request.js";

const P = window.persephone;
const KEPT_CHAIN = "certificate-chain"; // in the state of the page, so that it is there again after a restart
const LIST_WIDTH = "list-width";
const CANCELLED = Symbol("cancelled");

let latest = 0;
let isFromRequest = false;
const answered = new Set();

export async function startViewer() {
    showMessage(t("status.loadingFile"), { isBusy: true });
    P.toolbar.set([{ id: "reload", type: "button", title: t("toolbar.reload"), icon: { name: "refresh" } }]);
    P.statusBar.set([
        { id: "summary", type: "text", text: t("status.loading"), tone: "muted" },
        { id: "scope", type: "text", text: t("status.scope"), tone: "muted", align: "end" },
    ]);
    P.toolbar.onAction(({ id }) => id === "reload" && load());
    void P.storage.get(LIST_WIDTH).catch(() => 0).then((width) => startSplitter(width, (size) => P.storage.set(LIST_WIDTH, size).catch(() => {})));

    // Not there in the VS Code extension: the board only opens its file then.
    if (P.intent) {
        window.addEventListener("pagehide", P.intent.onRequest(answer), { once: true });
        const request = P.intent.get();
        if (request) void answer(request);
    }
    if (!answered.size) await load();
}

/** Every request is settled, also one that fails or comes too late. */
async function answer(request) {
    if (answered.has(request.requestId)) return;
    answered.add(request.requestId);
    try {
        const isShown = await show(async () => {
            const chain = readRequest(request);
            const opened = await openChain(chain);
            await P.pageState.set(KEPT_CHAIN, JSON.stringify(chain));
            isFromRequest = true;
            return opened;
        }, { error: "errors.openSiteCertificate", status: "status.requestFailed" });
        if (isShown) request.resolve();
        else request.reject("Certificate request was superseded before it could be displayed.");
    } catch (error) {
        request.reject(errorText(error));
    }
}

async function load() {
    const path = isFromRequest ? "" : await P.getFilePath();
    await show(() => (path ? openFile(path) : openKept()), path ? { error: "errors.inspectFile", status: "errors.inspectFile" } : { error: "errors.restoreSiteCertificate", status: "status.restoreFailed" }).catch(() => {}); // it is on the page
}

/** Shows what `open` returns. Returns false when something else was opened meanwhile, and throws what `open` has thrown. */
async function show(open, failed) {
    const turn = ++latest;
    P.toolbar.update([{ id: "reload", disabled: true }]);
    setStatus(t("status.loading"));
    if (!isReportShown()) showMessage(t("status.loadingFile"), { isBusy: true });
    try {
        const opened = await open();
        if (turn !== latest) return false;
        if (opened === CANCELLED) {
            showMessage(t("status.passwordCancelled"), { action: { label: t("password.open"), onClick: load } });
            setStatus(t("status.passwordCancelled"));
        } else if (!opened) {
            showMessage(t("status.noFile"), { text: t("empty.supportedFormats") });
            setStatus(t("status.noFile"));
        } else {
            showReport(opened.entries, opened);
            setStatus(opened.summary, "normal");
        }
        return true;
    } catch (error) {
        if (turn === latest) {
            showMessage(t(failed.error), { text: errorText(error), tone: "danger" });
            setStatus(t(failed.status), "error");
        }
        throw error;
    } finally {
        if (turn === latest) P.toolbar.update([{ id: "reload", disabled: false }]);
    }
}

async function openFile(path) {
    const { parse } = window.CertParser;
    const bytes = await P.readFile(path, { encoding: "binary" });
    let parsed;
    try {
        parsed = await parse(bytes, path, "");
    } catch (error) {
        if (!error.needsPassword) throw error;
        parsed = await askPassword((password) => parse(bytes, path, password));
        if (!parsed) return CANCELLED;
    }
    const entries = await contentsOf(parsed);
    if (!entries.length) throw new Error("No supported certificates, requests, or recognizable public blocks were found.");
    const parts = [parsed.format, parsed.certs.length && countText(parsed), parsed.isCsr && t("status.request")];
    return { entries, isUnclear: Boolean(parsed.orderNote), summary: parts.filter(Boolean).join(t("status.summarySeparator")) };
}

async function openKept() {
    const kept = await P.pageState.get(KEPT_CHAIN);
    return kept === undefined ? undefined : openChain(checkChain(JSON.parse(kept)));
}

async function openChain(chain) {
    const parsed = parseChain(chain);
    return { entries: await contentsOf(parsed), site: chain, isOrdered: true, isUnclear: false, summary: t("status.siteSummary", { label: countText(parsed), title: chain.title }) };
}

const countText = ({ certs }) => t("status.certificates", { count: certs.length });

const setStatus = (text, tone = "muted") => P.statusBar.update("summary", { text, tone });

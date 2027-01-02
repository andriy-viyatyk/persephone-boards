// What is installed: the engine, the models, the graphics device, and the licenses.
// The service knows it and tells it in a snapshot after every change.

import { ask, Dialog, icon, notify, Select } from "../lib/ui-kit/core.js";
import { formatBytes } from "./format.js";
import { t } from "./i18n.js";
import { ServiceChannel } from "./service.js";

const RUNTIME = "runtime";
const MODELS = [
    { file: "ggml-large-v3-turbo-q5_0.bin", name: "Large v3 Turbo", label: "models.large" },
    { file: "ggml-small-q5_1.bin", name: "Small", label: "models.small" },
    { file: "ggml-base-q5_1.bin", name: "Base", label: "models.base" },
    { file: "ggml-medium-q5_0.bin", name: "Medium", label: "models.medium" },
    { file: "ggml-large-v3-q5_0.bin", name: "Large v3", label: "models.largeV3" },
];
const PHASES = { downloading: "phase.downloading", verifying: "phase.verifying", extracting: "phase.extracting" };

const byId = (id) => document.getElementById(id);

function make(tag, className, ...children) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.append(...children);
    return element;
}

/** One thing that can be downloaded: its name, what it is, and a button for what can be done with it. */
class AssetRow {
    constructor({ asset, name, label, send }) {
        Object.assign(this, { asset, name, label, send });
        this.radio = make("input", "pk-radio");
        this.radio.type = "radio";
        this.radio.name = "model";
        this.radio.addEventListener("change", () => send({ type: "use", model: asset }));
        this.hint = make("span", "pk-field-hint");
        const text = make("span", "st-asset-text", make("span", "st-asset-name", name), this.hint);
        const isModel = asset !== RUNTIME;
        const main = isModel ? make("label", "pk-choice", this.radio, text) : text;
        if (isModel) main.title = asset;

        this.buttons = {
            download: this.button("download", "models.download", () => send({ type: "download", asset })),
            remove: this.button("delete", "models.remove", () => this.remove()),
            cancel: this.button("close", "models.cancel", () => send({ type: "cancel", asset })),
        };
        this.progress = make("progress", "pk-progress");
        this.progress.setAttribute("aria-label", name);
        this.error = make("span", "pk-field-error");
        this.error.setAttribute("role", "alert");
        this.root = make("div", "st-asset", main, ...Object.values(this.buttons), this.progress, this.error);
        this.root.dataset.name = isModel ? `model-${asset}` : RUNTIME;
    }

    button(iconName, text, onClick) {
        const button = make("button", "pk-icon-button", icon(iconName));
        button.type = "button";
        button.title = t(text);
        button.setAttribute("aria-label", `${t(text)}: ${this.name}`);
        button.dataset.name = text.replace("models.", "");
        button.addEventListener("click", onClick);
        return button;
    }

    async remove() {
        const isSure = await ask({ title: t("models.removeQuestion", { name: this.name }), text: t("models.removeText", { size: formatBytes(this.size) }), action: t("models.remove"), danger: true });
        if (isSure) this.send({ type: "remove", asset: this.asset });
    }

    show({ isInstalled, isActive, isRunning, progress, size, error }) {
        this.size = size;
        const sizeText = size ? formatBytes(size) : "";
        const state = progress ? "loading" : isInstalled ? "installed" : "missing";
        this.root.dataset.state = state;
        this.radio.disabled = !isInstalled;
        this.radio.checked = isInstalled && isActive;
        this.buttons.download.hidden = state !== "missing";
        this.buttons.remove.hidden = state !== "installed";
        this.buttons.cancel.hidden = state !== "loading";
        this.progress.hidden = !progress;
        this.error.hidden = !error;
        this.error.textContent = error ? t("models.downloadError", { message: error }) : "";

        if (progress) {
            this.progress.max = progress.total || 1;
            this.progress.value = progress.loaded;
            this.hint.textContent = t("models.progress", { phase: t(PHASES[progress.phase] ?? "phase.downloading"), loaded: formatBytes(progress.loaded), total: formatBytes(progress.total) });
        } else if (this.asset === RUNTIME) {
            const dot = make("span", "pk-dot");
            if (isInstalled) dot.dataset.tone = isRunning ? "success" : "";
            this.hint.replaceChildren(dot, isRunning ? t("engine.running") : isInstalled ? t("models.installed") : [t("models.missing"), sizeText].filter(Boolean).join(" · "));
        } else {
            this.hint.textContent = [t(this.label), sizeText].filter(Boolean).join(" · ");
        }
    }
}

/** `onChange({ isKnown, isReady, size, isLoading })`: whether one can transcribe now, and what is missing for it. */
export function showAssets({ onChange }) {
    let snapshot = null;
    const errors = new Map(); // what went wrong with a download, until the next one
    const send = (message) => {
        if (message.type === "download") errors.delete(message.asset);
        return channel.send(message);
    };

    const runtime = new AssetRow({ asset: RUNTIME, name: "whisper.cpp", send });
    const models = MODELS.map(({ file, name, label }) => new AssetRow({ asset: file, name, label, send }));
    byId("runtime-row").append(runtime.root);
    byId("model-list").append(...models.map((row) => row.root));

    let devices = [];
    const device = new Select({ label: byId("gpu-row").firstElementChild, onChange: (value) => send({ type: "gpu-device", index: value }) });
    device.root.dataset.name = "gpu-device";
    byId("gpu-row").insertBefore(device.mount(), byId("gpu-hint"));

    const licenses = new Licenses((file) => send({ type: "license", file }));
    byId("licenses").addEventListener("click", () => licenses.open(snapshot?.assets?.licenses ?? []));

    const channel = new ServiceChannel(
        { type: "downloads" },
        {
            onMessage(message) {
                if (message.type === "snapshot") {
                    const { lastDownload } = message;
                    if (lastDownload?.phase === "failed") errors.set(lastDownload.asset, lastDownload.error || t("error.generic"));
                    snapshot = message;
                    show();
                } else if (message.type === "license-text") licenses.show(message.file, message.text);
                else if (message.type === "error") {
                    notify(message.message || t("error.generic"), { tone: "danger" });
                    show(); // the choice that the user has made is not the one that counts
                }
            },
            onLost: (reason) => reason && notify(reason, { tone: "danger" }),
        },
    );

    const isInstalled = (asset) => (asset === RUNTIME ? snapshot.assets?.runtime : snapshot.assets?.models?.[asset]) === true;

    function show() {
        if (!snapshot) return;
        const progress = new Map((snapshot.progress ?? []).map((item) => [item.asset, item]));
        for (const row of [runtime, ...models]) {
            row.show({
                isInstalled: isInstalled(row.asset),
                isActive: row.asset === snapshot.activeModel,
                isRunning: snapshot.engine === "running",
                progress: progress.get(row.asset),
                size: snapshot.sizes?.[row.asset],
                error: errors.get(row.asset),
            });
        }
        showDevices();
        const missing = missingAssets();
        onChange({
            isReady: missing.length === 0,
            size: missing.reduce((sum, asset) => sum + (snapshot.sizes?.[asset] ?? 0), 0),
            isLoading: missing.some((asset) => progress.has(asset)),
        });
    }

    const missingAssets = () => (snapshot ? [RUNTIME, snapshot.activeModel].filter((asset) => !isInstalled(asset)) : []);

    /** The names are known only after the engine has run once; one alone is no choice. */
    function showDevices() {
        const items = (snapshot.gpuDevices ?? []).map(({ index, name }) => ({ value: index, label: name }));
        device.root.hidden = items.length < 2;
        byId("gpu-hint").hidden = items.length >= 2;
        byId("gpu-hint").textContent = items[0]?.label ?? t("gpu.hint");
        // An open list would jump when it is filled again with the same.
        if (JSON.stringify(items) !== JSON.stringify(devices)) device.update({ items: (devices = items) });
        device.update({ value: snapshot.gpuDevice ?? 0 });
    }

    return {
        connect: () => channel.connect(),
        /** Everything that is missing, with one click. */
        install: () => missingAssets().forEach((asset) => send({ type: "download", asset })),
    };
}

/** The notices lie with the engine, outside of the board, so the service reads each when it is looked at. */
class Licenses {
    constructor(load) {
        this.load = load;
        this.files = [];
        const link = make("a", "st-link", "MIT");
        link.href = "https://github.com/openai/whisper/blob/main/LICENSE";
        link.target = "_blank";
        link.rel = "noreferrer";
        this.select = new Select({ label: t("licenses.title"), onChange: (file) => this.choose(file) });
        this.select.root.dataset.name = "license-file";
        this.text = make("pre", "st-license");
        this.text.tabIndex = 0;
        this.empty = make("p", "st-small", t("licenses.empty"));
        this.dialog = new Dialog({
            title: t("licenses.title"),
            content: make("div", "st-licenses", make("p", "", `${t("licenses.model")} `, link, "."), make("p", "", t("licenses.runtime")), this.empty, this.select.mount(), this.text),
            width: 720,
            height: 520,
            buttons: [{ label: t("kit.close") }],
        });
    }

    open(files) {
        const hasFiles = files.length > 0;
        this.empty.hidden = hasFiles;
        this.select.root.hidden = this.text.hidden = !hasFiles;
        if (hasFiles) {
            this.select.update({ items: files.map((file) => ({ value: file, label: file.replace(/^licenses\//, "").replace(/\.txt$/, "") })) });
            this.choose(files.includes(this.file) ? this.file : files[0]);
        }
        this.dialog.open();
    }

    choose(file) {
        this.file = file;
        this.select.update({ value: file });
        this.load(file);
    }

    show(file, text) {
        if (file !== this.file) return;
        this.text.textContent = text;
        this.text.scrollTop = 0;
    }
}

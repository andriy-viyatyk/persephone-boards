// The recorder: what is captured, kept, played and saved. What is seen of it is in page.js.

import { ask, isCtrlKey, notify, showProgress } from "../lib/ui-kit/core.js";
import { t } from "./i18n.js";
import { createPage } from "./page.js";
import { saveSettings } from "./settings.js";
import { parseTime } from "./time.js";

const C = window.AudioRecorderConstants;
const LOCK_NAME = "persephone-audio-recorder";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class Recorder {
    /** `options`: what loadSettings gives. */
    constructor(options) {
        this.options = options;
        this.engine = new window.AudioEngineClient({ onPeaks: (peaks) => this.appendPeaks(peaks) });
        this.player = new window.RecordingPlayer(this.engine, (seconds) => this.updatePlayhead(seconds));

        this.ready = false;
        this.recording = false;
        /** Sound has arrived. Between a click on Record and this the page says “Starting…”. */
        this.capturing = false;
        this.stopping = false;
        this.saved = true;
        this.duration = 0;
        this.cropStart = 0;
        this.cropEnd = 0;
        this.playhead = 0;
        this.startedAt = 0;
        this.bytes = 0;
        this.peaks = new Float32Array(0); // longer than what is in it, which is peakLength
        this.peakLength = 0;

        this.channels = [];
        this.mixer = null;
        this.captureToken = 0;
        this.soundArrived = () => {};
        this.restorePrevious = null;
        this.elapsedTimer = 0;
        this.deviceId = "";
        this.error = null;
        this.disposed = false;

        this.page = createPage({
            source: (source) => this.changeOption({ source }),
            device: (deviceId) => {
                this.deviceId = deviceId;
                this.changeOption({ deviceId });
            },
            devicesNeeded: () => this.refreshDevices(),
            volume: (source, value) => this.changeVolume(source, value),
            record: () => this.toggleRecording(),
            play: () => this.togglePlayback(),
            remove: () => this.deleteRecording(),
            seek: (seconds) => this.player.seek(seconds),
            crop: (start, end) => this.cropChanged(start, end),
            cropStart: (text) => this.setCrop(parseTime(text), this.cropEnd),
            cropEnd: (text) => this.setCrop(this.cropStart, parseTime(text)),
            cropReset: () => this.setCrop(0, this.duration),
            startHere: () => this.setCrop(this.playhead, this.cropEnd),
            endHere: () => this.setCrop(this.cropStart, this.playhead),
            save: () => this.saveAsMp3(),
            retry: () => this.start(),
        });
        this.page.showVolume("microphone", this.options.microphoneVolume);
        this.page.showVolume("computer", this.options.computerVolume);
        this.render();
        document.addEventListener("keydown", (event) => this.onKey(event));
        window.addEventListener("pagehide", () => this.dispose());
    }

    // ---- start ----

    async start() {
        this.ready = false;
        this.page.showMessage(t("status.loading"));
        this.render();
        try {
            if (!(await this.acquireLock())) {
                this.page.showMessage(t("lock.unavailable"), { canRetry: true });
                return;
            }
            this.restore(await this.engine.open());
            this.ready = true;
        } catch (error) {
            this.showError(t("error.storage", { message: error.message }));
        }
        this.page.showMessage(t("waveform.empty"));
        this.render();
        if (this.ready) await this.refreshDevices();
    }

    /** Another window of Persephone may have the recording open. After a reload the old page holds it for a moment longer. */
    async acquireLock() {
        if (!navigator.locks) return true;
        const deadline = Date.now() + C.lockWaitMs;
        while (Date.now() < deadline) {
            const hasLock = await new Promise((resolve) => {
                navigator.locks
                    .request(LOCK_NAME, { mode: "exclusive", ifAvailable: true }, (lock) => {
                        resolve(Boolean(lock));
                        if (lock) return new Promise((release) => (this.releaseLock = release));
                    })
                    .catch(() => resolve(false));
            });
            if (hasLock) return true;
            await wait(C.storageRetryMs);
        }
        return false;
    }

    restore({ meta = {}, peaks = new Float32Array(0), bytes = 0 }) {
        this.peaks = peaks;
        this.peakLength = peaks.length;
        this.duration = (meta.frames || 0) / C.sampleRate;
        this.bytes = bytes;
        this.saved = Boolean(meta.saved);
        this.startedAt = meta.startedAt ? Date.parse(meta.startedAt) : 0;
        this.cropStart = Math.min(meta.cropStart || 0, this.duration);
        this.cropEnd = Math.min(meta.cropEnd || this.duration, this.duration);
        if (this.cropEnd - this.cropStart < C.cropMinimumSeconds) [this.cropStart, this.cropEnd] = [0, this.duration];
        this.gainKey = "";
        this.player.setRange(this.cropStart, this.cropEnd);
    }

    // ---- what is seen ----

    state() {
        return {
            source: this.options.source,
            isReady: this.ready,
            isRecording: this.recording,
            isCapturing: this.capturing,
            isStopping: this.stopping,
            isPlaying: this.player.playing,
            duration: this.duration,
            cropStart: this.cropStart,
            cropEnd: this.cropEnd,
            playhead: this.playhead,
            peaks: this.peaks.subarray(0, this.peakLength),
            gain: this.gain(),
        };
    }

    /** Every change of the state ends here. */
    render() {
        this.player.setGain(this.gain());
        this.page.show(this.state());
        this.renderStatus();
    }

    renderStatus() {
        const parts = [];
        if (this.recording) parts.push(t(this.capturing ? "status.recording" : "status.starting"));
        else if (this.duration) parts.push(t(this.saved ? "status.restoredSaved" : "status.restoredUnsaved"));
        if (this.duration) parts.push(t("size.megabytes", { value: (this.bytes / 1024 / 1024).toFixed(1) }));
        window.persephone.setStatusText(parts.join("  ·  "));
    }

    /** One at a time: a new one takes the place of the last. */
    showError(text) {
        this.hideError();
        this.error = notify(text, { tone: "danger" });
    }

    hideError() {
        this.error?.close();
        this.error = null;
    }

    updatePlayhead(seconds) {
        this.playhead = seconds;
        this.page.showTime(this.state());
    }

    updateElapsed() {
        if (!this.recording || !this.mixer) return;
        this.duration = this.mixer.frameCount / C.sampleRate;
        this.cropEnd = this.duration;
        this.bytes = this.mixer.frameCount * C.channels * 2;
        this.page.showTime(this.state());
        this.renderStatus();
    }

    appendPeaks(values) {
        if (!values.length) return;
        const needed = this.peakLength + values.length;
        if (needed > this.peaks.length) {
            const larger = new Float32Array(Math.max(needed, 1024, this.peaks.length * 2));
            larger.set(this.peaks.subarray(0, this.peakLength));
            this.peaks = larger;
        }
        this.peaks.set(values, this.peakLength);
        this.peakLength = needed;
        this.page.showTime(this.state());
    }

    // ---- what is recorded ----

    changeOption(changes) {
        Object.assign(this.options, changes);
        saveSettings(this.options);
        this.render();
    }

    changeVolume(source, value) {
        this.options[`${source}Volume`] = value;
        this.mixer?.setGain(source, value);
        saveSettings(this.options);
        this.page.showVolume(source, value);
    }

    async getAudio() {
        this.audio ??= await window.persephone.getCapability("audio", { version: 1 });
        if (!this.audio) throw new Error("audio-unavailable");
        return this.audio;
    }

    async refreshDevices() {
        try {
            const found = await (await this.getAudio()).devices();
            const devices = found.length ? found : [{ deviceId: "default", label: "", isDefault: true }];
            const remembered = devices.find((device) => device.deviceId === this.options.deviceId);
            // A microphone that isn't there now stays remembered.
            this.deviceId = (remembered || devices.find((device) => device.isDefault) || devices[0]).deviceId || "";
            this.page.showDevices(
                devices.map((device) => ({ value: device.deviceId || "", label: device.label || t(device.isDefault ? "device.default" : "device.unnamed") })),
                this.deviceId,
            );
        } catch (error) {
            this.showError(t("error.devices", { message: error.message }));
        }
    }

    // ---- recording ----

    toggleRecording() {
        return this.recording ? this.stopRecording() : this.startRecording();
    }

    async startRecording() {
        if (!this.ready || this.recording) return;
        this.hideError();
        if (this.duration && !this.saved) {
            const isSure = await ask({ title: t("confirm.overwriteTitle"), text: t("confirm.overwriteMessage"), action: t("confirm.overwriteAction"), danger: true });
            if (!isSure || this.recording) return;
        }
        let hasStarted = false;
        try {
            await this.player.close();
            // An open channel does not mean sound yet: a device can take a second to start, or fail. The previous recording is
            // replaced, and the page says "recording", only when sound arrives; until then mixed blocks wait here.
            const sound = new Promise((resolve) => (this.soundArrived = resolve));
            let waiting = [];
            const append = (samples) => this.engine.append(samples).catch((error) => this.storageFailed(error));
            const { duration, bytes, cropStart, cropEnd, peaks, peakLength, saved, startedAt } = this;
            this.restorePrevious = () => {
                Object.assign(this, { duration, bytes, cropStart, cropEnd, peaks, peakLength, saved, startedAt });
                this.player.setRange(cropStart, cropEnd);
            };
            Object.assign(this, { duration: 0, bytes: 0, cropStart: 0, cropEnd: 0, peaks: new Float32Array(0), peakLength: 0 });

            const audio = await this.getAudio();
            const sources = this.options.source === "both" ? ["microphone", "computer"] : [this.options.source];
            const token = ++this.captureToken;
            const isCurrent = () => this.recording && token === this.captureToken;
            this.mixer = new window.AudioMixer(
                sources,
                (samples) => {
                    if (!waiting) return append(samples);
                    waiting.push(samples);
                    this.soundArrived();
                },
                (source, level) => this.page.showLevel(source, level),
            );
            this.mixer.setGain("microphone", this.options.microphoneVolume);
            this.mixer.setGain("computer", this.options.computerVolume);
            Object.assign(this, { recording: true, capturing: false, startedAt: Date.now(), saved: false, playhead: 0 });
            hasStarted = true;
            this.render();
            this.elapsedTimer = setInterval(() => this.updateElapsed(), C.elapsedUpdateMs);

            const opened = await Promise.allSettled(
                sources.map(async (source) => {
                    // The system default is asked for by leaving the device out, so the recording follows a change of default.
                    const device = source === "microphone" && this.deviceId && this.deviceId !== "default" ? { deviceId: this.deviceId } : {};
                    const channel = await audio.capture({ source, quality: "full", ...device });
                    if (!isCurrent()) return channel.close();
                    this.channels.push(channel);
                    channel.onMessage((message) => this.captureMessage(source, message));
                    channel.onClose?.((reason) => this.channelClosed(source, reason));
                }),
            );
            const failed = opened.find((result) => result.status === "rejected");
            if (failed) throw failed.reason;
            await sound;
            if (!isCurrent()) return;
            await this.engine.begin(new Date(this.startedAt).toISOString(), this.options.source);
            this.restorePrevious = null;
            this.gainKey = "";
            for (const samples of waiting) append(samples);
            waiting = null;
            this.capturing = true;
            this.render();
            await this.refreshDevices();
        } catch (error) {
            const text = t("error.capture", { message: error.message });
            if (this.recording) return this.stopRecording(text);
            this.closeChannels();
            this.goBack();
            this.render();
            if (!hasStarted) this.showError(text);
        }
    }

    /** To the recording that was there before, when the new one has no sound. */
    goBack() {
        this.restorePrevious?.();
        this.restorePrevious = null;
    }

    captureMessage(source, message) {
        if (!this.recording || !message) return;
        if (message.type === "error") return void this.stopRecording(t("error.channel", { message: message.message || "" }));
        if (message.type !== "chunk") return;
        const outcome = this.mixer.push(source, message);
        if (outcome.epochChanged) this.stopRecording(t("error.epoch"));
        else if (outcome.invalidFormat) this.stopRecording(t("error.format"));
    }

    channelClosed(source, reason) {
        const message = typeof reason === "string" ? reason : reason?.message || reason?.code || "";
        if (this.recording) this.stopRecording(t("error.channelClosed", { source: t(`source.${source}`), message }));
    }

    closeChannels() {
        for (const channel of this.channels.splice(0)) {
            try {
                channel.close();
            } catch {
                // closed already
            }
        }
    }

    /** With an error it stops at once; otherwise what is still on its way is recorded too. */
    async stopRecording(error) {
        if (!this.recording || this.stopping) return;
        if (!error && !this.restorePrevious) {
            this.stopping = true;
            this.render();
            await wait(C.stopTailMs);
            this.stopping = false;
            if (!this.recording) return;
        }
        this.recording = false;
        this.capturing = false;
        this.soundArrived();
        clearInterval(this.elapsedTimer);
        this.closeChannels();
        if (this.restorePrevious) this.goBack();
        else {
            this.mixer.finish();
            try {
                await this.engine.finishRecording();
                this.duration = this.mixer.frameCount / C.sampleRate;
                this.cropEnd = this.duration;
                this.saved = false;
                this.player.positionFrame = 0; // it is still that of the recording before
                this.player.setRange(this.cropStart, this.cropEnd);
            } catch (failure) {
                error = t("error.storage", { message: failure.message });
            }
        }
        this.page.showLevel("microphone", 0);
        this.page.showLevel("computer", 0);
        this.render();
        if (error) this.showError(error);
    }

    storageFailed(error) {
        const text = t("error.storage", { message: error.message });
        if (this.recording) this.stopRecording(text);
        else this.showError(text);
    }

    async deleteRecording() {
        if (!this.duration || this.recording) return;
        if (!(await ask({ title: t("confirm.deleteTitle"), text: t("confirm.deleteMessage"), action: t("delete.action"), danger: true }))) return;
        this.player.pause();
        try {
            await this.engine.deleteRecording();
            Object.assign(this, { duration: 0, bytes: 0, cropStart: 0, cropEnd: 0, peakLength: 0, saved: true });
            this.player.setRange(0, 0);
            this.playhead = 0;
            this.render();
        } catch (error) {
            this.showError(t("error.storage", { message: error.message }));
        }
    }

    // ---- listening and cropping ----

    async togglePlayback() {
        if (!this.duration || this.recording) return;
        try {
            if (this.player.playing) this.player.pause();
            else await this.player.play(this.cropStart, this.cropEnd);
        } catch (error) {
            this.showError(t("error.playback", { message: error.message }));
        }
    }

    /** The edges of the kept part. What isn't a number changes nothing. */
    setCrop(start, end) {
        if (this.recording || !this.duration || !Number.isFinite(start) || !Number.isFinite(end)) return;
        start = Math.max(0, Math.min(this.duration - C.cropMinimumSeconds, start));
        this.cropChanged(start, Math.min(this.duration, Math.max(start + C.cropMinimumSeconds, end)));
    }

    cropChanged(start, end) {
        if (this.recording) return;
        this.cropStart = start;
        this.cropEnd = end;
        this.saved = false;
        this.engine.setCrop(start, end).catch((error) => this.storageFailed(error));
        this.player.setRange(start, end);
        this.render();
    }

    /** Full volume: playback, waveform and MP3 all use this factor. It is the same for every sample, so the sound's balance does not change. */
    gain() {
        if (this.recording || !this.duration) return 1;
        const key = `${this.cropStart}|${this.cropEnd}|${this.peakLength}`;
        if (this.gainKey !== key) {
            this.gainKey = key;
            const indexAt = (seconds, round) => round((seconds * C.sampleRate) / C.peakFrames) * 2;
            const last = Math.min(this.peakLength, indexAt(this.cropEnd, Math.ceil));
            let peak = 0;
            for (let i = indexAt(this.cropStart, Math.floor); i < last; i++) peak = Math.max(peak, Math.abs(this.peaks[i]));
            this.fullGain = peak ? Math.max(1, Math.min(C.maximizeGainLimit, C.maximizePeak / peak)) : 1;
        }
        return this.fullGain;
    }

    // ---- MP3 ----

    async saveAsMp3() {
        if (!this.duration || this.recording) return;
        const at = new Date(this.startedAt || Date.now());
        const two = (value) => String(value).padStart(2, "0");
        const stamp = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}-${two(at.getMinutes())}`;
        try {
            const path = await window.persephone.saveFileDialog({
                title: t("save.dialogTitle"),
                defaultPath: t("save.filename", { stamp }),
                filters: [{ name: t("save.mp3Filter"), extensions: ["mp3"] }],
            });
            if (!path) return;
            await showProgress((progress) => this.encode(path, progress), { text: t("save.encoding"), canCancel: true });
            this.saved = true;
            this.render();
            notify(t("status.saved"), { tone: "success" });
        } catch (error) {
            if (error.name !== "AbortError") this.showError(t("error.save", { message: error.message }));
        }
    }

    async encode(path, progress) {
        const frame = (seconds) => Math.round(seconds * C.sampleRate);
        const job = await this.engine.encode(frame(this.cropStart), frame(this.cropEnd), this.gain(), (value) => (progress.value = value));
        progress.signal.addEventListener("abort", () => job.cancel());
        const bytes = await job.promise; // null when it was cancelled
        progress.signal.throwIfAborted();
        await window.persephone.writeFile(path, bytes, { encoding: "binary" });
        await this.engine.markSaved();
    }

    // ---- keys ----

    onKey(event) {
        const { target } = event;
        // A radio button or a slider has the focus after a click, and needs none of these keys.
        const isTyping = target instanceof HTMLElement && (target.isContentEditable || target.matches("input:not([type='radio'], [type='range']), textarea"));
        if (isTyping || event.defaultPrevented || document.querySelector("dialog[open]")) return;
        if (isCtrlKey(event, "s")) {
            event.preventDefault();
            this.saveAsMp3();
            return;
        }
        if (event.ctrlKey || event.altKey || event.metaKey) return;
        // By the place on the keyboard too, because a Ukrainian or Greek one writes other letters there.
        const isR = /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() === "r" : event.code === "KeyR";
        let action;
        if (event.key === " ") action = () => this.togglePlayback();
        else if (isR) action = () => this.toggleRecording();
        else if (event.key === "[" || event.code === "BracketLeft") action = () => this.setCrop(this.playhead, this.cropEnd);
        else if (event.key === "]" || event.code === "BracketRight") action = () => this.setCrop(this.cropStart, this.playhead);
        else return;
        event.preventDefault();
        if (!event.repeat) action();
    }

    async dispose() {
        if (this.disposed) return;
        this.disposed = true;
        clearInterval(this.elapsedTimer);
        this.closeChannels();
        if (this.recording) {
            this.recording = false;
            this.mixer?.finish();
        }
        try {
            await this.engine.finishRecording();
        } catch {
            // the worker may be closing already
        }
        this.releaseLock?.();
        this.page.dispose();
        this.player.close();
        this.engine.close();
    }
}

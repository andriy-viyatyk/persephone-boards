// The microphone test without its page: takes the audio, sends it to the service, and collects the text that comes back.

import { t } from "./i18n.js";

const SAMPLE_RATE = 16000;
const MAX_SECONDS = 300; // of one recording: the service refuses more. Live typing has no limit.
const MAX_WAITING = 32; // chunks that wait for the service

export class Recorder {
    /** idle, preparing (until the service takes audio), recording, finishing (until the result is there). */
    phase = "idle";
    status = { text: "", isError: false };
    committed = [];
    drafts = new Map();
    result = null; // { language, audioMs, elapsedMs }

    // Who uses it sets these.
    onPhase = () => {}; // also for a new status or text
    onLevel = () => {};
    onStart = () => {};
    onAudio = () => {};
    onEnd = () => {};

    capture = null;
    audio = null;
    prompt = "";

    get isActive() {
        return this.phase !== "idle";
    }

    async microphones() {
        this.audio ??= await window.persephone.getCapability("audio", { version: 1 });
        if (!this.audio) throw new Error(t("error.generic"));
        return (await this.audio.devices()).filter((device) => device.deviceId);
    }

    async readSettings() {
        const { settings } = window.persephone;
        this.prompt = (await settings.get("vocabulary-prompt")) || "";
        settings.onChange(({ id, value }) => {
            if (id === "vocabulary-prompt") this.prompt = value || "";
        });
    }

    set(phase, text = this.status.text, isError = false) {
        this.phase = phase;
        this.status = { text, isError };
        this.onPhase();
    }

    /** `deviceId`: undefined for the default of the system. */
    async start({ deviceId, isLive }) {
        if (this.isActive) return;
        this.committed = [];
        this.drafts.clear();
        this.result = null;
        this.set("preparing", t("recorder.preparing"));

        let input;
        let isFallback = false;
        try {
            const wanted = deviceId && (await this.microphones()).some((device) => device.deviceId === deviceId) ? deviceId : undefined;
            isFallback = Boolean(deviceId) && !wanted;
            try {
                input = await this.openMicrophone(wanted);
            } catch (error) {
                if (!wanted) throw error;
                isFallback = true;
                input = await this.openMicrophone();
            }
        } catch (error) {
            return this.set("idle", `${t("recorder.permission")} ${error.message || ""}`, true);
        }

        const capture = {
            input,
            isLive,
            listening: t(isFallback ? "recorder.defaultFallback" : "recorder.listening"),
            channel: null, // the service
            samples: 0,
            early: [], // audio from before the service was ready
            queue: Promise.resolve(),
            waiting: 0,
            isEnded: false, // no more audio is taken
            isStopping: false, // but what is there is still sent
        };
        this.capture = capture;
        this.onStart();
        input.onMessage((message) => this.take(capture, message));
        input.onClose((reason) => {
            if (this.capture === capture && !capture.isEnded) this.fail(capture, reason?.message);
        });

        let channel;
        try {
            channel = await window.persephone.service.openChannel({
                type: "transcribe",
                format: { encoding: "pcm-s16le", sampleRate: SAMPLE_RATE, channels: 1 },
                prompt: this.prompt,
                ...(isLive ? { live: true } : {}),
            });
        } catch (error) {
            return this.fail(capture, error.message);
        }
        capture.channel = channel;
        if (this.capture !== capture) return sendCancel(capture); // it has failed meanwhile
        channel.onMessage((message) => this.hear(capture, message));
        channel.onClose((reason) => this.capture === capture && this.fail(capture, reason?.message)); // without a result
        for (const data of capture.early.splice(0)) this.send(capture, data);
        this.set("recording", capture.listening);
    }

    openMicrophone(deviceId) {
        return this.audio.capture({ source: "microphone", echoCancel: true, ...(deviceId ? { deviceId } : {}) });
    }

    /** One chunk of the microphone. */
    take(capture, { type, sampleRate, data }) {
        if (this.capture !== capture || capture.isEnded) return;
        if (type !== "chunk" || sampleRate !== SAMPLE_RATE || !(data instanceof ArrayBuffer) || !data.byteLength || data.byteLength % 2) return this.fail(capture);
        const samples = data.byteLength / 2;
        if (!capture.isLive && capture.samples + samples > SAMPLE_RATE * MAX_SECONDS) {
            capture.note = t("recorder.tooLong");
            return void this.stop();
        }
        capture.samples += samples;
        this.onLevel(loudness(data));
        this.onAudio(data);
        if (capture.channel) this.send(capture, data);
        else if (capture.early.length < MAX_WAITING) capture.early.push(data.slice(0));
        else this.fail(capture);
    }

    /** In order, and not faster than the service takes it. */
    send(capture, data) {
        if (capture.waiting >= MAX_WAITING) return this.fail(capture);
        capture.waiting++;
        const isWanted = () => !capture.isEnded || capture.isStopping;
        capture.queue = capture.queue.then(async () => {
            try {
                if (!isWanted()) return;
                if (!capture.channel.writable) await capture.channel.whenWritable();
                if (isWanted()) capture.channel.send({ type: "audio", data });
            } finally {
                capture.waiting--;
            }
        });
        capture.queue.catch((error) => this.fail(capture, error.message));
    }

    /** What the service says. */
    hear(capture, message) {
        if (this.capture !== capture) return;
        if (message.type === "status") {
            const texts = { listening: capture.listening, preparing: t("recorder.preparing") };
            const isFinishing = message.state === "transcribing" && this.phase === "recording";
            this.set(isFinishing ? "finishing" : this.phase, capture.note ?? texts[message.state] ?? t("recorder.transcribing"));
        } else if (message.type === "draft") {
            this.drafts.set(message.utterance, message.text || "");
            this.onPhase();
        } else if (message.type === "segment") {
            if (message.text?.trim()) this.committed.push(message.text.trim());
            this.drafts.delete(message.utterance);
            this.onPhase();
        } else if (message.type === "result") {
            if (!capture.isLive) this.committed = message.text ? [message.text.trim()] : [];
            this.drafts.clear();
            this.result = message;
            this.end(capture, capture.note ?? t("recorder.done"));
        } else if (message.type === "error") {
            if (message.code === "cancelled") this.end(capture, t("recorder.cancelled"));
            else this.fail(capture, message.message);
        }
    }

    /** No more audio; the text comes later. */
    async stop() {
        const { capture } = this;
        if (!capture || this.phase !== "recording") return;
        capture.isEnded = capture.isStopping = true;
        capture.input.close();
        this.onLevel(0);
        this.onEnd();
        this.set("finishing", capture.note ?? t("recorder.transcribing"));
        try {
            await capture.queue;
            capture.channel.send({ type: "end" });
        } catch (error) {
            this.fail(capture, error.message);
        }
    }

    fail(capture, message) {
        if (this.capture !== capture) return;
        sendCancel(capture);
        this.end(capture, message || t("error.generic"), true);
    }

    end(capture, text, isError) {
        if (this.capture !== capture) return;
        const wasStopped = capture.isStopping;
        capture.isEnded = true;
        capture.isStopping = false;
        this.capture = null;
        if (!wasStopped) capture.input.close();
        this.onLevel(0);
        this.onEnd();
        this.set("idle", text, isError);
    }
}

function sendCancel(capture) {
    try {
        capture.channel?.send({ type: "cancel" });
    } catch {
        // The service has closed it already.
    }
}

/** 0 to 1, of 16-bit samples. */
export function loudness(data) {
    const samples = new Int16Array(data);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    return Math.sqrt(sum / Math.max(1, samples.length)) / 32768;
}

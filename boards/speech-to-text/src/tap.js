// The audio of one request exactly as the service has taken it, for at most a minute, in memory only.
// It comes from the service, for a request of any client, or from the microphone test of this page.

import { t } from "./i18n.js";
import { ServiceChannel } from "./service.js";

export const SAMPLE_RATE = 16000;
const MAX_SAMPLES = SAMPLE_RATE * 60;

export class Tap {
    onChange = () => {};

    samples = new Int16Array(0); // grows to MAX_SAMPLES when something is recorded
    length = 0;
    state = "idle"; // idle, waiting, recording, done
    status = t("debug.idle");
    requests = []; // those that are running: { id, startedAt }
    isLocal = false;
    id = null;
    offset = 0; // seconds, where playing begins
    playing = null; // { source, startedAt }

    channel = new ServiceChannel(
        { type: "audio-debug" },
        {
            onMessage: (message) => this.hear(message),
            onOpen: () => this.isVisible && this.channel.send({ type: "visibility", visible: true }),
            onLost: (reason) => {
                this.requests = [];
                if (!this.isLocal && this.state !== "idle") this.finish(t("debug.disconnected"));
                else if (reason) this.set(this.state, t("debug.disconnected"));
            },
        },
    );

    connect() {
        return this.channel.connect();
    }

    get duration() {
        return this.length / SAMPLE_RATE;
    }

    /** Where playing is, or where it would begin. */
    get position() {
        return Math.min(this.duration, this.offset + (this.playing ? this.context.currentTime - this.playing.startedAt : 0));
    }

    set(state, status = this.status) {
        this.state = state;
        this.status = status;
        this.onChange();
    }

    /** The service tells which requests are running only while somebody looks. */
    setVisible(isVisible) {
        this.isVisible = isVisible;
        this.channel.send({ type: "visibility", visible: isVisible });
        if (!isVisible && !this.isLocal) this.stop();
    }

    /** Takes the next request. */
    arm() {
        this.empty();
        this.channel.send({ type: "arm" });
        this.set("waiting", t("debug.waiting"));
    }

    /** Takes what is left of a request that is running. */
    attach(id) {
        this.empty();
        this.channel.send({ type: "select", id });
    }

    stop() {
        if (this.state !== "waiting" && this.state !== "recording") return;
        this.channel.send({ type: "stop" });
        this.finish(t(this.length ? "debug.incomplete" : "debug.stopped"));
    }

    clear() {
        this.empty();
        if (!this.isLocal) this.channel.send({ type: "clear" });
        this.set(this.isLocal ? "recording" : "idle", t(this.isLocal ? "debug.recording" : "debug.idle"));
    }

    empty() {
        this.pause();
        this.length = 0;
        this.offset = 0;
        this.id = null;
    }

    finish(status) {
        this.id = null;
        this.set(this.length ? "done" : "idle", status);
    }

    // ---- The test of this page

    beginLocal() {
        this.stop();
        this.empty();
        this.isLocal = true;
        this.set("recording", t("debug.recording"));
    }

    endLocal() {
        if (!this.isLocal) return;
        this.isLocal = false;
        if (this.state === "recording") this.finish(t("debug.stopped"));
    }

    /** Takes a chunk of 16-bit samples. */
    push(data) {
        if (this.state !== "recording") return;
        if (!this.samples.length) this.samples = new Int16Array(MAX_SAMPLES);
        const added = new Int16Array(data).subarray(0, MAX_SAMPLES - this.length);
        this.samples.set(added, this.length);
        this.length += added.length;
        if (this.length < MAX_SAMPLES) return this.onChange();
        if (!this.isLocal) this.channel.send({ type: "limit" });
        this.finish(t("debug.limit"));
    }

    hear(message) {
        switch (message.type) {
            case "state": {
                // The time in it runs; when it began stays the same.
                const known = new Map(this.requests.map((request) => [request.id, request]));
                this.requests = (message.requests ?? []).map(({ id, elapsedMs }) => known.get(id) ?? { id, startedAt: Date.now() - elapsedMs });
                return this.onChange();
            }
            case "tap-started":
                if (this.isLocal) return;
                this.empty();
                this.id = message.id;
                return this.set("recording", t(message.partial ? "debug.partial" : "debug.recording"));
            case "pcm":
                if (message.id === this.id && !this.isLocal) this.push(message.data);
                return;
            case "tap-ended":
                if (message.id !== this.id) return;
                return this.finish(t(message.reason === "limit" ? "debug.limit" : message.incomplete ? "debug.incomplete" : "debug.stopped"));
            case "debug-error":
                return this.finish(`${t("debug.failed")} ${message.message}`);
        }
    }

    // ---- Playing it

    play(seconds = this.offset) {
        if (!this.length || this.state === "recording" || this.state === "waiting") return;
        this.pause();
        this.context ??= new AudioContext();
        const buffer = this.context.createBuffer(1, this.length, SAMPLE_RATE);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < this.length; i++) data[i] = this.samples[i] / 32768;
        const source = this.context.createBufferSource();
        source.buffer = buffer;
        source.connect(this.context.destination);
        source.onended = () => {
            if (this.playing?.source !== source) return;
            this.playing = null;
            this.offset = 0;
            this.onChange();
        };
        this.offset = seconds >= this.duration ? 0 : Math.max(0, seconds);
        this.playing = { source, startedAt: this.context.currentTime };
        source.start(0, this.offset);
        this.onChange();
    }

    pause() {
        if (!this.playing) return;
        const { source } = this.playing;
        this.offset = this.position;
        this.playing = null;
        source.stop();
        source.disconnect();
        this.onChange();
    }

    seek(seconds) {
        if (this.playing) return this.play(seconds);
        this.offset = Math.max(0, Math.min(this.duration, seconds));
        this.onChange();
    }
}

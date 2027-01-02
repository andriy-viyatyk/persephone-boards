// The panel with the audio that the service has taken: what Persephone's cleaning has left, and what whisper.cpp hears.

import { Select } from "../lib/ui-kit/core.js";
import { formatClock } from "./format.js";
import { locale, t } from "./i18n.js";
import { Spectrum } from "./spectrum.js";
import { SAMPLE_RATE } from "./tap.js";

const SECONDS_WHILE_RECORDING = 5; // at least so much is seen, so that the first second isn't stretched over the whole width

const byId = (id) => document.getElementById(id);
const clock = new Intl.DateTimeFormat(locale, { timeStyle: "medium" });

/** `canPlay`: not while the microphone listens. */
export function showDebug(tap, { canPlay }) {
    const panel = byId("audio-debug");
    const seek = byId("debug-seek");
    const spectrum = new Spectrum(byId("debug-waveform"), byId("debug-spectrogram"), SAMPLE_RATE);
    let requests = [];
    let frame = 0;

    // A request that runs: choosing it takes its audio from now on.
    const request = new Select({ label: t("debug.select"), placeholder: t("debug.noRequests"), items: [], onChange: (id) => id && tap.attach(id) });
    request.root.dataset.name = "debug-request";
    byId("debug-stop").after(request.mount());

    for (const [id, action] of Object.entries({
        "debug-record": () => tap.arm(),
        "debug-stop": () => tap.stop(),
        "debug-play": () => tap.play(),
        "debug-play-stop": () => tap.pause(),
        "debug-clear": () => tap.clear(),
    })) byId(id).addEventListener("click", action);

    seek.addEventListener("input", () => tap.seek((Number(seek.value) / 1000) * tap.duration));
    for (const canvas of [byId("debug-waveform"), byId("debug-spectrogram")]) {
        canvas.addEventListener("click", (event) => {
            if (tap.length && tap.state !== "recording") tap.seek((event.offsetX / canvas.clientWidth) * tap.duration);
        });
    }
    panel.addEventListener("toggle", () => {
        tap.setVisible(panel.open);
        show();
    });
    new ResizeObserver(show).observe(byId("debug-spectrogram"));
    window.persephone.onThemeChange(() => requestAnimationFrame(show)); // after the new colours are there
    tap.onChange = show;

    /** At most once in a frame, and again and again while it plays. */
    function show() {
        frame ||= requestAnimationFrame(() => {
            frame = 0;
            render();
            if (tap.playing) show();
        });
    }

    function render() {
        const { state, duration, position } = tap;
        const isRecording = state === "recording";
        const isTaking = isRecording || state === "waiting";
        byId("debug-status").textContent = tap.status;
        byId("debug-dot").hidden = !isTaking;
        byId("debug-dot").dataset.tone = isRecording ? "danger" : "warning";
        byId("debug-time").textContent = duration ? (isRecording ? formatClock(duration) : `${formatClock(position)} / ${formatClock(duration)}`) : "";
        if (!panel.open) return;

        byId("debug-record").disabled = isTaking || tap.isLocal;
        byId("debug-stop").disabled = !isTaking || tap.isLocal;
        byId("debug-play").disabled = !duration || isTaking || Boolean(tap.playing) || !canPlay();
        byId("debug-play-stop").disabled = !tap.playing;
        byId("debug-clear").disabled = !duration || tap.isLocal;
        showRequests();
        seek.disabled = !duration || isTaking;
        seek.value = duration ? (position / duration) * 1000 : 0;
        seek.setAttribute("aria-valuetext", formatClock(position));
        spectrum.draw({
            samples: tap.samples,
            length: tap.length,
            seconds: isRecording ? Math.max(SECONDS_WHILE_RECORDING, duration) : duration || SECONDS_WHILE_RECORDING,
            position: duration && !isRecording ? position : undefined,
        });
    }

    function showRequests() {
        const items = tap.requests.map(({ id, startedAt }) => ({ value: id, label: clock.format(startedAt), tooltip: id }));
        // An open list would jump when it is filled again with the same.
        if (JSON.stringify(items) !== JSON.stringify(requests)) {
            requests = items;
            request.update({ items, placeholder: t(items.length ? "debug.select" : "debug.noRequests") });
        }
        const value = requests.some((item) => item.value === tap.id) ? tap.id : null;
        if (request.value !== value) request.update({ value });
        request.update({ disabled: !requests.length || tap.isLocal });
    }

    show();
    return { show };
}

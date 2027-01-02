// What is seen: it shows the state that the recorder gives it, and says what the user does.

import { fillIcons, SegmentedControl, Select, startTooltips } from "../lib/ui-kit/core.js";
import { t } from "./i18n.js";
import { formatTime } from "./time.js";
import { Waveform } from "./waveform.js";

const C = window.AudioRecorderConstants;
const SOURCES = ["microphone", "computer"];

const byId = (id) => document.getElementById(id);

/**
 * `actions`: what each control does: source, device, devicesNeeded, volume, record, play, remove, seek, crop, cropStart,
 * cropEnd, cropReset, startHere, endHere, save, retry.
 */
export function createPage(actions) {
    fillIcons();
    startTooltips();

    let shown = {};
    let devices = [];

    const source = new SegmentedControl({
        label: t("source.label"),
        items: [
            { value: "microphone", label: t("source.microphone"), name: "source-microphone", icon: "transcript" },
            { value: "computer", label: t("source.computer"), name: "source-computer", icon: "volume" },
            { value: "both", label: t("source.both"), name: "source-both", tooltip: t("record.headphones") },
        ],
        onChange: (value) => actions.source(value),
    });
    const device = new Select({ label: t("device.label"), items: devices, onChange: (value) => actions.device(value) });
    device.root.dataset.name = "microphone-device";
    byId("source-bar").prepend(source.mount(), device.mount());
    // The list may have changed since: a headset was plugged in.
    for (const type of ["focusin", "pointerdown"]) device.root.addEventListener(type, () => actions.devicesNeeded());

    const waveform = new Waveform(byId("waveform"), {
        startHandle: byId("crop-start-handle"),
        endHandle: byId("crop-end-handle"),
        onCrop: (start, end) => actions.crop(start, end),
        onSeek: (seconds) => actions.seek(seconds),
    });

    for (const [id, action] of Object.entries({
        record: actions.record,
        play: actions.play,
        delete: actions.remove,
        save: actions.save,
        "start-here": actions.startHere,
        "end-here": actions.endHere,
        "crop-reset": actions.cropReset,
        "retry-lock": actions.retry,
    })) byId(id).addEventListener("click", () => action());

    for (const name of SOURCES) byId(`${name}-volume`).addEventListener("input", (event) => actions.volume(name, Number(event.target.value)));

    const fields = [
        { input: byId("crop-start"), value: () => shown.cropStart, set: actions.cropStart },
        { input: byId("crop-end"), value: () => shown.cropEnd, set: actions.cropEnd },
    ];
    for (const { input, value, set } of fields) {
        input.addEventListener("change", () => {
            // The field shows tenths; leaving it unchanged must not round the exact position.
            if (input.value !== formatTime(value())) set(input.value);
            input.value = formatTime(value());
        });
    }

    /** The round buttons have two pictures. A title that is set again and again would disturb its tooltip. */
    function showToggle(id, isOn, startText, stopText) {
        const button = byId(id);
        const name = t(isOn ? stopText : startText);
        if (button.getAttribute("aria-label") === name) return;
        button.toggleAttribute("data-on", isOn);
        button.title = name;
        button.setAttribute("aria-label", name);
    }

    /** What moves while it records or plays. */
    function showTime(state) {
        shown = state;
        const { isRecording, isCapturing, duration, playhead } = state;
        byId("clock").textContent = isRecording && !isCapturing ? t("status.starting") : formatTime(isRecording ? duration : playhead);
        byId("clock-total").textContent = isRecording || !duration ? "" : `/ ${formatTime(duration)}`;
        showToggle("play", state.isPlaying, "play.startTip", "play.pauseTip");
        waveform.show({ peaks: state.peaks, duration, start: state.cropStart, end: state.cropEnd, playhead, isRecording, gain: state.gain });
    }

    /** Everything. */
    function show(state) {
        showTime(state);
        const { isReady, isRecording, duration, cropStart, cropEnd } = state;
        const isBusy = isRecording || !isReady;
        const isEmpty = !duration || isRecording;
        const isMixed = state.source === "both";

        source.update({ value: state.source, disabled: isBusy });
        device.root.hidden = state.source === "computer";
        device.update({ disabled: isBusy });
        byId("headphone-hint").hidden = !isMixed;
        for (const name of SOURCES) {
            const row = byId(`${name}-row`);
            row.hidden = !isMixed && state.source !== name;
            row.toggleAttribute("data-mixed", isMixed); // a volume exists only for mixing
            row.querySelector("input").hidden = row.querySelector("output").hidden = !isMixed;
        }

        byId("record").disabled = !isReady || state.isStopping;
        for (const id of ["delete", "play", "crop-start", "crop-end", "start-here", "end-here", "save"]) byId(id).disabled = isEmpty;
        const isWhole = cropStart === 0 && cropEnd === duration;
        byId("crop-reset").disabled = isEmpty || isWhole;
        byId("kept").textContent = isEmpty || isWhole ? "" : t("crop.kept", { duration: formatTime(cropEnd - cropStart) });
        byId("wave-empty").hidden = duration > 0 || isRecording;
        showToggle("record", isRecording, "record.startTip", "record.stopTip");
        for (const { input, value } of fields) if (document.activeElement !== input) input.value = formatTime(value());
    }

    /** In place of the waveform, while there is none. */
    function showMessage(text, { canRetry = false } = {}) {
        byId("wave-message").textContent = text;
        byId("retry-lock").hidden = !canRetry;
    }

    function showDevices(items, value) {
        // An open list would jump when it is filled again with the same.
        if (JSON.stringify(items) !== JSON.stringify(devices)) device.update({ items: (devices = items) });
        if (device.value !== value) device.update({ value });
    }

    function showVolume(name, value) {
        const text = `${Math.round(value * 100)}%`;
        const input = byId(`${name}-volume`);
        input.value = value;
        input.setAttribute("aria-valuetext", text);
        input.nextElementSibling.textContent = text;
    }

    function showLevel(name, peak) {
        const meter = byId(`${name}-level`);
        // Decibel scale: quiet speech is visible, and full scale is the right edge.
        const level = peak > 0 ? Math.max(0, Math.min(1, 1 + (20 * Math.log10(peak)) / C.meterRangeDb)) : 0;
        const isClipping = peak >= 0.999;
        const percent = Math.round(level * 100);
        meter.firstElementChild.style.transform = `scaleX(${level})`;
        meter.dataset.state = isClipping ? "clipping" : level > C.meterLoudAt ? "loud" : "";
        meter.setAttribute("aria-valuenow", percent);
        meter.setAttribute("aria-valuetext", isClipping ? t("level.clipping") : t("level.percent", { percent }));
    }

    return { show, showTime, showMessage, showDevices, showVolume, showLevel, dispose: () => waveform.dispose() };
}

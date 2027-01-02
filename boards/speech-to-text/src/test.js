// The panel of the microphone test: speak, and see the text.

import { SegmentedControl, Select } from "../lib/ui-kit/core.js";
import { formatBytes, formatSeconds } from "./format.js";
import { t } from "./i18n.js";

const METER_RANGE = 54; // decibels from the left edge of the level to the right one
const DEFAULT = ""; // the microphone that the system uses

const byId = (id) => document.getElementById(id);

export function showTest(recorder, { onInstall }) {
    let setup = { isReady: false, isKnown: false };
    let microphones = [];

    const device = new Select({ label: t("recorder.microphone"), items: [], value: null });
    device.root.dataset.name = "microphone";
    const mode = new SegmentedControl({
        label: t("test.modeLabel"),
        value: "record",
        items: [
            { value: "record", label: t("test.recordThenType"), name: "mode-record" },
            { value: "live", label: t("test.liveTyping"), name: "mode-live" },
        ],
    });
    byId("test-bar").append(device.mount(), mode.mount());

    byId("install").addEventListener("click", onInstall);
    byId("test-button").addEventListener("click", () => {
        if (recorder.phase === "recording") recorder.stop();
        else recorder.start({ deviceId: device.value || undefined, isLive: mode.value === "live" });
    });
    recorder.onLevel = showLevel;

    // The list may have changed since: a headset was plugged in.
    for (const type of ["focusin", "pointerdown"]) device.root.addEventListener(type, refreshMicrophones);
    window.addEventListener("focus", refreshMicrophones);

    async function refreshMicrophones() {
        try {
            showMicrophones(await recorder.microphones());
        } catch (error) {
            console.warn("The microphones can't be listed:", error.message);
            showMicrophones([]);
        }
    }

    function showMicrophones(list) {
        const items = [
            { value: DEFAULT, label: t(list.length ? "recorder.defaultDevice" : "recorder.noDevices") },
            ...list.map(({ deviceId, label }, index) => ({ value: deviceId, label: label || t("recorder.microphoneNumber", { number: index + 1 }) })),
        ];
        // An open list would jump when it is filled again with the same.
        if (JSON.stringify(items) !== JSON.stringify(microphones)) device.update({ items: (microphones = items) });
        if (!items.some((item) => item.value === device.value)) device.update({ value: DEFAULT });
    }

    /** In decibels, so that quiet speech is seen too. */
    function showLevel(loudness) {
        const level = loudness > 0 ? Math.max(0, Math.min(1, 1 + (20 * Math.log10(loudness)) / METER_RANGE)) : 0;
        byId("level").firstElementChild.style.transform = `scaleX(${level})`;
        byId("level").setAttribute("aria-valuenow", Math.round(level * 100));
    }

    function show() {
        const { phase, status, result, isActive } = recorder;
        const isRecording = phase === "recording";
        const isBusy = isActive && !isRecording;
        device.update({ disabled: isActive });
        mode.update({ disabled: isActive });

        const button = byId("test-button");
        button.disabled = isBusy || (!isRecording && !setup.isReady);
        button.toggleAttribute("data-on", isRecording);
        const name = t(isRecording ? "test.stop" : "test.start");
        // A title that is set again and again would disturb its tooltip.
        if (button.getAttribute("aria-label") !== name) {
            button.title = name;
            button.setAttribute("aria-label", name);
        }

        const committed = recorder.committed.join(" ");
        const draft = [...recorder.drafts.values()].filter(Boolean).join(" ");
        const hasText = Boolean(committed || draft);
        const transcript = byId("transcript");
        const isAtEnd = transcript.scrollTop + transcript.clientHeight >= transcript.scrollHeight - 8;
        byId("committed-text").textContent = committed;
        byId("draft-text").textContent = draft;
        transcript.hidden = !hasText && !isActive;
        if (isAtEnd) transcript.scrollTop = transcript.scrollHeight;

        byId("setup").hidden = hasText || isActive || setup.isReady || !setup.isKnown;
        byId("empty").hidden = hasText || isActive || !setup.isReady;
        byId("recording-status").textContent = status.text;
        byId("recording-status").toggleAttribute("data-error", status.isError);
        byId("result-meta").textContent = result
            ? t("recorder.result", { language: result.language || t("common.unknown"), audio: formatSeconds(result.audioMs), elapsed: formatSeconds(result.elapsedMs) })
            : "";
    }

    return {
        show,
        showSetup({ isReady, size, isLoading }) {
            setup = { isReady, isKnown: true };
            byId("install").disabled = isLoading;
            byId("install-text").textContent = [t("models.download"), size ? formatBytes(size) : ""].filter(Boolean).join(" · ");
            show();
        },
        async start() {
            await recorder.readSettings();
            await refreshMicrophones();
        },
    };
}

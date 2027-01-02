// The controls at the bottom of the visualizer. Their look is the board's own.

import { byId, titleOf } from "./elements.js";
import { t } from "./i18n.js";

const ranges = [byId("seek"), byId("volume")];

export function timeText(value) {
    if (!Number.isFinite(value)) return "0:00";
    const seconds = Math.floor(value);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function name(button, text) {
    button.title = text;
    button.setAttribute("aria-label", text);
}

/** Where Previous and Next lead. */
export function showNeighbours(previous, next) {
    byId("previous").disabled = !previous;
    byId("next").disabled = !next;
    name(byId("previous"), previous ? t("control.previousTitle", { title: titleOf(previous) }) : t("control.previous"));
    name(byId("next"), next ? t("control.nextTitle", { title: titleOf(next) }) : t("control.next"));
}

/** Shuffle and repeat are icon toggles; the tooltip names the current state. */
export function showPlayModes({ shuffle, repeat }) {
    byId("shuffle").classList.toggle("active", Boolean(shuffle));
    byId("shuffle").setAttribute("aria-pressed", String(Boolean(shuffle)));
    name(byId("shuffle"), t(shuffle ? "control.shuffleOn" : "control.shuffle"));
    byId("repeat").classList.toggle("active", repeat !== "off");
    byId("repeat").dataset.repeat = repeat;
    name(byId("repeat"), t(`repeat.${repeat}`));
}

export function showPlaying(isPlaying) {
    byId("play").dataset.state = isPlaying ? "playing" : "paused";
    name(byId("play"), t(isPlaying ? "control.pause" : "control.play"));
}

export function showMuted(isMuted) {
    byId("mute").dataset.muted = String(Boolean(isMuted));
    name(byId("mute"), t(isMuted ? "control.unmute" : "control.mute"));
}

export function showVolume(volume) {
    byId("volume").value = volume;
    paintRanges();
}

export function showPosition(seconds) {
    byId("elapsed").textContent = timeText(seconds);
    if (!byId("seek").matches(":active")) byId("seek").value = seconds || 0;
    paintRanges();
}

export function showDuration(seconds) {
    byId("duration").textContent = timeText(seconds);
    byId("seek").max = Number.isFinite(seconds) ? seconds : 0;
    paintRanges();
}

/** The played part of a slider is filled up to the thumb. */
export function paintRanges() {
    for (const input of ranges) {
        const [min, max, value] = [input.min, input.max, input.value].map(Number);
        input.style.setProperty("--fill", `${max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0}%`);
    }
}
for (const input of ranges) input.addEventListener("input", paintRanges);

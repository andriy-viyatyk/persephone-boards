// Equalizer, crossfade and gapless playback, behind the last button of the transport.

import { Popover, SegmentedControl } from "../lib/ui-kit/core.js";
import { element } from "./elements.js";
import { t } from "./i18n.js";

const BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const PRESETS = ["flat", "bass", "treble", "vocal"];

const halfSeconds = (value) => Math.max(0, Math.min(12, Math.round(Number(value || 0) * 2) / 2));

function switchField(text, onChange) {
    const input = element("input", "pk-switch");
    input.type = "checkbox";
    input.addEventListener("change", () => onChange(input.checked));
    const root = element("label", "pk-choice");
    root.append(input, text);
    return { root, input };
}

function slider({ min, max, step, label, isVertical = false, onInput }) {
    const input = element("input", "pk-slider");
    input.type = "range";
    Object.assign(input, { min, max, step });
    input.dataset.size = "small";
    if (isVertical) input.dataset.orientation = "vertical";
    input.setAttribute("aria-label", label);
    input.addEventListener("input", () => onInput(Number(input.value)));
    return input;
}

/** `transitionsEnabled`: a light page has one track, so nothing follows that could fade in. */
export function createEffects({ button, initial, onChange, transitionsEnabled = true }) {
    const state = { equalizer: window.AudioEqualizer.normalize(initial.equalizer), crossfadeSeconds: halfSeconds(initial.crossfadeSeconds), gapless: initial.gapless !== false };
    const change = () => {
        show();
        onChange(structuredClone(state));
    };

    const enabled = switchField(t("effects.equalizer"), (isOn) => {
        state.equalizer.enabled = isOn;
        change();
    });
    enabled.input.dataset.name = "equalizer";
    // None is chosen once a band is moved by hand. Flat is also the way back.
    const presets = new SegmentedControl({
        label: t("effects.preset"),
        size: "small",
        items: PRESETS.map((value) => ({ value, label: t(`effects.preset.${value}`), name: `preset-${value}` })),
        onChange: (preset) => {
            Object.assign(state.equalizer, { preset, bandsDb: [...window.AudioEqualizer.PRESETS[preset]] });
            change();
        },
    });
    const head = element("div", "ap-effects-row");
    head.append(enabled.root, presets.mount());

    const bands = element("div", "ap-bands");
    const inputs = BANDS.map((frequency, index) => {
        const name = frequency >= 1000 ? `${frequency / 1000}k` : String(frequency);
        const input = slider({
            min: -12, max: 12, step: 1, isVertical: true, label: t("effects.band", { frequency: name }),
            onInput: (value) => {
                state.equalizer.bandsDb[index] = window.AudioEqualizer.clamp(value);
                state.equalizer.preset = "custom";
                change();
            },
        });
        const value = element("output");
        const band = element("div", "ap-band");
        band.append(value, input, element("span", "", name));
        bands.append(band);
        return { input, value };
    });

    const crossfade = slider({
        min: 0, max: 12, step: 0.5, label: t("effects.crossfade"),
        onInput: (value) => {
            state.crossfadeSeconds = value;
            change();
        },
    });
    const crossfadeValue = element("output");
    const crossfadeRow = element("div", "ap-effects-row");
    crossfadeRow.append(element("span", "", t("effects.crossfade")), crossfade, crossfadeValue);
    const gapless = switchField(t("effects.gapless"), (isOn) => {
        state.gapless = isOn;
        change();
    });
    crossfade.disabled = gapless.input.disabled = !transitionsEnabled;

    const content = element("div", "pk-panel-body ap-effects");
    content.append(head, bands, crossfadeRow, gapless.root);
    const popover = new Popover({ button, content, placement: "top-end", label: t("effects.title") });

    function show() {
        const { equalizer, crossfadeSeconds } = state;
        enabled.input.checked = equalizer.enabled;
        bands.classList.toggle("ap-off", !equalizer.enabled);
        presets.update({ value: PRESETS.includes(equalizer.preset) ? equalizer.preset : null });
        inputs.forEach(({ input, value }, index) => {
            const gain = equalizer.bandsDb[index];
            const text = `${gain > 0 ? "+" : ""}${gain}`;
            input.value = gain;
            input.setAttribute("aria-valuetext", `${text} dB`);
            value.textContent = text;
        });
        crossfade.value = crossfadeSeconds;
        crossfadeValue.textContent = crossfadeSeconds ? t("effects.seconds", { seconds: crossfadeSeconds }) : t("effects.off");
        crossfade.setAttribute("aria-valuetext", crossfadeValue.textContent);
        gapless.input.checked = state.gapless;
    }
    show();
    return {
        get value() {
            return structuredClone(state);
        },
        close: () => popover.close(),
    };
}

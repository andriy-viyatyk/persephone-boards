// The picture of the recording, with the two handles of the kept part. The board's own: the kit has nothing like it.

import { formatMark, formatTime } from "./time.js";

const C = window.AudioRecorderConstants;
const MARK_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const COLORS = { wave: "--pk-accent", line: "--pk-border", text: "--pk-text-muted", playhead: "--pk-warning" };
/** So near to an edge of the kept part a press on the picture takes the edge, and doesn't go there. */
const GRAB_PIXELS = 6;

export class Waveform {
    constructor(canvas, { startHandle, endHandle, onCrop, onSeek }) {
        this.canvas = canvas;
        this.context = canvas.getContext("2d");
        this.handles = { start: startHandle, end: endHandle };
        this.onCrop = onCrop;
        this.onSeek = onSeek;
        this.state = { peaks: new Float32Array(0), duration: 0, start: 0, end: 0, playhead: 0, isRecording: false, gain: 1 };
        this.drag = null; // the edge that the mouse holds
        this.frame = 0;

        this.resizeObserver = new ResizeObserver(() => this.schedule());
        this.resizeObserver.observe(canvas);
        canvas.addEventListener("pointerdown", (event) => this.onPress(event));
        for (const name of ["start", "end"]) {
            const handle = this.handles[name];
            handle.addEventListener("pointerdown", (event) => event.button === 0 && this.startDrag(name, handle, event));
            handle.addEventListener("keydown", (event) => this.onKey(name, event));
        }
        // On the window: the mouse leaves a handle at once, and the capture alone isn't always there.
        window.addEventListener("pointermove", (event) => this.drag && this.move(this.drag, this.secondsAt(event.clientX)));
        for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, () => (this.drag = null));

        // Many colours of the kit are calculated, and a canvas takes only the result, which an element with that colour has.
        this.probe = document.createElement("span");
        this.probe.hidden = true;
        canvas.after(this.probe);
        window.persephone.onThemeChange(() => {
            this.colors = undefined;
            this.schedule();
        });
    }

    /** Shows what has changed; the rest stays. */
    show(changes) {
        Object.assign(this.state, changes);
        this.schedule();
    }

    schedule() {
        this.frame ||= requestAnimationFrame(() => {
            this.frame = 0;
            this.draw();
        });
    }

    readColors() {
        const colors = {};
        for (const [name, variable] of Object.entries(COLORS)) {
            this.probe.style.color = `var(${variable})`;
            colors[name] = getComputedStyle(this.probe).color;
        }
        return colors;
    }

    draw() {
        const { canvas, context: ctx, state } = this;
        const { width: w, height } = canvas.getBoundingClientRect();
        if (!w || !height) return;
        const ratio = window.devicePixelRatio || 1;
        const pixels = [Math.max(1, Math.round(w * ratio)), Math.max(1, Math.round(height * ratio))];
        if (canvas.width !== pixels[0] || canvas.height !== pixels[1]) [canvas.width, canvas.height] = pixels;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, w, height);

        const isEmpty = !state.duration;
        this.handles.start.hidden = this.handles.end.hidden = isEmpty || state.isRecording;
        if (isEmpty) return;
        this.colors ??= this.readColors();
        const h = height - C.rulerHeight;
        const duration = Math.max(state.duration, C.cropMinimumSeconds);
        const xAt = (seconds) => Math.max(0, Math.min(w, (seconds / duration) * w));
        const [left, right] = [xAt(state.start), xAt(state.end)];
        this.showHandle("start", left);
        this.showHandle("end", right);

        ctx.fillStyle = this.colors.wave;
        const { peaks } = state;
        const bins = Math.floor(peaks.length / 2);
        const columns = Math.ceil(w);
        const middle = h / 2;
        const scale = state.gain * h * 0.48;
        for (let x = 0; bins && x < columns; x++) {
            // Each column covers all its bins, so no peak is skipped; a short recording repeats bins to fill the width.
            const first = Math.min(bins - 1, Math.floor((x / columns) * bins));
            const last = Math.max(first + 1, Math.floor(((x + 1) / columns) * bins));
            let low = 1;
            let high = -1;
            for (let bin = first; bin < last && bin < bins; bin++) {
                low = Math.min(low, peaks[bin * 2]);
                high = Math.max(high, peaks[bin * 2 + 1]);
            }
            ctx.globalAlpha = state.isRecording || (x >= left && x <= right) ? 1 : 0.25;
            const top = Math.max(0, middle - high * scale);
            ctx.fillRect(x, top, 1, Math.max(1, Math.min(h, middle - low * scale) - top));
        }
        ctx.globalAlpha = 1;
        this.drawRuler(w, h, duration);
        if (!state.isRecording) {
            ctx.fillStyle = this.colors.playhead;
            ctx.fillRect(Math.min(w - 1.5, xAt(state.playhead)), 0, 1.5, h);
        }
    }

    drawRuler(w, top, duration) {
        const { context: ctx, colors } = this;
        const step = MARK_STEPS.find((value) => (value / duration) * w >= C.rulerTickPixels) || MARK_STEPS.at(-1);
        ctx.fillStyle = colors.line;
        ctx.fillRect(0, top, w, 1);
        ctx.font = `12px ${getComputedStyle(this.canvas).fontFamily}`;
        ctx.textBaseline = "bottom";
        for (let index = 0; index * step <= duration; index++) {
            const seconds = index * step;
            const x = (seconds / duration) * w;
            ctx.fillStyle = colors.line;
            ctx.fillRect(Math.min(w - 1, x), top, 1, 6);
            const label = formatMark(seconds, step < 1);
            if (x + 4 + ctx.measureText(label).width > w) continue;
            ctx.fillStyle = colors.text;
            ctx.fillText(label, x + 4, top + C.rulerHeight);
        }
    }

    showHandle(name, x) {
        const handle = this.handles[name];
        handle.style.left = `${x}px`;
        const values = { valuemin: "0", valuemax: this.state.duration.toFixed(1), valuenow: this.state[name].toFixed(1), valuetext: formatTime(this.state[name]) };
        for (const [attribute, value] of Object.entries(values)) if (handle.getAttribute("aria-" + attribute) !== value) handle.setAttribute("aria-" + attribute, value);
    }

    // ---- mouse and keys ----

    secondsAt(clientX) {
        const { left, width } = this.canvas.getBoundingClientRect();
        return Math.max(0, Math.min(this.state.duration, ((clientX - left) / width) * this.state.duration));
    }

    onPress(event) {
        const { duration, start, end, isRecording } = this.state;
        if (!duration || isRecording || event.button !== 0) return;
        const seconds = this.secondsAt(event.clientX);
        const pixelsTo = (edge) => (Math.abs(seconds - edge) / duration) * this.canvas.getBoundingClientRect().width;
        const name = pixelsTo(start) <= pixelsTo(end) ? "start" : "end";
        if (pixelsTo(name === "start" ? start : end) > GRAB_PIXELS) this.onSeek(seconds);
        else this.startDrag(name, this.canvas, event);
    }

    startDrag(name, element, event) {
        if (this.state.isRecording) return;
        this.drag = name;
        element.setPointerCapture(event.pointerId);
    }

    onKey(name, event) {
        const { duration, isRecording } = this.state;
        const step = event.shiftKey ? 1 : 0.1;
        const target = { ArrowLeft: this.state[name] - step, ArrowRight: this.state[name] + step, Home: 0, End: duration }[event.key];
        if (target === undefined || isRecording) return;
        event.preventDefault();
        this.move(name, target);
    }

    move(name, seconds) {
        const { duration, start, end } = this.state;
        if (name === "start") this.onCrop(Math.max(0, Math.min(seconds, end - C.cropMinimumSeconds)), end);
        else this.onCrop(start, Math.min(duration, Math.max(seconds, start + C.cropMinimumSeconds)));
    }

    dispose() {
        this.resizeObserver.disconnect();
        cancelAnimationFrame(this.frame);
    }
}

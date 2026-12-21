(function () {
  const C = window.AudioRecorderConstants;
  class WaveformView {
    constructor(canvas, { onCrop, onSeek, startHandle, endHandle }) {
      this.canvas = canvas; this.context = canvas.getContext("2d");
      this.onCrop = onCrop; this.onSeek = onSeek;
      this.handles = { start: startHandle, end: endHandle };
      this.peaks = new Float32Array(0); this.duration = 0; this.start = 0; this.end = 0; this.playhead = 0;
      this.drag = null; this.raf = 0; this.recording = false; this.gain = 1;
      this.resizeObserver = new ResizeObserver(() => this.schedule());
      this.resizeObserver.observe(canvas);
      canvas.addEventListener("pointerdown", (event) => this.pointerDown(event));
      canvas.addEventListener("pointermove", (event) => this.pointerMove(event));
      canvas.addEventListener("pointerup", (event) => this.pointerUp(event));
      canvas.addEventListener("pointercancel", (event) => this.pointerUp(event));
      for (const [name, handle] of Object.entries(this.handles)) {
        handle.addEventListener("pointerdown", (event) => { event.stopPropagation(); if (this.recording) return; this.drag = name; handle.setPointerCapture(event.pointerId); });
        handle.addEventListener("pointermove", (event) => { if (this.drag === name) this.updateDrag(this.secondsAt(event.clientX)); });
        handle.addEventListener("pointerup", (event) => { if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId); if (this.drag === name) this.drag = null; });
        handle.addEventListener("pointercancel", () => { if (this.drag === name) this.drag = null; });
        handle.addEventListener("keydown", (event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || this.recording) return;
          event.preventDefault(); this.drag = name;
          if (event.key === "Home") this.updateDrag(0);
          else if (event.key === "End") this.updateDrag(this.duration);
          else this.updateDrag((name === "start" ? this.start : this.end) + (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 1 : 0.1));
          this.drag = null;
        });
      }
      this.readTheme();
      if (window.persephone && typeof window.persephone.onThemeChange === "function") window.persephone.onThemeChange(() => { this.readTheme(); this.schedule(); });
    }
    readTheme() {
      const theme = window.persephone.getTheme();
      const vars = theme && theme.vars ? theme.vars : {};
      const style = getComputedStyle(document.documentElement);
      const get = (name) => vars[name] || style.getPropertyValue(name).trim();
      this.colors = { wave: get("--p-accent"), panel: get("--p-panel"), border: get("--p-border"), text: get("--p-text-muted") || get("--p-text"), playhead: get("--p-warning") || get("--p-text") };
    }
    setState({ peaks = this.peaks, duration = this.duration, start = this.start, end = this.end, playhead = this.playhead, recording = this.recording, gain = this.gain } = {}) {
      this.peaks = peaks; this.duration = Math.max(0, duration); this.start = Math.max(0, start); this.end = Math.max(this.start, end);
      this.playhead = playhead; this.recording = recording; this.gain = gain; this.schedule();
    }
    schedule() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); }
    draw() {
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dpr = window.devicePixelRatio || 1;
      const width = Math.max(1, Math.round(rect.width * dpr)), height = Math.max(1, Math.round(rect.height * dpr));
      if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
      const ctx = this.context; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, rect.width, rect.height);
      const w = rect.width, h = rect.height - C.rulerHeight, mid = h / 2, duration = Math.max(this.duration, C.cropMinimumSeconds);
      const xAt = (seconds) => Math.max(0, Math.min(w, seconds / duration * w));
      const left = xAt(this.start), right = xAt(this.end), empty = !this.duration;
      this.handles.start.hidden = this.handles.end.hidden = empty || this.recording;
      if (empty) return;
      this.handles.start.style.left = `${left}px`; this.handles.end.style.left = `${right}px`;
      ctx.fillStyle = this.colors.wave;
      const bins = Math.floor(this.peaks.length / 2), columns = Math.ceil(w);
      for (let x = 0; bins && x < columns; x++) {
        // Each column covers all its bins, so no peak is skipped; a short recording repeats bins to fill the width.
        const first = Math.min(bins - 1, Math.floor(x / columns * bins)), last = Math.max(first + 1, Math.floor((x + 1) / columns * bins));
        let low = 1, high = -1;
        for (let bin = first; bin < last && bin < bins; bin++) { low = Math.min(low, this.peaks[bin * 2]); high = Math.max(high, this.peaks[bin * 2 + 1]); }
        ctx.globalAlpha = this.recording || (x >= left && x <= right) ? 1 : 0.25;
        const scale = this.gain * h * 0.48;
        const top = Math.max(0, mid - high * scale), bottom = Math.min(h, mid - low * scale);
        ctx.fillRect(x, top, 1, Math.max(1, bottom - top));
      }
      ctx.globalAlpha = 1;
      this.drawRuler(ctx, w, h, duration);
      if (!this.recording) { ctx.fillStyle = this.colors.playhead; ctx.fillRect(Math.min(w - 1.5, xAt(this.playhead)), 0, 1.5, h); }
    }
    drawRuler(ctx, w, top, duration) {
      const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
      const step = steps.find((value) => value / duration * w >= C.rulerTickPixels) || steps[steps.length - 1];
      ctx.fillStyle = this.colors.border; ctx.fillRect(0, top, w, 1);
      ctx.font = "11px system-ui, sans-serif"; ctx.textBaseline = "bottom"; ctx.textAlign = "left";
      for (let index = 0; index * step <= duration; index++) {
        const seconds = index * step, x = seconds / duration * w;
        ctx.fillStyle = this.colors.border; ctx.fillRect(Math.min(w - 1, x), top, 1, 6);
        const whole = Math.floor(seconds + 1e-6), hours = Math.floor(whole / 3600), pad = (value) => String(value).padStart(2, "0");
        const label = `${hours ? `${hours}:${pad(Math.floor(whole / 60) % 60)}` : Math.floor(whole / 60)}:${pad(whole % 60)}${step < 1 ? `.${Math.round((seconds - whole) * 10)}` : ""}`;
        if (x + 34 < w) { ctx.fillStyle = this.colors.text; ctx.fillText(label, x + 4, top + C.rulerHeight); }
      }
    }
    secondsAt(clientX) { const rect = this.canvas.getBoundingClientRect(); return Math.max(0, Math.min(this.duration, (clientX - rect.left) / rect.width * this.duration)); }
    pointerDown(event) {
      if (!this.duration || this.recording) return;
      const sec = this.secondsAt(event.clientX), rect = this.canvas.getBoundingClientRect();
      const distanceStart = Math.abs(sec - this.start) / this.duration * rect.width;
      const distanceEnd = Math.abs(sec - this.end) / this.duration * rect.width;
      if (Math.min(distanceStart, distanceEnd) <= 6) this.drag = distanceStart <= distanceEnd ? "start" : "end";
      else { this.onSeek(sec); return; }
      this.canvas.setPointerCapture(event.pointerId); this.updateDrag(sec);
    }
    pointerMove(event) { if (this.drag) this.updateDrag(this.secondsAt(event.clientX)); }
    pointerUp(event) { if (this.drag && this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId); this.drag = null; }
    updateDrag(sec) {
      if (this.drag === "start") this.start = Math.max(0, Math.min(sec, this.end - C.cropMinimumSeconds));
      else this.end = Math.min(this.duration, Math.max(sec, this.start + C.cropMinimumSeconds));
      this.schedule(); this.onCrop(this.start, this.end);
    }
    dispose() { this.resizeObserver.disconnect(); if (this.raf) cancelAnimationFrame(this.raf); }
  }
  window.WaveformView = WaveformView;
}());

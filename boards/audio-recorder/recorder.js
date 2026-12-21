(function () {
  const C = window.AudioRecorderConstants;
  const t = (key, params) => window.AudioRecorderI18n.t(key, params);
  const formatTime = (seconds) => {
    const tenths = Math.max(0, Math.round((Number(seconds) || 0) * 10));
    const pad = (value) => String(value).padStart(2, "0");
    const hours = Math.floor(tenths / 36000), minutes = Math.floor(tenths / 600) % 60, secs = Math.floor(tenths / 10) % 60;
    return `${hours ? `${pad(hours)}:` : ""}${pad(minutes)}:${pad(secs)}.${tenths % 10}`;
  };
  const parseTime = (value) => {
    const text = String(value).trim();
    if (!text) return NaN;
    if (!text.includes(":")) return Number(text);
    const parts = text.split(":").map(Number);
    if (parts.some((part) => !Number.isFinite(part)) || parts.length > 3) return NaN;
    return parts.reduce((sum, part) => sum * 60 + part, 0);
  };
  const formatSize = (bytes) => t("size.megabytes", { value: (bytes / 1024 / 1024).toFixed(1) });
  class AudioRecorderController {
    constructor() {
      this.settings = new window.AudioRecorderSettings(); this.options = this.settings.load();
      this.engine = new window.AudioEngineClient({ onPeaks: (peaks) => this.appendPeaks(peaks) });
      this.player = new window.RecordingPlayer(this.engine, (seconds, playing) => this.updatePlayhead(seconds, playing));
      this.channels = []; this.mixer = null; this.recording = false; this.startedAt = 0; this.duration = 0;
      this.cropStart = 0; this.cropEnd = 0; this.saved = true; this.peaks = new Float32Array(0); this.peakLength = 0; this.peakCapacity = 0;
      this.bytes = 0; this.devices = []; this.encodeJob = null; this.elapsedTimer = 0; this.disposed = false; this.soundArrived = () => {};
      this.ready = false; this.locked = false; this.stopping = false; this.capturing = false; this.playhead = 0; this.restorePrevious = null;
      this.waveform = new window.WaveformView(this.el("waveform"), {
        onCrop: (start, end) => this.cropChanged(start, end), onSeek: (seconds) => this.player.seek(seconds),
        startHandle: this.el("crop-start-handle"), endHandle: this.el("crop-end-handle")
      });
      this.bind(); this.renderStatic();
    }
    el(id) { return document.getElementById(id); }
    bind() {
      for (const button of this.sourceButtons()) button.addEventListener("click", () => { this.options.source = button.dataset.source; this.persist(); this.render(); });
      this.el("notice-close").addEventListener("click", () => { this.el("notice").hidden = true; });
      this.el("retry-lock").addEventListener("click", () => this.start());
      this.el("device").addEventListener("focus", () => this.refreshDevices());
      this.el("device").addEventListener("pointerdown", () => this.refreshDevices());
      this.el("device").addEventListener("change", () => { this.options.deviceId = this.el("device").value; this.persist(); });
      this.el("record").addEventListener("click", () => this.recording ? this.stopRecording() : this.startRecording());
      this.el("delete").addEventListener("click", () => this.deleteRecording());
      this.el("play").addEventListener("click", () => this.togglePlayback());
      this.el("quality").addEventListener("change", () => { this.options.quality = this.el("quality").value; this.persist(); });
      this.el("mic-volume").addEventListener("input", () => this.volumeChanged("microphone", "mic-volume"));
      this.el("computer-volume").addEventListener("input", () => this.volumeChanged("computer", "computer-volume"));
      this.el("start-here").addEventListener("click", () => this.setCropStart(this.playhead));
      this.el("end-here").addEventListener("click", () => this.setCropEnd(this.playhead));
      this.el("crop-reset").addEventListener("click", () => this.setCrop(0, this.duration));
      this.el("crop-start").addEventListener("change", () => this.readTimeField("start"));
      this.el("crop-end").addEventListener("change", () => this.readTimeField("end"));
      this.el("maximize").addEventListener("change", () => { this.options.maximize[this.soundSource()] = this.el("maximize").checked; this.persist(); this.render(); });
      this.el("save").addEventListener("click", () => this.saveAsMp3());
      this.el("dialog-cancel").addEventListener("click", () => this.el("confirm-dialog").close("cancel"));
      this.el("dialog-confirm").addEventListener("click", () => this.el("confirm-dialog").close("confirm"));
      this.el("encode-cancel").addEventListener("click", () => { if (this.encodeJob) this.encodeJob.cancel(); });
      document.addEventListener("keydown", (event) => this.shortcut(event));
      window.addEventListener("pagehide", () => this.dispose());
    }
    sourceButtons() { return [...this.el("source").querySelectorAll("[data-source]")]; }
    renderStatic() {
      window.AudioRecorderI18n.bind();
      document.title = t("app.title");
      this.el("quality").value = this.options.quality;
      this.el("mic-volume").value = String(this.options.microphoneVolume); this.el("computer-volume").value = String(this.options.computerVolume);
      this.renderVolumes(); this.render();
    }
    renderVolumes() {
      this.el("mic-volume-value").textContent = `${Math.round(this.options.microphoneVolume * 100)}%`;
      this.el("computer-volume-value").textContent = `${Math.round(this.options.computerVolume * 100)}%`;
    }
    async start() {
      this.ready = false; this.locked = false; this.el("retry-lock").hidden = true; this.el("wave-message").textContent = t("status.loading"); this.render();
      try {
        if (!await this.acquireLock()) {
          this.locked = true; this.el("wave-message").textContent = t("lock.unavailable"); this.el("retry-lock").hidden = false;
          return;
        }
        this.restore(await this.engine.open());
        this.ready = true;
      } catch (error) { this.showError(t("error.storage", { message: error.message })); }
      finally { if (!this.locked) this.el("wave-message").textContent = t("waveform.empty"); this.render(); }
      if (this.ready) await this.refreshDevices();
    }
    async acquireLock() {
      if (!navigator.locks) return true;
      const deadline = Date.now() + C.lockWaitMs;
      while (Date.now() < deadline) {
        let expired = false;
        let resolveAcquired;
        const acquired = new Promise((resolve) => { resolveAcquired = resolve; });
        navigator.locks.request("persephone-audio-recorder", { mode: "exclusive", ifAvailable: true }, async (lock) => {
          if (!lock || expired) { resolveAcquired(false); return; }
          this.releaseLock = () => {};
          resolveAcquired(true);
          await new Promise((resolve) => { this.releaseLock = resolve; });
        }).catch(() => resolveAcquired(false));
        const remaining = Math.max(0, deadline - Date.now());
        const result = await Promise.race([acquired, new Promise((resolve) => setTimeout(() => { expired = true; resolve(false); }, Math.min(100, remaining)))]);
        if (result) return true;
        if (Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return false;
    }
    restore(result) {
      const meta = result.meta || {};
      this.peaks = result.peaks || new Float32Array(0); this.peakLength = this.peaks.length; this.peakCapacity = this.peaks.length;
      this.duration = (meta.frames || 0) / C.sampleRate; this.bytes = result.bytes || 0; this.cropStart = Math.min(meta.cropStart || 0, this.duration);
      this.cropEnd = Math.min(meta.cropEnd || this.duration, this.duration); this.saved = Boolean(meta.saved); this.recordedSource = meta.source; this.gainKey = "";
      this.player.setRange(this.cropStart, this.cropEnd);
      this.startedAt = meta.startedAt ? Date.parse(meta.startedAt) : 0;
      if (this.duration && this.cropEnd - this.cropStart < C.cropMinimumSeconds) { this.cropStart = 0; this.cropEnd = this.duration; }
    }
    appendPeaks(values) {
      if (!values.length) return;
      const needed = this.peakLength + values.length;
      if (needed > this.peakCapacity) {
        this.peakCapacity = Math.max(needed, Math.max(1024, this.peakCapacity * 2));
        const expanded = new Float32Array(this.peakCapacity); expanded.set(this.peaks.subarray(0, this.peakLength)); this.peaks = expanded;
      }
      this.peaks.set(values, this.peakLength); this.peakLength = needed; this.renderWaveform();
    }
    /** The source of the recording on screen, or of the next one when there is none. */
    soundSource() { return this.duration && !this.recording && this.recordedSource || this.options.source; }
    /** Playback, waveform and MP3 all use this factor. It is the same for every sample, so the sound's balance does not change. */
    gain() {
      if (this.recording || !this.duration || !this.options.maximize[this.soundSource()]) return 1;
      const key = `${this.cropStart}|${this.cropEnd}|${this.peakLength}`;
      if (this.gainKey !== key) {
        this.gainKey = key;
        const first = Math.floor(this.cropStart * C.sampleRate / C.peakFrames) * 2, last = Math.min(this.peakLength, Math.ceil(this.cropEnd * C.sampleRate / C.peakFrames) * 2);
        let peak = 0;
        for (let i = first; i < last; i++) peak = Math.max(peak, Math.abs(this.peaks[i]));
        this.maximizeGain = peak ? Math.max(1, Math.min(C.maximizeGainLimit, C.maximizePeak / peak)) : 1;
      }
      return this.maximizeGain;
    }
    renderWaveform() {
      this.waveform.setState({ peaks: this.peaks.subarray(0, this.peakLength), duration: this.duration, start: this.cropStart, end: this.cropEnd, playhead: this.playhead, recording: this.recording, gain: this.gain() });
    }
    /** Draws the whole state of the page; every change of state ends here. */
    render() {
      const { source } = this.options, both = source === "both", busy = this.recording || !this.ready, empty = !this.duration || this.recording;
      for (const button of this.sourceButtons()) {
        const selected = button.dataset.source === source;
        button.classList.toggle("selected", selected); button.setAttribute("aria-checked", String(selected)); button.disabled = busy;
      }
      this.el("device").hidden = source === "computer"; this.el("device").disabled = busy;
      this.el("headphone-hint").hidden = !both;
      this.el("mic-level-row").hidden = source === "computer"; this.el("computer-level-row").hidden = source === "microphone";
      for (const [row, volume] of [["mic-level-row", "mic-volume"], ["computer-level-row", "computer-volume"]]) {
        this.el(row).classList.toggle("no-volume", !both); this.el(volume).hidden = !both; this.el(`${volume}-value`).hidden = !both;
      }
      this.el("record").disabled = !this.ready || this.stopping;
      for (const id of ["delete", "play", "crop-start", "crop-end", "start-here", "end-here", "save"]) this.el(id).disabled = empty;
      this.el("crop-reset").disabled = empty || (this.cropStart === 0 && this.cropEnd === this.duration);
      this.el("quality").disabled = busy;
      const gain = this.gain(); this.player.setGain(gain);
      this.el("maximize").checked = this.options.maximize[this.soundSource()]; this.el("maximize").disabled = busy;
      this.el("maximize-gain").textContent = gain > 1 ? t("maximize.gain", { value: (20 * Math.log10(gain)).toFixed(1) }) : "";
      this.el("wave-empty").hidden = this.duration > 0 || this.recording;
      this.renderToggle("record", this.recording, "record.startTip", "record.stopTip");
      this.renderToggle("play", this.player.playing, "play.startTip", "play.pauseTip");
      this.renderCropFields(); this.renderClock(); this.renderStatus();
    }
    renderToggle(id, on, startKey, stopKey) {
      const button = this.el(id), label = t(on ? stopKey : startKey);
      button.classList.toggle("on", on); button.title = label; button.setAttribute("aria-label", label);
    }
    renderClock() {
      const starting = this.recording && !this.capturing;
      this.el("clock").textContent = starting ? t("status.starting") : formatTime(this.recording ? this.duration : this.playhead);
      this.el("clock-total").textContent = this.recording || !this.duration ? "" : `/ ${formatTime(this.duration)}`;
    }
    renderStatus() {
      const state = !this.ready ? "" : this.recording ? t(this.capturing ? "status.recording" : "status.starting") : !this.duration ? "" : t(this.saved ? "status.restoredSaved" : "status.restoredUnsaved");
      const size = this.duration ? formatSize(this.bytes) : "";
      window.persephone.setStatusText([state, size].filter(Boolean).join("  ·  "));
    }
    async refreshDevices() {
      try {
        const audio = await this.getAudio(); this.devices = await audio.devices();
        const select = this.el("device"), old = this.options.deviceId;
        const items = this.devices.length ? this.devices : [{ deviceId: "default", label: "", isDefault: true }];
        // Rebuilding an unchanged list would close the picker the user has just opened.
        const signature = JSON.stringify(items); if (signature === this.deviceSignature) return; this.deviceSignature = signature;
        select.replaceChildren();
        for (const device of items) {
          const label = device.label || (device.isDefault ? t("device.default") : t("device.unnamed"));
          select.add(new Option(label, device.deviceId || ""));
        }
        const remembered = items.find((item) => item.deviceId === old);
        const fallback = items.find((item) => item.isDefault) || items[0];
        select.value = remembered ? old : fallback.deviceId || "";
      } catch (error) { this.showError(t("error.devices", { message: error.message })); }
    }
    async getAudio() { if (!this.audio) this.audio = await window.persephone.getCapability("audio", { version: 1 }); if (!this.audio) throw new Error("audio-unavailable"); return this.audio; }
    persist() { this.settings.save(this.options); }
    volumeChanged(source, id) {
      const value = Number(this.el(id).value);
      if (source === "microphone") this.options.microphoneVolume = value; else this.options.computerVolume = value;
      if (this.mixer) this.mixer.setGain(source, value);
      this.renderVolumes(); this.persist();
    }
    async startRecording() {
      if (!this.ready || this.recording) return;
      this.el("notice").hidden = true;
      if (this.duration && !this.saved) {
        const confirmed = await this.confirm("confirm.overwriteTitle", "confirm.overwriteMessage", "confirm.overwriteAction");
        if (!confirmed) return;
      }
      let captureLifecycleStarted = false;
      try {
        await this.player.close();
        // An open channel does not mean sound yet: a device can take a second to start, or fail. The previous recording is
        // replaced, and the page says "recording", only when sound arrives; until then mixed blocks wait here.
        const sound = new Promise((resolve) => { this.soundArrived = resolve; });
        let waiting = [];
        const append = (samples) => this.engine.append(samples).catch((error) => this.storageFailed(error));
        const previous = { duration: this.duration, bytes: this.bytes, cropStart: this.cropStart, cropEnd: this.cropEnd, peaks: this.peaks, peakLength: this.peakLength, peakCapacity: this.peakCapacity, saved: this.saved, recordedSource: this.recordedSource, startedAt: this.startedAt };
        this.restorePrevious = () => { Object.assign(this, previous); this.player.setRange(this.cropStart, this.cropEnd); };
        this.duration = 0; this.bytes = 0; this.cropStart = 0; this.cropEnd = 0; this.peakLength = 0; this.peaks = new Float32Array(0); this.peakCapacity = 0;
        const audio = await this.getAudio();
        const names = this.options.source === "both" ? ["microphone", "computer"] : [this.options.source];
        const token = (this.captureToken || 0) + 1; this.captureToken = token;
        this.mixer = new window.AudioMixer(names, (samples) => { if (waiting) { waiting.push(samples); this.soundArrived(); } else append(samples); }, (source, level) => this.updateLevel(source, level));
        this.mixer.setGain("microphone", this.options.microphoneVolume); this.mixer.setGain("computer", this.options.computerVolume);
        this.recording = true; this.capturing = false; this.startedAt = Date.now(); this.saved = false; this.playhead = 0;
        captureLifecycleStarted = true;
        this.render();
        this.elapsedTimer = window.setInterval(() => this.updateElapsed(), C.elapsedUpdateMs);
        const opened = await Promise.allSettled(names.map(async (source) => {
          const channel = await audio.capture({ source, quality: "full", ...(source === "microphone" && this.selectedDevice() ? { deviceId: this.selectedDevice() } : {}) });
          if (!this.recording || token !== this.captureToken) { channel.close(); return null; }
          const item = { source, channel }; this.channels.push(item);
          channel.onMessage((message) => this.captureMessage(source, message));
          if (typeof channel.onClose === "function") channel.onClose((reason) => this.channelClosed(source, reason));
          return item;
        }));
        const failed = opened.find((item) => item.status === "rejected");
        if (failed) throw failed.reason;
        await sound;
        if (!this.recording || token !== this.captureToken) return;
        await this.engine.begin(new Date(this.startedAt).toISOString(), this.options.source);
        this.restorePrevious = null; this.recordedSource = this.options.source; this.gainKey = "";
        for (const samples of waiting) append(samples);
        waiting = null;
        this.capturing = true; this.render();
        await this.refreshDevices();
      } catch (error) {
        if (this.recording) await this.stopRecording(t("error.capture", { message: error.message }));
        else {
          this.closeChannels(); if (this.restorePrevious) { this.restorePrevious(); this.restorePrevious = null; } this.render();
          if (!captureLifecycleStarted) this.showError(t("error.capture", { message: error.message }));
        }
      }
    }
    /** The system default is requested by leaving the device out, so the recording follows a change of default. */
    selectedDevice() { const id = this.el("device").value; return id && id !== "default" ? id : undefined; }
    captureMessage(source, message) {
      if (!this.recording || !message) return;
      if (message.type === "error") { this.stopRecording(t("error.channel", { message: message.message || "" })); return; }
      if (message.type !== "chunk") return;
      const outcome = this.mixer.push(source, message);
      if (outcome.epochChanged) this.stopRecording(t("error.epoch"));
      else if (outcome.invalidFormat) this.stopRecording(t("error.format"));
    }
    channelClosed(source, reason) {
      const detail = typeof reason === "string" ? reason : reason && (reason.message || reason.code) || "";
      if (this.recording) this.stopRecording(t("error.channelClosed", { source: t(`source.${source}`), message: detail }));
    }
    closeChannels() {
      const channels = this.channels.splice(0);
      for (const item of channels) { try { item.channel.close(); } catch { /* Channel may already be closed. */ } }
    }
    async stopRecording(message) {
      if (!this.recording || this.stopping) return;
      if (!message && !this.restorePrevious) {
        this.stopping = true; this.render();
        await new Promise((resolve) => setTimeout(resolve, C.stopTailMs));
        this.stopping = false;
        if (!this.recording) return;
      }
      this.recording = false; this.capturing = false; this.soundArrived();
      if (this.elapsedTimer) { clearInterval(this.elapsedTimer); this.elapsedTimer = 0; }
      this.closeChannels();
      if (this.restorePrevious) {
        this.restorePrevious(); this.restorePrevious = null; this.updateLevel("microphone", 0); this.updateLevel("computer", 0);
        this.render(); if (message) this.showError(message);
        return;
      }
      if (this.mixer) this.mixer.finish();
      this.updateLevel("microphone", 0); this.updateLevel("computer", 0);
      try {
        await this.engine.finishRecording();
        this.duration = this.mixer ? this.mixer.frameCount / C.sampleRate : this.duration;
        this.cropEnd = this.duration; this.saved = false;
        this.player.setRange(this.cropStart, this.cropEnd);
      } catch (error) { message = t("error.storage", { message: error.message }); }
      this.render(); if (message) this.showError(message);
    }
    updateElapsed() {
      if (!this.recording || !this.mixer) return;
      this.duration = this.mixer.frameCount / C.sampleRate; this.cropEnd = this.duration; this.bytes = this.mixer.frameCount * C.channels * 2;
      this.renderClock(); this.renderStatus(); this.renderWaveform();
    }
    updateLevel(source, value) {
      const meter = this.el(source === "microphone" ? "mic-level" : "computer-level"), clipping = value >= 0.999;
      // Decibel scale: quiet speech is visible, and full scale is the right edge.
      const position = value > 0 ? Math.max(0, Math.min(1, 1 + 20 * Math.log10(value) / C.meterRangeDb)) : 0;
      meter.firstElementChild.style.transform = `scaleX(${position})`;
      meter.classList.toggle("loud", position > C.meterLoudAt && !clipping); meter.classList.toggle("clipping", clipping);
      meter.setAttribute("aria-valuenow", String(Math.round(position * 100)));
      meter.setAttribute("aria-valuetext", clipping ? t("level.clipping") : t("level.percent", { percent: Math.round(position * 100) }));
    }
    storageFailed(error) { this.stopRecording(t("error.storage", { message: error.message })); }
    async confirm(titleKey, messageKey, confirmKey) {
      const dialog = this.el("confirm-dialog"); this.el("dialog-title").textContent = t(titleKey); this.el("dialog-message").textContent = t(messageKey);
      this.el("dialog-confirm").textContent = t(confirmKey);
      dialog.showModal(); return new Promise((resolve) => dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true }));
    }
    async deleteRecording() {
      if (!this.duration || this.recording) return;
      const confirmed = await this.confirm("confirm.deleteTitle", "confirm.deleteMessage", "delete.action");
      if (!confirmed) return;
      this.player.pause();
      try { await this.engine.deleteRecording(); this.duration = 0; this.bytes = 0; this.cropStart = 0; this.cropEnd = 0; this.saved = true; this.peakLength = 0; this.player.setRange(0, 0); this.playhead = 0; this.render(); }
      catch (error) { this.showError(t("error.storage", { message: error.message })); }
    }
    cropChanged(start, end) {
      if (this.recording) return;
      this.cropStart = start; this.cropEnd = end; this.saved = false;
      this.engine.setCrop(start, end).catch((error) => this.storageFailed(error));
      this.player.setRange(start, end); this.render();
    }
    renderCropFields() {
      for (const [id, value] of [["crop-start", this.cropStart], ["crop-end", this.cropEnd]]) if (document.activeElement !== this.el(id)) this.el(id).value = formatTime(value);
      this.el("kept").textContent = this.duration && !this.recording && (this.cropStart > 0 || this.cropEnd < this.duration) ? t("crop.kept", { duration: formatTime(this.cropEnd - this.cropStart) }) : "";
      this.renderWaveform();
    }
    setCrop(start, end) {
      if (this.recording || !this.duration) return;
      start = Math.max(0, Math.min(this.duration - C.cropMinimumSeconds, start)); end = Math.min(this.duration, Math.max(start + C.cropMinimumSeconds, end));
      this.cropChanged(start, end);
    }
    setCropStart(value) { this.setCrop(value, this.cropEnd); }
    setCropEnd(value) { this.setCrop(this.cropStart, value); }
    readTimeField(which) {
      const element = this.el(which === "start" ? "crop-start" : "crop-end"), value = parseTime(element.value);
      // The field shows tenths; leaving it unchanged must not round the exact position.
      if (Number.isFinite(value) && element.value !== formatTime(which === "start" ? this.cropStart : this.cropEnd)) { if (which === "start") this.setCropStart(value); else this.setCropEnd(value); }
      element.value = formatTime(which === "start" ? this.cropStart : this.cropEnd);
    }
    async togglePlayback() {
      if (!this.duration || this.recording) return;
      try { if (this.player.playing) this.player.pause(); else await this.player.play(this.cropStart, this.cropEnd); }
      catch (error) { this.showError(t("error.playback", { message: error.message })); }
    }
    updatePlayhead(seconds, playing) {
      this.playhead = seconds; this.renderClock(); this.renderWaveform(); this.renderToggle("play", playing, "play.startTip", "play.pauseTip");
    }
    shortcut(event) {
      const target = event.target;
      const typing = target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if (typing || this.el("confirm-dialog").open || this.el("encode-dialog").open) return;
      if (event.ctrlKey && event.key.toLowerCase() === "s") { event.preventDefault(); if (!this.recording) this.saveAsMp3(); return; }
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key === " ") { event.preventDefault(); if (!this.recording) this.togglePlayback(); }
      else if (event.key.toLowerCase() === "r") { event.preventDefault(); this.recording ? this.stopRecording() : this.startRecording(); }
      else if (event.key === "[") this.setCropStart(this.playhead);
      else if (event.key === "]") this.setCropEnd(this.playhead);
    }
    async saveAsMp3() {
      if (!this.duration || this.recording) return;
      const now = new Date(this.startedAt || Date.now());
      const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}-${String(now.getMinutes()).padStart(2, "0")}`;
      try {
        const path = await window.persephone.saveFileDialog({ title: t("save.dialogTitle"), defaultPath: t("save.filename", { stamp }), filters: [{ name: t("save.mp3Filter"), extensions: ["mp3"] }] });
        if (!path) return;
        const dialog = this.el("encode-dialog"); this.el("encode-progress").value = 0; dialog.showModal();
        const job = await this.engine.encode(this.options.quality, Math.round(this.cropStart * C.sampleRate), Math.round(this.cropEnd * C.sampleRate), this.gain(), (value) => { this.el("encode-progress").value = value; });
        this.encodeJob = job;
        const bytes = await job.promise; this.encodeJob = null; if (dialog.open) dialog.close();
        if (!bytes) return;
        await window.persephone.writeFile(path, bytes, { encoding: "binary" });
        await this.engine.markSaved(); this.saved = true; this.render(); await window.persephone.notify(t("status.saved"), "success");
      } catch (error) { if (this.el("encode-dialog").open) this.el("encode-dialog").close(); this.encodeJob = null; this.showError(t("error.save", { message: error.message })); }
    }
    showError(message) { this.el("notice-text").textContent = message; this.el("notice").hidden = false; }
    async dispose() {
      if (this.disposed) return; this.disposed = true;
      if (this.recording) { this.recording = false; this.closeChannels(); if (this.mixer) this.mixer.finish(); }
      if (this.elapsedTimer) clearInterval(this.elapsedTimer);
      try { await this.engine.finishRecording(); } catch { /* Worker may already be closing. */ }
      this.closeChannels(); if (this.releaseLock) this.releaseLock(); this.waveform.dispose(); this.player.close(); this.engine.close();
    }
  }
  window.AudioRecorderController = AudioRecorderController;
}());

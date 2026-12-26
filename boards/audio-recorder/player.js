(function () {
  const C = window.AudioRecorderConstants;
  class RecordingPlayer {
    constructor(engine, onUpdate) {
      this.engine = engine; this.onUpdate = onUpdate || (() => {}); this.context = null; this.output = null; this.gain = 1;
      this.sources = new Set(); this.playing = false; this.startFrame = 0; this.endFrame = 0; this.positionFrame = 0;
      this.baseTime = 0; this.scheduledUntil = 0; this.generation = 0; this.timer = 0; this.filling = false;
    }
    async ensureContext() {
      if (!this.context) {
        this.context = new AudioContext({ sampleRate: C.sampleRate });
        this.output = this.context.createGain(); this.output.gain.value = this.gain; this.output.connect(this.context.destination);
      }
      if (this.context.state === "suspended") await this.context.resume();
    }
    setGain(gain) { this.gain = gain; if (this.output) this.output.gain.value = gain; }
    async play(start, end) {
      if (this.playing) { this.pause(); return; }
      await this.ensureContext();
      this.startFrame = Math.max(0, Math.round(start * C.sampleRate));
      this.endFrame = Math.max(this.startFrame, Math.round(end * C.sampleRate));
      if (this.endFrame <= this.startFrame) return;
      if (this.positionFrame < this.startFrame || this.positionFrame >= this.endFrame) this.positionFrame = this.startFrame;
      this.playing = true; this.generation++;
      this.baseTime = this.context.currentTime + C.playerStartLeadSeconds;
      this.scheduledUntil = this.positionFrame;
      this.timer = window.setInterval(() => this.tick(), C.playerTickMs);
      this.tick();
    }
    async tick() {
      if (!this.playing || this.filling) return;
      const token = this.generation;
      this.filling = true;
      try {
      const clockFrame = this.positionFrame + Math.max(0, this.context.currentTime - this.baseTime) * C.sampleRate;
      if (clockFrame >= this.endFrame) { this.finish(); return; }
      const aheadFrames = C.playerScheduleAheadSeconds * C.sampleRate;
      while (this.scheduledUntil < this.endFrame && this.scheduledUntil < clockFrame + aheadFrames) {
        const offset = this.scheduledUntil;
        const count = Math.min(Math.round(C.playerBlockSeconds * C.sampleRate), this.endFrame - offset);
        const response = await this.engine.read(offset, count);
        if (!this.playing || token !== this.generation) return;
        const ints = new Int16Array(response.data);
        const frames = Math.floor(ints.length / 2);
        if (!frames) { this.finish(); return; }
        const buffer = this.context.createBuffer(2, frames, C.sampleRate);
        const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
        for (let i = 0; i < frames; i++) { left[i] = ints[i * 2] / 32768; right[i] = ints[i * 2 + 1] / 32768; }
        const node = this.context.createBufferSource(); node.buffer = buffer; node.connect(this.output);
        const when = this.baseTime + (offset - this.positionFrame) / C.sampleRate;
        node.onended = () => this.sources.delete(node);
        this.sources.add(node); node.start(Math.max(this.context.currentTime + C.playerMinimumLeadSeconds, when));
        this.scheduledUntil += frames;
      }
      const position = this.positionFrame + Math.max(0, this.context.currentTime - this.baseTime) * C.sampleRate;
      this.onUpdate(Math.min(position, this.endFrame) / C.sampleRate, this.playing);
      } finally { this.filling = false; }
    }
    pause() {
      if (!this.playing) return;
      this.positionFrame = Math.min(this.endFrame, Math.round(this.positionFrame + Math.max(0, this.context.currentTime - this.baseTime) * C.sampleRate));
      this.cancelScheduled(); this.playing = false; this.onUpdate(this.positionFrame / C.sampleRate, false);
    }
    seek(seconds) {
      const wasPlaying = this.playing;
      this.cancelScheduled(); this.playing = false;
      this.positionFrame = Math.max(this.startFrame, Math.min(this.endFrame, Math.round(seconds * C.sampleRate)));
      this.onUpdate(this.positionFrame / C.sampleRate, false);
      if (wasPlaying && this.positionFrame < this.endFrame) this.play(this.startFrame / C.sampleRate, this.endFrame / C.sampleRate);
    }
    setRange(start, end) {
      const wasPlaying = this.playing;
      if (this.playing) {
        this.positionFrame = Math.round(this.positionFrame + Math.max(0, this.context.currentTime - this.baseTime) * C.sampleRate);
        this.cancelScheduled();
      }
      this.startFrame = Math.max(0, Math.round(start * C.sampleRate));
      this.endFrame = Math.max(this.startFrame, Math.round(end * C.sampleRate));
      this.positionFrame = Math.max(this.startFrame, Math.min(this.positionFrame, this.endFrame));
      this.playing = false;
      if (wasPlaying && this.positionFrame < this.endFrame) this.play(this.startFrame / C.sampleRate, this.endFrame / C.sampleRate);
      else this.onUpdate(this.positionFrame / C.sampleRate, false);
    }
    cancelScheduled() {
      this.generation++;
      if (this.timer) { clearInterval(this.timer); this.timer = 0; }
      for (const source of this.sources) { try { source.stop(); } catch { /* Already ended. */ } }
      this.sources.clear();
    }
    finish() { this.positionFrame = this.endFrame; this.cancelScheduled(); this.playing = false; this.onUpdate(this.positionFrame / C.sampleRate, false); }
    async close() { this.pause(); if (this.context) { await this.context.close(); this.context = null; } }
  }
  window.RecordingPlayer = RecordingPlayer;
}());

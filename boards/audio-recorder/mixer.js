(function () {
  const C = window.AudioRecorderConstants;
  class AudioMixer {
    constructor(sources, onBlock, onLevel) {
      this.sources = sources.slice();
      this.onBlock = onBlock;
      this.onLevel = onLevel;
      this.states = new Map(this.sources.map((name) => [name, { chunks: [], expected: null, end: 0, gain: 1 }]));
      this.epoch = null;
      this.originMs = null;
      this.initialChunks = new Map(this.sources.map((name) => [name, []]));
      this.cursor = 0;
      this.blockFrames = C.mixBlockFrames;
      this.stopped = false;
    }
    setGain(source, value) {
      const state = this.states.get(source);
      if (state) state.gain = Math.max(0, Math.min(2, Number(value) || 0));
    }
    push(source, message) {
      const state = this.states.get(source);
      if (!state || this.stopped || message.type !== "chunk") return { ignored: true };
      if (message.sampleRate !== C.sampleRate || message.channels !== C.channels || !(message.data instanceof ArrayBuffer) || message.data.byteLength % (C.channels * 2) || !Number.isFinite(message.timeMs) || !Number.isInteger(message.epoch)) return { invalidFormat: true };
      if (this.epoch === null) this.epoch = message.epoch;
      if (message.epoch !== this.epoch) return { epochChanged: true };
      if (this.originMs === null) {
        this.initialChunks.get(source).push({ source, message });
        const firsts = this.sources.map((name) => this.initialChunks.get(name)[0]).filter(Boolean);
        this.originMs = Math.min(...firsts.map((item) => item.message.timeMs));
        // Wait for every source so the recording starts at the earliest one, but not forever for a silent source.
        if (firsts.length < this.sources.length && message.timeMs - this.originMs < C.lateSourceMs) { this.originMs = null; return { buffered: true }; }
        const first = this.sources.flatMap((name) => this.initialChunks.get(name)).sort((a, b) => a.message.timeMs - b.message.timeMs);
        this.initialChunks.clear();
        for (const chunk of first) this.pushAligned(chunk.source, chunk.message);
        return { accepted: true };
      }
      this.pushAligned(source, message);
      return { accepted: true };
    }
    pushAligned(source, message) {
      const state = this.states.get(source);
      const input = new Int16Array(message.data);
      const frames = Math.floor(input.length / C.channels);
      if (!frames) return { ignored: true };
      let announced = Math.round((message.timeMs - this.originMs) * C.sampleRate / 1000);
      if (state.expected !== null && Math.abs(announced - state.expected) <= C.gapToleranceMs * C.sampleRate / 1000) announced = state.expected;
      let trim = 0;
      if (state.expected !== null && announced < state.expected) trim = Math.min(frames, state.expected - announced);
      const start = announced + trim;
      const count = frames - trim;
      if (count > 0 && start + count > this.cursor) {
        const discard = Math.max(0, this.cursor - start);
        const sampleOffset = (trim + discard) * C.channels;
        state.chunks.push({ start: start + discard, end: start + count, samples: input.slice(sampleOffset, input.length) });
        state.expected = announced + frames;
        state.end = Math.max(state.end, start + count);
      }
      let peak = 0;
      for (let i = input.length - 2; i >= 0; i -= 2) peak = Math.max(peak, Math.abs(input[i]) / 32768, Math.abs(input[i + 1]) / 32768);
      if (this.onLevel) this.onLevel(source, peak);
      this.drain(false);
    }
    /** One source is recorded untouched: volumes and the limiter exist only for mixing. */
    get passthrough() { return this.sources.length === 1; }
    drain(final) {
      if (!this.sources.length) return;
      const ends = this.sources.map((name) => this.states.get(name).end);
      const highest = Math.max(...ends);
      let safeEnd = Math.min(...ends);
      if (this.sources.length > 1) {
        const lagging = Math.min(...ends);
        if (highest - lagging > C.lateSourceMs * C.sampleRate / 1000) safeEnd = Math.max(safeEnd, highest - C.lateSourceMs * C.sampleRate / 1000);
      }
      if (final) safeEnd = highest;
      while (safeEnd - this.cursor >= this.blockFrames || (final && safeEnd > this.cursor)) {
        const frames = final ? Math.min(this.blockFrames, safeEnd - this.cursor) : this.blockFrames;
        const passthrough = this.passthrough;
        const mixed = new Int16Array(frames * C.channels);
        for (let frame = 0; frame < frames; frame++) {
          const at = this.cursor + frame;
          let left = 0, right = 0;
          for (const name of this.sources) {
            const state = this.states.get(name);
            const chunk = state.chunks.find((part) => at >= part.start && at < part.end);
            if (!chunk) continue;
            const offset = (at - chunk.start) * C.channels;
            if (passthrough) { mixed[frame * 2] = chunk.samples[offset]; mixed[frame * 2 + 1] = chunk.samples[offset + 1]; continue; }
            const l = chunk.samples[offset] / 32768 * state.gain;
            const r = chunk.samples[offset + 1] / 32768 * state.gain;
            left += l; right += r;
          }
          const limit = (sample) => {
            const magnitude = Math.abs(sample);
            if (magnitude <= C.limiterThreshold) return sample;
            const scaled = C.limiterThreshold + (1 - C.limiterThreshold) * Math.tanh((magnitude - C.limiterThreshold) / (1 - C.limiterThreshold));
            return Math.sign(sample) * scaled;
          };
          if (passthrough) continue;
          mixed[frame * 2] = Math.round(limit(left) * 32767);
          mixed[frame * 2 + 1] = Math.round(limit(right) * 32767);
        }
        this.cursor += frames;
        for (const [name, state] of this.states) {
          state.chunks = state.chunks.filter((part) => part.end > this.cursor);
        }
        this.onBlock(mixed, this.cursor - frames);
      }
    }
    finish() {
      if (this.originMs === null) {
        const pending = this.sources.flatMap((name) => this.initialChunks.get(name) || []);
        if (pending.length) {
          this.originMs = Math.min(...pending.map((chunk) => chunk.message.timeMs));
          pending.sort((a, b) => a.message.timeMs - b.message.timeMs).forEach((chunk) => this.pushAligned(chunk.source, chunk.message));
        }
        this.initialChunks.clear();
      }
      this.drain(true); this.stopped = true;
    }
    get frameCount() { return this.cursor; }
  }
  window.AudioMixer = AudioMixer;
}());

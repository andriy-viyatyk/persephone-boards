window.AudioEngineClient = class AudioEngineClient {
  constructor({ onPeaks } = {}) {
    this.worker = new Worker("./engine-worker.js");
    this.nextId = 1;
    this.pending = new Map();
    this.onPeaks = onPeaks || (() => {});
    this.worker.addEventListener("message", (event) => this.receive(event.data));
    this.worker.addEventListener("error", (event) => {
      const error = new Error(event.message || "worker-failed");
      for (const item of this.pending.values()) item.reject(error);
      this.pending.clear();
    });
  }
  receive(message) {
    if (message.type === "peaks") { this.onPeaks(new Float32Array(message.data)); return; }
    const item = this.pending.get(message.id);
    if (!item) return;
    if (message.type === "encoded") { item.chunks.push(new Uint8Array(message.data)); return; }
    if (message.type === "progress") { if (item.onProgress) item.onProgress(message.value); return; }
    if (message.type === "error") { this.pending.delete(message.id); item.reject(new Error(message.message)); return; }
    if (message.type === "result") {
      this.pending.delete(message.id);
      if (item.chunks) {
        if (message.cancelled) { item.resolve(null); return; }
        const size = item.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
        const all = new Uint8Array(size);
        let offset = 0;
        for (const chunk of item.chunks) { all.set(chunk, offset); offset += chunk.length; }
        item.resolve(all);
      } else item.resolve(message);
    }
  }
  request(type, payload = {}, transfer = []) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, ...payload }, transfer);
    });
  }
  open() { return this.request("open"); }
  begin(startedAt, source) { return this.request("begin", { startedAt, source }); }
  append(samples) {
    const copy = samples.slice();
    return this.request("append", { data: copy.buffer }, [copy.buffer]);
  }
  read(startFrame, frameCount) { return this.request("read", { startFrame, frameCount }); }
  setCrop(start, end) { return this.request("crop", { start, end }); }
  markSaved() { return this.request("markSaved"); }
  markUnsaved() { return this.request("markUnsaved"); }
  finishRecording() { return this.request("finishRecording"); }
  deleteRecording() { return this.request("delete"); }
  async encode(quality, startFrame, endFrame, gain, onProgress) {
    const id = this.nextId++;
    const promise = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, chunks: [], onProgress });
      this.worker.postMessage({ id, type: "encode", quality, startFrame, endFrame, gain });
    });
    return { id, promise, cancel: () => this.worker.postMessage({ type: "cancel", jobId: id }) };
  }
  flush() { return this.request("flush"); }
  close() { this.worker.terminate(); }
};

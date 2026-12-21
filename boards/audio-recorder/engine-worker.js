/* Classic worker: OPFS SyncAccessHandles keep each PCM append durable on flush. */
importScripts("./constants.js", "./lib/WasmMediaEncoder.min.js");

const C = globalThis.AudioRecorderConstants;
const RATE = C.sampleRate;
const CHANNELS = C.channels;
const PEAK_FRAMES = C.peakFrames;
const PEAK_BATCH = C.peakBatch;
let directory;
let pcmHandle;
let metaHandle;
let meta = { startedAt: null, source: null, saved: false, cropStart: 0, cropEnd: 0, frames: 0 };
let pendingPeaks = [];
let peakMin = 1;
let peakMax = -1;
let partialPeakFrames = 0;
let lastFlush = 0;
let dirty = false;
const cancelled = new Set();

function reply(id, value, transfer) { postMessage({ id, ...value }, transfer || []); }
function flush() {
  if (pcmHandle) pcmHandle.flush();
  if (metaHandle) {
    const bytes = new TextEncoder().encode(JSON.stringify(meta));
    metaHandle.truncate(0);
    metaHandle.write(bytes, { at: 0 });
    metaHandle.flush();
  }
  lastFlush = Date.now();
  dirty = false;
}
function readBytes(handle, length, at) {
  const out = new Uint8Array(length);
  const count = handle.read(out, { at });
  return count === length ? out : out.slice(0, Math.max(0, count));
}
function sampleAt(int16, index) { return int16[index] / 32768; }
function completePeak() {
  if (!partialPeakFrames) return;
  pendingPeaks.push([peakMin, peakMax]);
  peakMin = 1; peakMax = -1; partialPeakFrames = 0;
  if (pendingPeaks.length >= PEAK_BATCH) postPeaks();
}
function postPeaks() {
  if (!pendingPeaks.length) return;
  const values = new Float32Array(pendingPeaks.length * 2);
  pendingPeaks.forEach((peak, i) => { values[i * 2] = peak[0]; values[i * 2 + 1] = peak[1]; });
  pendingPeaks = [];
  postMessage({ type: "peaks", data: values }, [values.buffer]);
}
function append(samples) {
  const bytes = new Uint8Array(samples);
  pcmHandle.write(bytes, { at: meta.frames * CHANNELS * 2 });
  const ints = new Int16Array(samples);
  for (let i = 0; i < ints.length; i += 2) {
    const l = sampleAt(ints, i), r = sampleAt(ints, i + 1);
    peakMin = Math.min(peakMin, l, r); peakMax = Math.max(peakMax, l, r);
    partialPeakFrames++;
    if (partialPeakFrames >= PEAK_FRAMES) completePeak();
  }
  meta.frames += ints.length / CHANNELS;
  meta.cropEnd = meta.frames / RATE;
  dirty = true;
  if (Date.now() - lastFlush >= C.flushMs) flush();
}
function readPeaks() {
  const size = pcmHandle.getSize();
  const frames = Math.floor(size / (CHANNELS * 2));
  meta.frames = frames;
  const peaks = [];
  let carryMin = 1, carryMax = -1, carryFrames = 0;
  for (let start = 0; start < frames; start += C.restoreScanFrames) {
    const blockFrames = Math.min(C.restoreScanFrames, frames - start);
    const bytes = readBytes(pcmHandle, blockFrames * CHANNELS * 2, start * CHANNELS * 2);
    const ints = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
    for (let i = 0; i < ints.length; i += 2) {
      carryMin = Math.min(carryMin, sampleAt(ints, i), sampleAt(ints, i + 1));
      carryMax = Math.max(carryMax, sampleAt(ints, i), sampleAt(ints, i + 1));
      if (++carryFrames === PEAK_FRAMES) { peaks.push([carryMin, carryMax]); carryMin = 1; carryMax = -1; carryFrames = 0; }
    }
  }
  if (carryFrames) peaks.push([carryMin, carryMax]);
  return peaks;
}
function peaksToTyped(peaks) {
  const data = new Float32Array(peaks.length * 2);
  peaks.forEach((p, i) => { data[i * 2] = p[0]; data[i * 2 + 1] = p[1]; });
  return data;
}
/** After a page move or reload the previous frame's worker may hold the file for a moment longer. */
async function openExclusive(file) {
  const deadline = Date.now() + C.lockWaitMs;
  for (;;) {
    try { return await file.createSyncAccessHandle(); }
    catch (error) {
      if (error.name !== "NoModificationAllowedError" || Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, C.storageRetryMs));
    }
  }
}
async function openFiles() {
  const root = await navigator.storage.getDirectory();
  directory = await root.getDirectoryHandle("audio-recorder", { create: true });
  const pcmFile = await directory.getFileHandle("recording.pcm", { create: true });
  const metaFile = await directory.getFileHandle("recording.json", { create: true });
  pcmHandle = await openExclusive(pcmFile);
  metaHandle = await openExclusive(metaFile);
  const metaBytes = readBytes(metaHandle, metaHandle.getSize(), 0);
  if (metaBytes.length) {
    try { meta = { ...meta, ...JSON.parse(new TextDecoder().decode(metaBytes)) }; } catch { /* Rebuild from the valid PCM file. */ }
  }
  const peaks = readPeaks();
  meta.cropStart = Math.max(0, Math.min(meta.cropStart || 0, meta.frames / RATE));
  // The board closed or crashed while recording: the stored range is behind the samples.
  if (meta.recording) { meta.recording = false; meta.cropStart = 0; meta.cropEnd = 0; }
  meta.cropEnd = meta.cropEnd > 0 ? Math.min(meta.cropEnd, meta.frames / RATE) : meta.frames / RATE;
  flush();
  return { meta, peaks: peaksToTyped(peaks), bytes: meta.frames * CHANNELS * 2 };
}
function requireOpen() { if (!pcmHandle) throw new Error("storage-unavailable"); }
function getRange(startFrame, frameCount) {
  requireOpen();
  const boundedStart = Math.max(0, Math.min(meta.frames, startFrame));
  const count = Math.max(0, Math.min(frameCount, meta.frames - boundedStart));
  const bytes = readBytes(pcmHandle, count * CHANNELS * 2, boundedStart * CHANNELS * 2);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
const waitTurn = () => new Promise((resolve) => setTimeout(resolve, 0));
function dataBytes(data) {
  if (data instanceof Uint8Array) return data.slice();
  if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  return new Uint8Array(data);
}
async function encode(id, quality, startFrame, endFrame, gain) {
  requireOpen();
  const spec = C.quality[quality];
  if (!spec) throw new Error("invalid-quality");
  const start = Math.max(0, Math.min(meta.frames, startFrame));
  const end = Math.max(start, Math.min(meta.frames, endFrame));
  const total = end - start;
  const encoder = await WasmMediaEncoder.createEncoder("audio/mpeg", new URL("./lib/mp3.wasm", self.location.href).href);
  encoder.configure({ sampleRate: RATE, channels: spec.channels, bitrate: spec.bitrate });
  const scale = gain / 32768;
  let blocks = 0;
  for (let cursor = start; cursor < end; cursor += C.encodeBlockFrames) {
    if (cancelled.has(id)) { cancelled.delete(id); return { cancelled: true }; }
    const count = Math.min(C.encodeBlockFrames, end - cursor);
    const bytes = getRange(cursor, count);
    const ints = new Int16Array(bytes);
    const left = new Float32Array(count);
    const right = spec.channels === 2 ? new Float32Array(count) : null;
    for (let i = 0; i < count; i++) {
      left[i] = ints[i * 2] * scale;
      if (right) right[i] = ints[i * 2 + 1] * scale;
      else left[i] = (left[i] + ints[i * 2 + 1] * scale) * 0.5;
    }
    const result = right ? encoder.encode([left, right]) : encoder.encode([left]);
    const output = dataBytes(result);
    if (output.length) postMessage({ id, type: "encoded", data: output.buffer }, [output.buffer]);
    if (++blocks % C.encodeYieldBlocks === 0) {
      reply(id, { type: "progress", value: (cursor + count - start) / total });
      await waitTurn();
    }
  }
  if (cancelled.has(id)) { cancelled.delete(id); return { cancelled: true }; }
  const final = dataBytes(encoder.finalize());
  if (final.length) postMessage({ id, type: "encoded", data: final.buffer }, [final.buffer]);
  reply(id, { type: "progress", value: 1 });
  return { done: true };
}
self.addEventListener("message", async (event) => {
  const message = event.data || {};
  const { id, type } = message;
  if (type === "cancel") { cancelled.add(message.jobId); return; }
  try {
    if (type === "open") reply(id, { type: "result", ...(await openFiles()) });
    else if (type === "begin") {
      requireOpen(); pcmHandle.truncate(0);
      meta = { startedAt: message.startedAt, source: message.source, saved: false, recording: true, cropStart: 0, cropEnd: 0, frames: 0 };
      pendingPeaks = []; peakMin = 1; peakMax = -1; partialPeakFrames = 0; flush(); reply(id, { type: "result", meta });
    }
    else if (type === "append") {
      requireOpen(); append(message.data); postPeaks(); reply(id, { type: "result", frames: meta.frames, bytes: meta.frames * CHANNELS * 2 });
    } else if (type === "crop") {
      requireOpen(); meta.cropStart = message.start; meta.cropEnd = message.end; meta.saved = false; flush(); reply(id, { type: "result", meta });
    } else if (type === "markSaved") { requireOpen(); meta.saved = true; flush(); reply(id, { type: "result", meta }); }
    else if (type === "markUnsaved") { requireOpen(); meta.saved = false; flush(); reply(id, { type: "result", meta }); }
    else if (type === "finishRecording") { requireOpen(); meta.recording = false; completePeak(); postPeaks(); flush(); reply(id, { type: "result", meta }); }
    else if (type === "read") reply(id, { type: "result", data: getRange(message.startFrame, message.frameCount) });
    else if (type === "encode") {
      const result = await encode(id, message.quality, message.startFrame, message.endFrame, message.gain);
      reply(id, { type: "result", ...result });
    } else if (type === "delete") {
      requireOpen(); pcmHandle.truncate(0); meta = { startedAt: null, source: null, saved: false, cropStart: 0, cropEnd: 0, frames: 0 }; flush();
      reply(id, { type: "result", meta });
    } else if (type === "flush") { if (pcmHandle) flush(); reply(id, { type: "result" }); }
  } catch (error) { reply(id, { type: "error", message: error && error.message ? error.message : "storage-error" }); }
});
setInterval(() => { try { if (pcmHandle && dirty && Date.now() - lastFlush >= C.flushMs) flush(); } catch { /* The next request reports storage failure. */ } }, C.flushMs);

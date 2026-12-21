/*
 * Audio tuning values: keep capture, buffering, display, and encoding choices here.
 * Sample format: 48 kHz stereo interleaved signed 16-bit little-endian PCM.
 */
globalThis.AudioRecorderConstants = Object.freeze({
  sampleRate: 48000,
  channels: 2,
  peakFrames: 480,
  peakBatch: 256,
  flushMs: 1000,
  mixBlockFrames: 4800,
  gapToleranceMs: 60,
  lateSourceMs: 1000,
  // Capture continues this long after Stop, so audio still in the pipeline (up to one 200 ms chunk) is kept.
  stopTailMs: 350,
  limiterThreshold: 0.85,
  cropMinimumSeconds: 0.1,
  // Maximize volume: the loudest point of the kept part goes to this level. 1 dB of room keeps the MP3 from clipping.
  maximizePeak: 0.891,
  // At most +24 dB, so a nearly silent recording is not turned into loud noise.
  maximizeGainLimit: 15.85,
  rulerHeight: 20,
  rulerTickPixels: 90,
  playerBlockSeconds: 0.5,
  playerScheduleAheadSeconds: 1.5,
  playerStartLeadSeconds: 0.03,
  playerMinimumLeadSeconds: 0.005,
  playerTickMs: 40,
  encodeBlockFrames: 48000,
  encodeYieldBlocks: 10,
  meterRangeDb: 60,
  meterLoudAt: 0.9,
  elapsedUpdateMs: 100,
  restoreScanFrames: 48000,
  lockWaitMs: 3000,
  storageRetryMs: 100,
  quality: Object.freeze({ voice: { channels: 1, bitrate: 96 }, standard: { channels: 2, bitrate: 192 }, high: { channels: 2, bitrate: 320 } })
});

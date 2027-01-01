// Dictation: records the microphone through Persephone's audio service, sends it to a Speech to Text provider, and
// puts the recognized text into the message box at the caret. Nothing is sent by itself.
import { attachChoices } from "./choice-menu.js";
import { caretOffset, prompt, promptText, setPrompt, updateControls } from "./composer.js";
import { $, setButtonLabel } from "./dom.js";
import { prefs, prefsRestored } from "./prefs.js";
import { setViewError } from "./status.js";
import { current, views } from "./store.js";

let voiceProviders = [];
const voiceCapture = { request: null, descriptions: new Map(), describing: new Map(), selected: "" };
let voiceAutoStopSilenceMs = 0;
let voiceTypingOff = null;
// Live dictation tuning: RMS windows and checks are capture-relative; threshold matches Persephone's pooled baseline.
const VOICE_RMS_WINDOW_SAMPLES = 1600;
const VOICE_LEVEL_CHECK_MS = 150;
const VOICE_THRESHOLD_FACTOR = 0.2;
const VOICE_THRESHOLD_FLOOR = 0.005;
const VOICE_LEVEL_RETENTION_MS = 60000;
function insertVoiceText(request, text) {
  text = text.trim();
  if (request.discard || !views.has(request.view) || !text) return;
  if (current !== request.view) {
    request.view.draft = `${request.view.draft}${request.view.draft && !/\s$/.test(request.view.draft) ? " " : ""}${text}`;
    return;
  }
  const value = promptText();
  const offset =
    document.activeElement === prompt
      ? caretOffset()
      : value === request.lastPromptValue
        ? Math.min(request.caret, value.length)
        : value.length;
  const before = value.slice(0, offset),
    after = value.slice(offset);
  const left = before && !/\s$/.test(before) && !/^\s/.test(text) ? " " : "";
  const right = after && !/\s$/.test(text) && !/^\s/.test(after) ? " " : "";
  const next = `${before}${left}${text}${right}${after}`;
  request.view.draft = next;
  request.lastPromptValue = next;
  request.caret = before.length + left.length + text.length + right.length;
  setPrompt(next, { caret: request.caret });
}
function voiceTime(ms) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
/** The microphone in the message box, and the choice of a provider when there are several. */
export function renderVoice() {
  const { request } = voiceCapture,
    provider = voiceProviders.find((item) => item.provider === voiceCapture.selected);
  const isRecording = request?.phase === "recording",
    button = $("#voice"),
    label = $("#voice-label");
  button.hidden = !voiceProviders.length;
  button.setAttribute("aria-pressed", String(isRecording));
  label.textContent = isRecording
    ? t("voice.recording", { time: voiceTime(Date.now() - request.startedAt) })
    : request?.phase === "stopping"
      ? t("voice.transcribing")
      : "";
  label.hidden = !label.textContent;
  setButtonLabel(button, t("voice.tooltip", { provider: provider?.title || "" }));
  $("#voice-provider").textContent = provider?.title || "";
  $("#voice-provider").hidden = voiceProviders.length < 2;
}
async function describeVoiceProvider(provider) {
  const cached = voiceCapture.descriptions.get(provider.provider);
  if (cached) return cached;
  if (voiceCapture.describing.has(provider.provider)) return voiceCapture.describing.get(provider.provider);
  const pending = new Promise((resolve) => {
    let channel = null,
      settled = false;
    const fallback = { maxAudioMs: 300000, features: [], live: false };
    const finish = (description = fallback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      voiceCapture.descriptions.set(provider.provider, description);
      try {
        channel?.close();
      } catch {
        /* already closed */
      }
      resolve(description);
    };
    const timer = setTimeout(() => finish(), 5000);
    void persephone.services
      .connect("speech.transcribe", { provider: provider.provider, version: 1 }, { type: "describe" })
      .then((opened) => {
        if (settled) {
          try {
            opened.close();
          } catch {
            /* already closed */
          }
          return;
        }
        channel = opened;
        channel.onMessage((message) => {
          if (message?.type !== "description") return;
          const validLimit = Number.isFinite(message.maxAudioMs) && message.maxAudioMs > 0;
          const features =
            Array.isArray(message.features) && message.features.every((feature) => typeof feature === "string") ? message.features : [];
          finish({
            maxAudioMs: validLimit ? message.maxAudioMs : fallback.maxAudioMs,
            features,
            live: validLimit && Array.isArray(message.features) && message.features.includes("live"),
          });
        });
        channel.onClose(() => finish());
      })
      .catch(() => finish());
  }).finally(() => voiceCapture.describing.delete(provider.provider));
  voiceCapture.describing.set(provider.provider, pending);
  return pending;
}
async function refreshVoiceProviders() {
  await prefsRestored; // the saved provider, not the first one found, after a restart
  try {
    const list = await persephone.services.list("speech.transcribe");
    voiceProviders = Array.isArray(list) ? list.filter((item) => item?.provider && item.version === 1) : [];
    const saved = prefs.read("voice-provider", "");
    voiceCapture.selected = voiceProviders.some((item) => item.provider === saved) ? saved : voiceProviders[0]?.provider || "";
    prefs.write("voice-provider", voiceCapture.selected);
    for (const provider of voiceProviders) if (!voiceCapture.descriptions.has(provider.provider)) void describeVoiceProvider(provider);
  } catch {
    voiceProviders = [];
    voiceCapture.selected = "";
  }
  renderVoice();
  updateControls();
}
attachChoices($("#voice-provider"), t("voice.providerChoice"), async () => {
  await refreshVoiceProviders();
  return {
    value: voiceCapture.selected,
    choices: voiceProviders.map(({ provider, title }) => ({
      value: provider,
      label: title,
      run: () => {
        voiceCapture.selected = provider;
        prefs.write("voice-provider", provider);
        renderVoice();
      },
    })),
  };
});
function queueVoiceSamples(request, data) {
  if (!data?.byteLength || !request.channel || request.closed) return;
  if (request.queuedCount >= 32) {
    failVoice(request, new Error(t("wake.message.backpressure")));
    return;
  }
  request.queuedCount++;
  request.queued = request.queued
    .then(async () => {
      if (!request.channel || request.closed || request.cancelled || request.finished) return;
      if (!request.channel.writable) await request.channel.whenWritable();
      if (!request.channel || request.closed || request.cancelled || request.finished) return;
      request.channel.send({ type: "audio", data });
    })
    .finally(() => {
      request.queuedCount = Math.max(0, request.queuedCount - 1);
    });
  request.queued.catch((error) => failVoice(request, error));
}
function consumeVoiceSamples(request, data) {
  if (request.ended || voiceCapture.request !== request || !(data instanceof ArrayBuffer) || !data.byteLength || data.byteLength % 2)
    return;
  const acceptedBytes = Math.max(0, Math.min(data.byteLength, (request.sampleLimit - request.sampleCount) * 2));
  const accepted = acceptedBytes === data.byteLength ? data : data.slice(0, acceptedBytes);
  if (request.live) {
    const view = new DataView(accepted);
    const samples = new Float32Array(accepted.byteLength / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
    recordVoiceLevels(request, samples);
  }
  request.sampleCount += accepted.byteLength / 2;
  if (accepted.byteLength) queueVoiceSamples(request, accepted);
  if (!request.live && (acceptedBytes < data.byteLength || request.sampleCount >= request.sampleLimit)) {
    setViewError(request.view, t("voice.limit"));
    void stopVoiceRecording();
  }
}
function recordVoiceLevels(request, samples) {
  for (const sample of samples) {
    request.rmsSumSquares += sample * sample;
    request.rmsCount++;
    if (request.rmsCount < VOICE_RMS_WINDOW_SAMPLES) continue;
    const endSample = request.rmsWindowStart + request.rmsCount;
    request.levels.push({
      startMs: request.rmsWindowStart / 16,
      endMs: endSample / 16,
      value: Math.sqrt(request.rmsSumSquares / request.rmsCount),
    });
    request.currentRms = request.levels[request.levels.length - 1].value;
    request.rmsWindowStart = endSample;
    request.rmsCount = 0;
    request.rmsSumSquares = 0;
    const cutoff = endSample / 16 - VOICE_LEVEL_RETENTION_MS;
    while (request.levels.length && request.levels[0].endMs < cutoff) request.levels.shift();
  }
}
function updateVoiceSpeechBaseline(request, startMs, endMs) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs < startMs) return;
  const overlapping = request.levels.filter((level) => level.startMs < endMs && level.endMs > startMs);
  if (!overlapping.length) return;
  request.speechLevels.push(...overlapping.map((level) => level.value));
  const sorted = request.speechLevels.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  request.threshold = Math.max(VOICE_THRESHOLD_FLOOR, VOICE_THRESHOLD_FACTOR * median);
}
function checkVoiceAutoStop(request) {
  if (voiceCapture.request !== request || request.phase !== "recording") return;
  if (
    !request.live ||
    voiceAutoStopSilenceMs <= 0 ||
    !request.segmentCount ||
    request.draftUtterances.size ||
    !Number.isFinite(request.threshold) ||
    !Number.isFinite(request.currentRms) ||
    request.currentRms >= request.threshold
  ) {
    request.quietSince = 0;
    return;
  }
  if (!request.quietSince) request.quietSince = Date.now();
  else if (Date.now() - request.quietSince >= voiceAutoStopSilenceMs) void stopVoiceRecording();
}
function releaseVoice(request) {
  clearInterval(request.timer);
  try {
    request.capture?.close();
  } catch {
    /* already closed */
  }
  request.audioQueue?.splice(0);
}
function finishVoice(request) {
  if (request.finished) return;
  request.finished = true;
  request.ended = true;
  releaseVoice(request);
  if (voiceCapture.request === request) voiceCapture.request = null;
  renderVoice();
  updateControls();
}
function failVoice(request, error) {
  if (request.finished) return;
  if (!request.cancelled) setViewError(request.view, t("voice.providerError", { message: error?.message || t("error") }));
  if (!request.endSent && !request.closed) {
    try {
      request.channel?.send({ type: "cancel" });
    } catch {
      /* channel may be closed */
    }
  }
  request.closed = true;
  finishVoice(request);
}
function watchVoiceChannel(request) {
  request.channel.onMessage((message) => {
    if (request.cancelled || request.finished) return;
    if (message.type === "status") {
      if (message.state === "transcribing") {
        request.phase = "stopping";
        renderVoice();
      }
    } else if (message.type === "segment") {
      if (Number.isSafeInteger(message.utterance) && message.utterance >= 0) request.draftUtterances.delete(message.utterance);
      if (request.live) {
        request.segmentCount++;
        updateVoiceSpeechBaseline(request, message.startMs, message.endMs);
      }
      if (typeof message.text !== "string" || !message.text.trim()) return;
      request.insertedSegments = true;
      if (views.has(request.view)) insertVoiceText(request, message.text);
    } else if (message.type === "draft") {
      if (request.live && Number.isSafeInteger(message.utterance) && message.utterance >= 0) {
        request.draftUtterances.add(message.utterance);
        request.quietSince = 0;
      }
    } else if (message.type === "result") {
      request.closed = true;
      if (!request.insertedSegments && views.has(request.view)) insertVoiceText(request, message.text || "");
      finishVoice(request);
    } else if (message.type === "error") {
      request.closed = true;
      if (message.code === "not-ready") setViewError(request.view, t("voice.notReady", { message: message.message || "" }));
      else if (message.code !== "cancelled")
        setViewError(request.view, t("voice.providerError", { message: message.message || message.code || t("error") }));
      finishVoice(request);
    }
  });
  request.channel.onClose((reason) => {
    request.closed = true;
    if (!request.finished) {
      if (!request.cancelled) setViewError(request.view, reason?.message || t("voice.closeError"));
      finishVoice(request);
    }
  });
}
function startVoiceRecording() {
  if (voiceCapture.request) {
    if (voiceCapture.request.phase === "recording") void stopVoiceRecording();
    return;
  }
  const view = current;
  if (!voiceProviders.length || !view || view.readOnlyParticipant) return;
  const provider = voiceProviders.find((item) => item.provider === voiceCapture.selected) || voiceProviders[0],
    value = promptText();
  const request = {
    view,
    provider,
    phase: "starting",
    promptSnapshot: value,
    lastPromptValue: value,
    caret: caretOffset(),
    channel: null,
    capture: null,
    ended: false,
    finished: false,
    cancelled: false,
    closed: false,
    insertedSegments: false,
    queued: Promise.resolve(),
    queuedCount: 0,
    audioQueue: [],
    sampleCount: 0,
    sampleLimit: Math.max(1, Math.floor(((voiceCapture.descriptions.get(provider.provider)?.maxAudioMs || 300000) - 1000) * 16)),
    rmsWindowStart: 0,
    rmsCount: 0,
    rmsSumSquares: 0,
    levels: [],
    speechLevels: [],
    currentRms: NaN,
    threshold: NaN,
    segmentCount: 0,
    draftUtterances: new Set(),
    quietSince: 0,
    startedAt: Date.now(),
  };
  voiceCapture.request = request;
  renderVoice();
  updateControls();
  let microphone, providerList, descriptionOutcome;
  try {
    microphone = async () => {
      const audio = await persephone.getCapability("audio", { version: 1 });
      if (!audio) throw new Error(t("wake.audioUnavailable"));
      const devices = await audio.devices();
      const saved = prefs.read("wake-device", "");
      const deviceId = saved && devices.some((device) => device.deviceId === saved) ? saved : "";
      if (saved && !deviceId) setViewError(view, t("wake.missingDevice", { id: saved }));
      let capture;
      try {
        capture = await audio.capture({ source: "microphone", echoCancel: true, ...(deviceId ? { deviceId } : {}) });
      } catch (error) {
        if (!deviceId) throw error;
        setViewError(view, t("wake.missingDevice", { id: saved }));
        capture = await audio.capture({ source: "microphone", echoCancel: true });
      }
      request.capture = capture;
      capture.onMessage((message) => {
        if (request.finished || request.cancelled) return;
        if (
          message?.type !== "chunk" ||
          message.sampleRate !== 16000 ||
          !(message.data instanceof ArrayBuffer) ||
          message.data.byteLength % 2
        )
          return failVoice(request, new Error(t("wake.message.invalidAudio")));
        if (!request.channel) {
          if (request.audioQueue.length >= 16) return failVoice(request, new Error(t("wake.message.backpressure")));
          request.audioQueue.push(message.data.slice(0));
        } else consumeVoiceSamples(request, message.data);
      });
      capture.onClose((reason) => {
        if (!request.finished && !request.cancelled) failVoice(request, new Error(reason?.message || t("wake.message.listenerClosed")));
      });
      return capture;
    };
    providerList = persephone.services.list("speech.transcribe");
    descriptionOutcome = describeVoiceProvider(provider);
  } catch (error) {
    setViewError(view, t("voice.captureError", { message: error.message || t("error") }));
    finishVoice(request);
    return;
  }
  void (async () => {
    try {
      const [capture, providers, description] = await Promise.all([microphone, providerList, descriptionOutcome]);
      request.capture = capture;
      if (request.finished || request.cancelled) {
        capture.close();
        try {
          request.channel?.send({ type: "cancel" });
        } catch {
          /* closed */
        }
        return;
      }
      if (!providers.some((item) => item.provider === provider.provider && item.version === 1)) throw new Error(t("voice.noProvider"));
      if (request.finished || request.cancelled) {
        try {
          request.channel?.send({ type: "cancel" });
        } catch {
          /* closed */
        }
        finishVoice(request);
        return;
      }
      request.live = Boolean(description?.live);
      request.sampleLimit = request.live ? Infinity : Math.max(1, Math.floor(((description?.maxAudioMs || 300000) - 1000) * 16));
      request.channel = await persephone.services.connect(
        "speech.transcribe",
        { provider: provider.provider, version: 1 },
        {
          type: "transcribe",
          format: { encoding: "pcm-s16le", sampleRate: 16000, channels: 1 },
          prompt: "Claude, Codex, Persephone",
          ...(description?.live ? { live: true } : {}),
        },
      );
      watchVoiceChannel(request);
      if (request.finished || request.cancelled) {
        try {
          request.channel.send({ type: "cancel" });
        } catch {
          /* closed */
        }
        finishVoice(request);
        return;
      }
      for (const data of request.audioQueue.splice(0)) consumeVoiceSamples(request, data);
      if (request.finished || request.cancelled) return;
      request.phase = "recording";
      request.startedAt = Date.now();
      renderVoice();
      request.timer = setInterval(() => {
        if (voiceCapture.request === request && request.phase === "recording") {
          checkVoiceAutoStop(request);
          if (request.phase === "recording") renderVoice();
        }
      }, VOICE_LEVEL_CHECK_MS);
      if (request.stopRequested) void stopVoiceRecording();
    } catch (error) {
      request.capture?.close();
      try {
        request.channel?.send({ type: "cancel" });
      } catch {
        /* closed */
      }
      if (request.cancelled) {
        finishVoice(request);
        return;
      }
      if (error?.name === "NotAllowedError" || error?.name === "NotFoundError" || error?.name === "SecurityError")
        setViewError(view, `${t("voice.permission")} ${error.message || ""}`);
      else setViewError(view, t("voice.captureError", { message: error.message || t("error") }));
      finishVoice(request);
    }
  })();
}
export const selectedVoiceProvider = () => voiceCapture.selected;
/** Another chat is shown: what was said so far still goes to the one it was said in. */
export function stopVoiceOf(view) {
  if (voiceCapture.request?.view === view) void stopVoiceRecording();
}
/** The chat is gone, and with it what was said. */
export function cancelVoiceOf(view) {
  if (voiceCapture.request?.view === view) voiceCapture.request.discard = true;
}
async function stopVoiceRecording() {
  const request = voiceCapture.request;
  if (!request) return;
  if (request.phase === "starting") {
    request.stopRequested = true;
    return;
  }
  if (request.phase !== "recording") return;
  request.phase = "stopping";
  request.ended = true;
  clearInterval(request.timer);
  releaseVoice(request);
  renderVoice();
  try {
    await request.queued;
    if (!request.closed && !request.finished) {
      if (!request.channel.writable) await request.channel.whenWritable();
      if (!request.closed && !request.finished) {
        request.channel.send({ type: "end" });
        request.endSent = true;
      }
    }
  } catch (error) {
    failVoice(request, error);
  }
}
function cancelVoiceRecording(force = false) {
  const request = voiceCapture.request;
  if (!request || (!force && request.phase !== "recording" && request.phase !== "starting")) return false;
  request.cancelled = true;
  request.ended = true;
  clearInterval(request.timer);
  if (!request.endSent) {
    try {
      request.channel?.send({ type: "cancel" });
    } catch {
      /* channel may have closed */
    }
  }
  finishVoice(request);
  return true;
}
// The caret stays in the message box, where the text will be written.
$("#voice").addEventListener("mousedown", (event) => event.preventDefault());
$("#voice").addEventListener("click", () => {
  if (voiceCapture.request?.phase === "recording") void stopVoiceRecording();
  else startVoiceRecording();
});
window.addEventListener("focus", () => {
  void refreshVoiceProviders();
});
// Hiding the board (a closed right-pinned popover, another tab) keeps recording: the user may look
// at another page while still speaking. Only the stop button, Escape or the silence timeout end it.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refreshVoiceProviders();
});
const teardownVoiceTyping = () => {
  try {
    voiceTypingOff?.();
  } catch {
    /* already disconnected */
  }
  voiceTypingOff = null;
};
window.addEventListener("pagehide", () => {
  teardownVoiceTyping();
  cancelVoiceRecording(true);
});
window.addEventListener("beforeunload", () => {
  teardownVoiceTyping();
  cancelVoiceRecording(true);
});
persephone.page.onVisibilityChange((visible) => {
  if (visible) void refreshVoiceProviders();
});
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && cancelVoiceRecording()) {
    event.preventDefault();
    event.stopPropagation();
  }
});
void refreshVoiceProviders();
if (typeof persephone.voiceTyping?.onAutoStopSilenceChange === "function") {
  try {
    voiceTypingOff = persephone.voiceTyping.onAutoStopSilenceChange((value) => {
      voiceAutoStopSilenceMs = Number.isFinite(value) && Number.isInteger(value) && value >= 0 ? value : 0;
      if (voiceCapture.request) voiceCapture.request.quietSince = 0;
    });
  } catch {
    voiceAutoStopSilenceMs = 0;
  }
}

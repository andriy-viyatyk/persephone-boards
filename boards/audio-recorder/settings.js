window.AudioRecorderSettings = class AudioRecorderSettings {
  constructor() { this.key = "audio-recorder.settings.v1"; }
  load() {
    try {
      const saved = JSON.parse(localStorage.getItem(this.key) || "{}");
      return {
        source: ["microphone", "computer", "both"].includes(saved.source) ? saved.source : "microphone",
        deviceId: typeof saved.deviceId === "string" ? saved.deviceId : "",
        microphoneVolume: this.volume(saved.microphoneVolume),
        computerVolume: this.volume(saved.computerVolume),
        maximize: this.maximize(saved.maximize),
        quality: ["voice", "standard", "high"].includes(saved.quality) ? saved.quality : "standard"
      };
    } catch { return { source: "microphone", deviceId: "", microphoneVolume: 1, computerVolume: 1, maximize: this.maximize(), quality: "standard" }; }
  }
  /** Per source: Windows records computer audio at Persephone's own mixer volume, so it is often too quiet; a microphone would gain noise. */
  maximize(value) {
    const result = { microphone: false, computer: true, both: true };
    for (const source of Object.keys(result)) if (typeof value?.[source] === "boolean") result[source] = value[source];
    return result;
  }
  volume(value) { return Number.isFinite(value) ? Math.max(0, Math.min(2, value)) : 1; }
  save(value) {
    try { localStorage.setItem(this.key, JSON.stringify(value)); } catch { /* Settings are optional. */ }
  }
};

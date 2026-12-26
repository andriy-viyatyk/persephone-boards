window.AudioRecorderSettings = class AudioRecorderSettings {
  constructor() { this.key = "audio-recorder.settings.v1"; }
  load() {
    try {
      const saved = JSON.parse(localStorage.getItem(this.key) || "{}");
      return {
        source: ["microphone", "computer", "both"].includes(saved.source) ? saved.source : "microphone",
        deviceId: typeof saved.deviceId === "string" ? saved.deviceId : "",
        microphoneVolume: this.volume(saved.microphoneVolume),
        computerVolume: this.volume(saved.computerVolume)
      };
    } catch { return { source: "microphone", deviceId: "", microphoneVolume: 1, computerVolume: 1 }; }
  }
  volume(value) { return Number.isFinite(value) ? Math.max(0, Math.min(2, value)) : 1; }
  save(value) {
    try { localStorage.setItem(this.key, JSON.stringify(value)); } catch { /* Settings are optional. */ }
  }
};

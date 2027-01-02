// Audio Recorder: records the microphone, the computer's sound or both, crops it and saves it as MP3.
//
//   src/recorder.js   what is captured, kept, played and saved     src/waveform.js   the picture, and the handles of the kept part
//   src/page.js       what is seen, with persephone-ui-kit         src/settings.js, src/time.js, src/i18n.js
// The scripts beside this file are the engine, without a page of their own. index.html loads them before this one.
//
// CLAUDE.md says why things are as they are.

import { translatePage } from "./src/i18n.js";

translatePage();

// After that, because it makes components of the kit, which take their texts at once.
const { Recorder } = await import("./src/recorder.js");
const { loadSettings } = await import("./src/settings.js");

// For agents and debugging: the state and the engine, e.g. audioRecorder.engine.read(startFrame, count).
window.audioRecorder = new Recorder(await loadSettings());
await window.audioRecorder.start();

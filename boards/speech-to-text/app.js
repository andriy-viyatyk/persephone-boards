// Speech to Text: what is installed, a microphone test, and the audio that the service has heard.
//
//   src/service.js    a channel to the service that comes back      src/recorder.js     microphone → service → text, without a page
//   src/assets.js     engine, models, graphics device, licenses     src/test.js         the panel of the microphone test
//   src/tap.js        audio of one request, and playing it          src/debug.js        its panel; src/spectrum.js: its pictures
//   src/format.js, src/i18n.js
//
// The transcription itself is in scripts/service.mjs, which has no page. CLAUDE.md says why things are as they are.

import { translatePage } from "./src/i18n.js";

translatePage();

// After that, because they make components of the kit, which take their texts at once.
const { fillIcons, startTooltips } = await import("./lib/ui-kit/core.js");
const { showAssets } = await import("./src/assets.js");
const { showTest } = await import("./src/test.js");
const { showDebug } = await import("./src/debug.js");
const { Recorder } = await import("./src/recorder.js");
const { Tap } = await import("./src/tap.js");

fillIcons();
startTooltips();

const recorder = new Recorder();
const tap = new Tap();

const debug = showDebug(tap, { canPlay: () => !recorder.isActive });
const test = showTest(recorder, { onInstall: () => assets.install() });
const assets = showAssets({ onChange: (state) => test.showSetup(state) });

// The test shows its own audio in the debug panel: the page already holds what it sends, so the service isn't asked.
recorder.onStart = () => tap.beginLocal();
recorder.onAudio = (data) => tap.push(data);
recorder.onEnd = () => tap.endLocal();
recorder.onPhase = () => {
    test.show();
    debug.show();
};

// For agents and debugging.
window.speechToText = { recorder, tap };

await assets.connect();
await test.start();
await tap.connect();

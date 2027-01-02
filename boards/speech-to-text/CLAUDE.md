# Speech to Text board

This board provides the reserved `speech.transcribe` v1 service and a local microphone test page. Audio is sent only to a loopback whisper.cpp server.

## Layout

The page is made with persephone-ui-kit. Each module in `src/` has one job:

| File | Role |
|---|---|
| `index.html` / `style.css` | The page, and the look of what the kit has no component for. |
| `app.js` | Translates the page, then makes the parts and connects them. `window.speechToText` has the recorder and the tap, for tests and agents. |
| `src/assets.js` | The left panel: engine, models, graphics device, the dialog with the licenses. It shows the snapshots of the service. |
| `src/recorder.js` | The microphone test without its page: microphone (`audio@1`, default host processing) → service → text. |
| `src/test.js` | The panel of the test. |
| `src/tap.js` | Audio of one request, in memory, and playing it. |
| `src/debug.js` / `src/spectrum.js` | The Audio debug panel, and its two pictures. |
| `src/service.js` | A channel to the service that opens again after the service has ended. |
| `src/format.js`, `src/i18n.js` | Numbers as text; texts. Keys `kit.…` in `lang/` replace texts of the kit. |
| `lib/ui-kit/` | A copy of the kit's core. Never change a file in it; `VERSION.txt` has the address of its documentation. |

- `scripts/service.mjs` owns the service channels, FIFO transcription queue, whisper-server lifecycle, persistent downloads, verification, management snapshots, and the explicit same-board debug tap.
- `scripts/whisper-languages.mjs` maps whisper.cpp v1.9.5 language names to ISO codes.
- Runtime and model files live under `%LOCALAPPDATA%\Persephone\board-data\speech-to-text`, never in the board folder or `persephone.storage`.
- `board-manifest.json` declares service and microphone permissions, exact interface version, settings, and English messages.

## Run and check

Open the board in Persephone. Install the runtime and a model at the left, select a microphone, then record and stop to transcribe. Reload edited files with `pages[pageId].editor.reload()`; inspect `ui.log` for service and page errors.

## Gotchas

- Cross-board opens are authorized from `info.interface`, never `info.page.boardId`. The exact `speech.transcribe` v1 interface and caller policy are checked before request details are read.
- The board page uses only local scripts and styles. Downloads happen in the Node service; `network: false` stays declared.
- Whisper returns a full language name. Language probabilities stay disabled to avoid a second encoder pass; a detection outside the allowed languages is corrected by forced re-runs ranked by token-weighted `avg_logprob` (see `infer` in `scripts/service.mjs`).
- The service reads every setting once at startup (`settingsReady`); `onChange` reports only later edits.
- `whisper-server` is always started with an explicit `-dev N`. Its own default is device 0, and on switchable graphics the Vulkan backend enumerates the **integrated** GPU first — measured on `large-v3-turbo-q5_0`, 35 s of audio took 6.21 s on an Intel Iris Xe against 2.17 s on a GTX 1650, so the default silently picked the card that is roughly three times slower. Build the engine key with `engineFingerprint()` rather than inline interpolation, so every call site restarts the server when the model, `use-gpu` **or** the device changes; keep the model file first in it, because `stopEngine` and the asset watcher recover the name with `split(":")[0]`.
- The device is `persephone.storage` (`GPU_DEVICE_KEY`), beside the active model — **not** a manifest setting. A manifest setting renders as a bare number box on the Settings page, and a device index is meaningless without the card's name next to it. The names exist only after `whisper-server` has run, so the parsed list is cached under `GPU_DEVICES_KEY` and the page can show a real picker on the next start; with one known device the page shows only its name, and before the first start `gpu.hint`. The child's stderr is piped and drained for its whole life to parse the opening `ggml_vulkan:` lines — it was `"ignore"` before, and an unread pipe eventually blocks the writer. Log the list with `console.warn`: only warn and error reach the board log, so `console.log` would make the numbers undiscoverable.
- Models and runtime are downloaded only after an explicit click. The active model is stored only in `persephone.storage`. When it isn't there, because another one was downloaded or it was removed, `useInstalledModel()` takes the best one that is.
- The test recorder and provider callers use the shared audio-window microphone service. Omit `processing` to follow the user's Microphone Audio setting; the capability does not report whether cleaning ran or fell back.
- The size of every download comes from the service (`sizes` in the snapshot), so that the page has no second list that gets old.
- The test of a recording stops at five minutes and transcribes what is there, because the service refuses more. Live typing has no limit.
- The page's own test always feeds the Audio debug panel (`tap.beginLocal`), without the service, and doesn't open it.
- The two pictures show the whole recording over the whole width, so that a click on them is a moment of it. A canvas takes only calculated colours, and those made with `color-mix` can only be read from a canvas: `readColors` in `src/spectrum.js`.
- To test without a microphone, replace `speechToText.recorder.audio` by an object with `devices()` and `capture()` that gives invented 16 kHz PCM.
- The Audio debug panel explicitly arms one streamed request or attaches to one active request, including trusted clients. It captures at most 60 seconds of accepted 16 kHz mono s16le PCM in page memory. Source, device, and processing are unknown without caller metadata. It creates no files and never logs or persists samples; disconnects and overflow mark recordings incomplete.

For the bridge API, see the canonical `persephone://guides/boards` reference and `assets/guides/agents/speech-transcribe.md` for the provider contract.

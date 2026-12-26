# Audio Recorder — board notes

A self-contained Persephone board for recording the microphone, computer audio, or both; reviewing
the waveform; cropping its ends; and saving the kept range as MP3.

## Capture and storage

- The manifest consumes Persephone's `audio@1` capability with `quality: "full"`. Capture chunks
  are 48 kHz stereo interleaved s16le. `recorder.js` opens channels and passes timestamped chunks
  into `mixer.js`; source timestamps are comparable only within one `epoch`.
- `mixer.js` lines up the two sources, inserts silence for real gaps, drops overlaps and late
  samples, applies live source gain, and soft-limits the mixed result. A single source is copied
  untouched: gain and the limiter exist only for Both.
- An open channel does not mean sound: a device can take about a second to start, or fail. Until the
  first mixed block arrives the page shows "Starting…", blocks wait in memory, and the previous
  recording stays in storage; a failed start puts it back.
- Stop keeps capturing for `stopTailMs`, so audio still in the pipeline is not cut off.
- Boards cannot use `getDisplayMedia` for computer audio on purpose: see Persephone US-2437.
- `engine-worker.js` is the only owner of the recording. Its classic worker uses OPFS
  `FileSystemSyncAccessHandle` for `recording.pcm` and `recording.json`, flushing about once per
  second. PCM is headerless 48 kHz stereo s16le. Peaks are calculated as samples arrive and
  rescanned from PCM when restoring.
- The board does not mark the page modified. An unsaved recording persists through a close or
  crash; starting over and deleting both ask in the board's dialog.
- A page-wide `navigator.locks` lock prevents a second Persephone window from opening the same
  storage at once. If it is held, the board offers Retry.

## Playback and export

- **Maximize volume** (`gain()` in `recorder.js`): one factor that puts the loudest point of the kept part at -1 dB (at most
  +24 dB, never lower than the recording). Playback, waveform and MP3 share it; the stored samples are never changed. It is
  always on, for every source, and has no control: the user wants a simple board. Reason: Windows applies Persephone's
  Volume mixer level to the computer audio it records, so with the app at 65% a recording is 3.8 dB quieter than the
  original (measured, flat at all frequencies).
- `player.js` reads 0.5 second PCM blocks from the worker into a 48 kHz `AudioContext`, scheduling
  about 1.5 seconds ahead. Seeking and crop edits stop all scheduled sources before rescheduling.
- MP3 work stays in the worker. It loads the vendored `WasmMediaEncoder` and `mp3.wasm`, reads the
  crop in one-second blocks, and yields every few blocks so progress, playback reads, and Cancel can
  run. The MP3 is always stereo 320 kbps (`mp3Bitrate`).
- A recording becomes saved only after `writeFile()` succeeds. Changing the crop marks it unsaved.

## Key files

| File | Role |
|---|---|
| `index.html` / `app.css` | Fixed recorder frame, accessible controls, dialogs, and themed layout. |
| `app.js` | Creates and starts the controller. |
| `recorder.js` | UI wiring, capture lifecycle, device list, crop, confirmation, and MP3 save. |
| `mixer.js` | Pure timestamp alignment, gain, clipping protection, and block output. |
| `engine-client.js` / `engine-worker.js` | Worker request interface and OPFS/peak/MP3 engine. |
| `waveform.js` / `player.js` | Canvas waveform and cropped block playback. |
| `settings.js` / `i18n.js` / `constants.js` | Local preferences, message lookup, and documented tuning values. |
| `lang/*.json` | English messages; the 17 other files are translations with the same keys. |
| `lib/` | Vendored wasm-media-encoders 0.7.0 and MP3 WASM, with license and version files. |

## Development notes

- Keep `board-base.css` and every file under `lib/` unchanged. No scripts directory, CDN, or
  network access is needed.
- For a code edit, syntax-check each JavaScript file with `node --check`, then open the board in
  Persephone and inspect `ui.log` and the rendered screen. Verify microphone, computer and Both;
  stop/error/pagehide channel closure; crash recovery; both crop handles; playback seeking; and MP3
  output in Audio Player. `window.audioRecorder` exposes the controller for such checks, e.g.
  `audioRecorder.engine.read(startFrame, count)` returns the exact samples. Computer audio is only available on supported Windows and Linux hosts.
- `screenshot.png` shows a synthetic recording, so it contains no real audio, file or device names.

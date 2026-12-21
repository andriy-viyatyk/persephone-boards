# BT-131: Audio Recorder board

## Status

**Status:** Done
**Started:** 2026-12-21
**Completed:** 2026-12-22
**Priority:** Medium
**Board id:** `audio-recorder`
**Depends on:** Persephone US-2437 (full-quality capture in `audio@1`), app 5.0.26

## Goal

Record the microphone, the computer's sound, or both; listen to the recording, crop its ends, and
save it as an MP3.

## Background

- Capture: `audio@1` `capture` with `quality: "full"` (48 kHz stereo, no filters, silence kept). Persephone's
  `assets/guides/agents/audio.md` is the contract. US-2437 explains why a board cannot capture computer
  audio by itself. Both sources use this path so that they share one clock and can be mixed.
- Precedents: `boards/speech-to-text/app.js` (audio channel use), `boards/audio-player/` (player UI, i18n).
- MP3: vendor `wasm-media-encoders` 0.7.0 (MIT wrapper around LAME, which is LGPL; 130 KB `mp3.wasm`).
  Chromium has no MP3 encoder. Fallback: `@breezystack/lamejs` 1.2.7 (LGPL-3.0, plain JavaScript).
- Long recordings do not fit in memory (about 690 MB per hour), so samples go to the browser's
  origin-private file storage. In a `board://` probe page 50 MB took under 0.2 s to write.

## User interface

One screen, following the `business-app-ux` skill:

1. **Toolbar:** source (Microphone / Computer / Both), microphone picker, Record / Stop, elapsed time, a level
   meter per source. For Both: a volume slider per source and a "use headphones" hint, because the microphone
   also picks up sound from speakers.
2. **Waveform** of the whole recording with a draggable handle at each end; the cropped parts are dimmed.
   Start and end times can also be typed. Cropping only sets the range: nothing is cut until saving, so it can
   always be undone.
3. **Playback:** Play / Pause (Space), click to seek, plays only the kept range.
4. **Save as MP3:** quality (Voice: mono 96 kbps / Standard: 192 kbps / High: 320 kbps; default Standard) and a
   save dialog with the name `Recording YYYY-MM-DD HH-mm.mp3`; progress while encoding.

An unsaved recording stays in storage and comes back when the board is reopened, also after a crash. Starting a
new recording over an unsaved one asks first. The page therefore needs no unsaved-changes prompt on close.

## Implementation Plan

- [x] Scaffold with `boards.createBoard("audio-recorder", …/boards)`.
- [x] `board-manifest.json`: `uses` `audio@1`; permissions `microphone`, `computerAudio`,
      `fileSystem: "board"` (files picked in the save dialog), everything else off; `singleInstance`;
      `minAppVersion` 5.0.26, `minBridgeVersion` 1.78.0.
- [x] `recorder.js`: open the channels, place chunks by `timeMs`, fill gaps with silence, stop and keep the
      recording if a channel closes.
- [x] `mixer.js`: align both sources by `timeMs` (same `epoch`), apply volumes, limit peaks. A source more than
      1 s behind counts as silence.
- [x] `recording-store.js`: sample file plus metadata in origin-private storage; restore and delete.
- [x] `waveform.js`: peaks computed while recording, canvas drawing in theme colors, crop handles.
- [x] `player.js`: play the range from storage in short scheduled blocks, so length does not matter.
- [x] `mp3-worker.js` + `lib/`: encode in a worker in blocks; `VERSION.txt` and both license texts.
- [x] Group the tuning constants in one commented block.
- [x] `lang/en.json` + the 17 other languages, `icon.svg`, `screenshot.png`, `WHATS-NEW.md`, `CLAUDE.md`.

## Concerns / Open Questions

- Encoder speed, measured in the board: about 31 times real time (20 minutes in 35-38 s).
- The board's address is derived from its folder, so a recording is found again after a restart. Moving or
  renaming the board folder loses it.
- Moving the board's page to another window reloads it: recording stops and what was recorded is kept.
- Computer audio includes everything that plays, also Persephone itself and notifications.
- Not in the first version: cutting out a middle part, pause and resume, other formats, per-app capture.

## Acceptance Criteria

- [x] Microphone, computer and Both each record; music sounds like the original and is stereo.
- [ ] After a 30-minute Both recording the two sources are still in sync.
- [x] A silent stretch in computer audio keeps its length.
- [x] Cropping changes playback and the saved file, and can be undone before saving.
- [x] The MP3 plays in Audio Player and in Windows, with the right duration.
- [x] Closing the board during or after a recording loses nothing.
- [x] `ui.log` is clean (no CSP violations); fully offline.

## Notes

- Built and tested live 2026-12-22. Inaudible tones (17 kHz left, 19 kHz right) recorded under music: exact length,
  no phase jump (no lost samples), each on its own channel, for Computer and for Both.
- Recording continues at full pace on an inactive tab; a reload while recording keeps everything.
- Not verified: a long Both recording, Linux.
- **Volume mixer finding (2026-12-22, user: "bass is not as loud as the original"):** Windows applies Persephone's own
  Volume mixer level to the loopback audio it records. Measured with 13 tones, 32 Hz - 16 kHz: flat at every
  frequency, no channel leak, but -3.8 dB with Persephone at 65%; exactly 0 dB from a copy of the app at 100%.
  Playing the recording in Persephone lowers it again (-7.6 dB in total), which makes bass sound weaker.
  Answer: the **Maximize volume** option (user request, 2026-12-22), on by default for Computer and Both.

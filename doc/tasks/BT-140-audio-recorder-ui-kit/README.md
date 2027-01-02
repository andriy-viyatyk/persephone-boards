# BT-140: Audio Recorder — rebuilt with persephone-ui-kit

**Board:** `audio-recorder` 2.0.0

## Goal

The board gets the look and the components of persephone-ui-kit, as the fourth of the boards that move one after the other.

## What changes

- New page: `index.html`, `app.js`, `style.css` and the modules in `src/`; `lib/ui-kit/` (kit commit ff21944, core) replaces `board-base.css`.
  `recorder.js`, which did everything, is now `src/recorder.js` (state and actions) and `src/page.js` (what is seen).
- The engine isn't changed: `mixer.js`, `engine-client.js`, `engine-worker.js`, `player.js`, `constants.js`.
- Source, microphones, questions, messages and the MP3 progress are those of the kit. The waveform, the round buttons and the level meters stay the board's own.
- `"ownPanels": true`, version 2.0.0. `minAppVersion` and `minBridgeVersion` stay.
- Repaired on the way: the place of playback after a new recording, and the keys on a keyboard of another language. The choices are kept in
  `persephone.storage` now; before, they were lost with every restart of Persephone.

What the user gets: `WHATS-NEW.md` of the board. Why the page is as it is: its `CLAUDE.md`.

## Checked

In a separate Persephone profile, with invented sound in place of the devices: one source and both, volumes, choosing a microphone, a device that fails, one
that stays silent, one that is unplugged, a changed clock, the other window, cropping with mouse, keys and fields, seeking, playing, questions and Escape,
cancelling an MP3, reload, dark and light, 1120, 700, 560 and 420 px, Ukrainian.

## Open

- [x] UI tests of the board in Persephone: 2 passed, 0 skipped (one of them new)
- [x] Review by the user
- [ ] An unsaved recording is lost when Persephone itself is closed (old, found on 2027-01-02): OPFS of a board is in memory. To decide by the user.
- [ ] Not tried: real devices and hearing the result, VS Code

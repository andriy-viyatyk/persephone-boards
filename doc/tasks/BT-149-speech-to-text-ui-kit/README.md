# BT-149: Speech to Text — rebuilt with persephone-ui-kit

## Goal

The page of `speech-to-text` has the look of Persephone 5.0.28. The transcription service stays as it is, but for small repairs.

## What was done

- The page is modules in `src/` on the kit's core (commit ff21944, in `lib/ui-kit/`); what each does is in the board's `CLAUDE.md`. `app.css`, `board-base.css`, `audio-debug.js`, `i18n.js` and `icons/` are gone.
- Engine and models at the left, with one radio button for each model; the microphone test in the large panel; Audio debug in a panel that opens below; licenses in a dialog.
- New: one button for the first setup, a question before something is removed, progress and errors at the model, all labels translated.
- `scripts/service.mjs`: the snapshot has the size of every download, and `useInstalledModel()` takes an installed model when the chosen one isn't there.
- Repaired: a click in the spectrogram played a wrong place; the debug channel didn't come back after a restart of the service; a recording of five minutes was lost; the size of the engine; the message without a microphone.

## Checks

- [x] A separate Persephone: real download of engine and Base model, cancel, a failed download; synthetic speech instead of a microphone, with Base and Large v3 Turbo; record and live; five-minute limit
- [x] Errors: busy, removed and missing microphone, a service that ends while it records
- [x] Audio debug: own test, next request, running request, playing, seeking
- [x] Dark and light, 700 and 420 px, Ukrainian
- [x] The picker for the graphics device, with an invented second one
- [x] Persephone UI tests `published-boards/speech/speech-to-text`: 8 passed, 2 of them new
- Not tried: a real microphone, two real graphics devices, VS Code

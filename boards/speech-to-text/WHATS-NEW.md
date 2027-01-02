## 2.0.0
- New look, the same as in Persephone 5.0.28, rebuilt with persephone-ui-kit: engine and models at the left, the microphone test in the large panel, and **Audio debug** in a panel that opens below.
- The first setup is one button: it downloads the engine and the default model.
- A model is chosen in the list. When the chosen one isn't installed, or is removed, the board uses the best one that is.
- Removing the engine or a model asks first, because it has to be downloaded again.
- Progress and errors of a download stand at the model they belong to.
- **Audio debug** shows the whole recording over the whole width, so a click on the picture plays the right place. Before, this was wrong for nearly every length. A running request is taken by choosing it in the list.
- The microphone test fills **Audio debug** as before, but doesn't open it any more.
- A recording that reaches five minutes is transcribed; before, it was lost. Live typing in the test has no limit.
- The licenses are in a dialog.
- All labels are translated.
- Fixed: after the service had restarted, **Audio debug** stayed disconnected until the page was loaded again.
- Fixed: the size of the engine was wrong, and a missing microphone was announced as a microphone that isn't available any more.

## 1.5.1
- Store downloaded runtime and models in the profile-scoped board data folder.

## 1.5.0
- Use Persephone's shared microphone processing and add a temporary accepted-audio debug panel.

## 1.4.3
- Added a **Graphics device** picker under Engine and models. On a laptop with both an integrated and a discrete graphics card, transcription previously always ran on the integrated one, because that is the first device the graphics backend lists. Choosing the discrete card was about three times faster in testing.
- The picker appears once more than one device has been detected, which happens after the first transcription, and lists each card by name.

## 1.4.2
- Added agent-friendly WAV transcription and capability discovery.

## 1.4.1
- Live transcription keeps memory flat when one source stays silent, such as a quiet microphone in Transcript **Both** mode; before, the service kept all of that source's audio until the session ended.

## 1.4.0
- Added English translation requests to the `speech.transcribe` v1 service while preserving source-language detection and ordinary transcription.
- Added the optional Large v3 model (about 1.1 GB): the best translation to English, slower than the default Large v3 Turbo.

## 1.3.0
- Interface languages: Belarusian, Chinese (Simplified), Estonian, French, German, Hungarian, Italian, Japanese, Korean, Latvian, Lithuanian, Polish, Portuguese (Brazil), Romanian, Slovak, Spanish and Ukrainian.
- Redesigned the main screen with collapsible setup and license panels and a central live or record-then-type test control.
- Default language hints now follow Persephone's UI language, with English as a fallback.
- Languages can now be selected with a checkbox multi-select while retaining the `app,en` default.
- Live transcription runs for an hour or more: no five-minute limit, flat memory, and previews dropped first when the engine falls behind.
- Live language detection is fixed: Ukrainian heard as Russian no longer falls back to the first listed language, and every sentence re-checks the language.

## 1.2.0
- Live dictation now types words every second or so while you keep speaking, not only at pauses.

## 1.1.0
- Added whisper-runtime r2 with the streaming VAD helper.
- Added opt-in live segmentation with draft previews and committed utterances.

## 1.0.1
- The **Languages** setting now applies to every caller, including Persephone voice typing and Agent Chat. Short phrases detected as another language are transcribed again in one of the listed languages.
- Saved settings (GPU, idle unload, caller policy, vocabulary) now take effect after a restart instead of only after they are changed.

## 1.0.0
- Added local whisper.cpp transcription, verified downloads, and a microphone test recorder.

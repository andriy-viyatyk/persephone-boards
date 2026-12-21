# BT-130: Shortcut Viewer board for Windows shortcuts (.lnk)

## Status

**Status:** Done
**Priority:** Medium
**Board id:** `shortcut-viewer`
**Started:** 2026-12-21
**Completed:** 2026-12-21

## Goal

A read-only viewer for `.lnk` files, like Windows' Properties → Shortcut tab, that also shows the
rest of what the file records.

## Background

- Precedent: `boards/pe-viewer/` (simple custom editor, `fileMasks`, bytes from
  `persephone.readFile(path, { encoding: "binary" })`, offline JS parser, no permissions).
- Format: Microsoft [MS-SHLLINK] Shell Link Binary File Format. URI shell items (`0x61`) and the
  `0xBEEF0004` extension block are not in that spec; their layout was checked against real files.
- Electron's `shell.readShortcutLink` was not used: boards cannot call it without a new bridge API,
  it returns fewer fields, and it is Windows-only. The JS parser needs no app change.

## Implementation Plan

- [x] Scaffold with `boards.createBoard("shortcut-viewer", …/boards)`; drop the starter script.
- [x] `lnk-parser.js`: header, ID list (root, volume, file/folder with long names, network, URI),
      LinkInfo (volume, network share, Unicode offsets), string data, all extra-data blocks
      (environment, icon environment, console, console FE, Darwin, known folder, special folder,
      shim, tracker, property store, Vista ID list), partial results for damaged files.
- [x] `app.js` + `index.html`: one scrolling page of cards (see `boards/shortcut-viewer/CLAUDE.md`).
- [x] `lang/en.json`; `board-manifest.json` (`*.lnk`, priority 100, simple, no permissions,
      `minAppVersion` 5.0.25); `icon.svg`; `screenshot.png`; `WHATS-NEW.md`; board `CLAUDE.md`.
- [x] Translations: the 17 languages PE Viewer ships (written by Codex, checked for keys, placeholders and encoding).
- [x] Copy button on row hover instead of underlined click-to-copy text (user feedback: it looked like a link).
- [x] Release 1.0.0 (develop → main).

## Concerns / Open Questions

- `minAppVersion` is 5.0.25 (the latest released app), not the running 5.0.26 dev build: the board
  uses no bridge member newer than PE Viewer's, so 5.0.25 users can install it.
- No real file with a console data block was available; that card follows the spec unverified.
- Editing (like the Properties dialog) is deliberately out of scope: writing a binary file risks
  breaking a working shortcut. "Open file location" is a possible follow-up.

## Acceptance Criteria

- [x] Opening a `.lnk` in Persephone opens Shortcut Viewer by default.
- [x] Shows target, arguments, start in, shortcut key, run mode, comment, icon, run as administrator.
- [x] Advertised (MSI) shortcuts and shell objects (Control Panel) are described, not shown as
      wrong paths.
- [x] A non-shortcut file shows a clear error; a truncated one shows what could be read.
- [x] 415 shortcuts from the Start Menu, Recent and Desktop folders parse with no warnings.
- [x] `ui.log` is clean (no CSP violations); fully offline.

## Files Changed

| File | Change |
|------|--------|
| `boards/shortcut-viewer/board-manifest.json` | New — identity, `*.lnk` association |
| `boards/shortcut-viewer/lnk-parser.js` | New — MS-SHLLINK parser |
| `boards/shortcut-viewer/app.js` | New — load and render |
| `boards/shortcut-viewer/index.html` | New — shell and CSS |
| `boards/shortcut-viewer/lang/*.json` | New — UI messages |
| `boards/shortcut-viewer/icon.svg`, `screenshot.png`, `WHATS-NEW.md`, `CLAUDE.md` | New |

## Notes

- Shell item short names align to 2 bytes relative to the item, not the file; FAT times in shell
  items are UTC. Both bugs were found on real shortcuts during testing.
- Synthetic test shortcuts carry the machine name, MAC address and user SID (tracker and property
  store), so they stay out of the repo and out of the screenshot.

# Shortcut Viewer — board notes

A Persephone **simple custom-editor board**: a read-only viewer for Windows shortcuts (`.lnk`).
Persephone hands the board a file **path**; the board reads the bytes, parses the
[MS-SHLLINK] Shell Link format **entirely in offline JS**, and renders one scrolling page. It never
writes the file and never runs the shortcut's target.

> The generic board authoring reference (the `persephone.*` bridge, the `--p-*` theme contract,
> CSP rules, reload/test flow) lives in the app: `call` path `guides.agents.boards`. This file
> documents only what is specific to this board.

## Purpose

The manifest associates it with `fileMasks: ["*.lnk"]`, `editorKind: "simple"` and
`editorPriority: 100` (no built-in editor claims `.lnk`, so it opens by default). No permissions:
a simple board may read the file it was opened for. Opened plainly (no file) it shows an
empty-state message.

## How it works

1. `app.js` `load()` → `persephone.getFilePath()` → `persephone.readFile(path, { encoding: "binary" })`
   → `window.LnkParser.parse(bytes)` → `render(lnk)`. Toolbar **Reload** re-runs `load()`.
2. `lnk-parser.js` returns plain data only (numbers, strings, `Date`s, flag words), no display text,
   so all wording lives in `app.js` + `lang/*.json`. A file whose header size or CLSID is wrong throws
   `NOT_LNK` (shown as "not a Windows shortcut"). Everything after the 76-byte header runs inside
   `safe()`: a damaged or truncated part adds a line to `result.warnings` (the "Parts that could not
   be read" card) and the rest still renders.
3. Cards, top to bottom; a card with no data is omitted: identity (name, target, chips) · Shortcut
   (the Properties dialog's Shortcut tab) · Target details (header size/times/attributes, environment
   path, relative path, known/special folder) · Location (LinkInfo volume or network share) · Shell
   item path (LinkTargetIDList) · Properties (PropertyStoreDataBlock) · Link tracking (TrackerDataBlock)
   · Console window · Other data (code page, Darwin ID, shim, icon env path, unknown blocks, Vista ID
   list) · Link flags.

## Format notes and gotchas

- **Target resolution order** (`result.target.path`): LinkInfo local/network path, then the
  EnvironmentVariableDataBlock, then the ID list's file-system path, then the Vista ID list. A shell
  object (Control Panel, Applications, …) has only a root CLSID item: `target.shellObject`.
- **Installer-advertised (MSI) shortcuts** (`HasDarwinID`, `target.advertised`): the saved path is
  the *icon* file under `C:\Windows\Installer\{GUID}`; Windows Installer finds the program at
  launch. The UI says so instead of presenting the icon as the target. Example: Start Menu `WSL.lnk`.
- **Shell item file entries**: the 8.3 short name is followed by a `0xBEEF0004` extension block whose
  long Unicode name sits at offset 18/26/30/46 for versions 3/7/8/9. The short name's end is aligned
  to 2 bytes **relative to the item**, not the file (getting this wrong showed `{DC52C~1` names).
  Their FAT date/time values are **UTC** (`formatDosDate` uses `Date.UTC`).
- **URI items** (type `0x61`, recent web links): flags byte at +3 (`0x80` = UTF-16), a data-size
  dword at +4, the URL from +8 when that size is 0. Not in MS-SHLLINK; other forms are listed by
  kind only.
- **Tracker object IDs** are version-1 UUIDs: the board shows the embedded MAC address and creation
  time. A shortcut therefore reveals the creating machine's name and MAC: never use a real user's
  shortcut for `screenshot.png`.
- ANSI strings are decoded as windows-1252; the shortcut's own code page is unknown to the board.
- Console data block parsing follows the spec but was not checked against a real file (none was on
  the test machine).

## Key files

| File | Role |
|------|------|
| `lnk-parser.js` | `window.LnkParser.parse(bytes)`: header, ID list + shell items, LinkInfo, string data, every extra-data block type, property store values; small GUID/flag-name tables. |
| `app.js` | Load, formatting (hot key names, run mode, target type, dates, sizes), and one builder per card. Untrusted strings reach the DOM only as text nodes. Paths and IDs (`code()`, marked `data-copy`) get a copy button at the end of their cell, shown on row hover, with Agent Chat's copy/copied icons. |
| `index.html` | Shell (top bar with file name + Reload, scrolling panel, state overlay) and all board CSS. |
| `lang/*.json` | UI messages: `en` plus the 17 languages the other viewers ship. |

## Test

- Make synthetic shortcuts with `WScript.Shell` (`CreateShortcut(...).Save()`); set LinkFlags bit 13
  (byte `0x15` |= `0x20`) for "Run as administrator". Keep them outside the repo: they carry the
  machine name, MAC and user SID.
- Open one with `pages.openFile(path)`; reload with `pages[id].editor.reload()`; check `ui.log`.
- A Node sweep over `%ProgramData%` and `%AppData%` Start Menu, Recent and Desktop folders
  (`globalThis.window = globalThis; require("./lnk-parser.js")`) should parse every file with no
  warnings; it did for 415 shortcuts when the board was built.

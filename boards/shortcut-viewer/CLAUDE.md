# Shortcut Viewer — board notes

A Persephone **simple custom-editor board**: a read-only viewer for Windows shortcuts (`.lnk`).
Persephone hands the board a file **path**; the board reads the bytes, parses the
[MS-SHLLINK] Shell Link format **entirely in offline JS**, and renders one scrolling page. It never
writes the file and never runs the shortcut's target.

> The generic board authoring reference (the `persephone.*` bridge, persephone-ui-kit,
> CSP rules, reload/test flow) lives in the app: `call` path `guides.agents.boards`. This file
> documents only what is specific to this board.

## Purpose

The manifest associates it with `fileMasks: ["*.lnk"]`, `editorKind: "simple"` and
`editorPriority: 100` (no built-in editor claims `.lnk`, so it opens by default). No permissions:
a simple board may read the file it was opened for. Opened plainly (no file) it shows an
empty-state message.

## How it works

1. `src/viewer.js` reads the file with `persephone.getFilePath()` and `persephone.readFile(path, { encoding: "binary" })`,
   `window.LnkParser.parse(bytes)` reads the bytes, `src/page.js` shows the result. **Reload** in Persephone's toolbar does the same again; the place in the page stays.
2. `lnk-parser.js` returns plain data only (numbers, strings, `Date`s, flag words), no display text, so all wording is in
   `src/` and `lang/`. A file whose header size or CLSID is wrong throws `NOT_LNK` ("not a Windows shortcut"). Everything after
   the 76-byte header runs inside `safe()`: a damaged or cut part adds a line to `result.warnings`, which stand at the top of the page, and the rest is still shown.
3. `src/sections.js` makes the sections, in the order of what most people look for: Shortcut (the tab of the Properties dialog) · Target
   details · Location · Shell item path · Properties · Link tracking · Console window · Other data · Link flags. A section without rows isn't there.

## The page

- One page without tabs: most shortcuts have about 25 rows, and people compare them. Two columns with CSS `columns`, one when there is no room for two.
- "Target" is the whole line as the Properties dialog has it, with quotes and arguments. Path and arguments stand alone in Target details, to copy them, and only when "Target" has more than the path.
- `visible()` in `src/elements.js` puts a sign (`U+202E`, `U+0020 × 600`) in place of characters that are otherwise not seen. The copied text is always the original one.
- `hasHiddenArguments()` in `src/names.js`: more than 260 characters, a line break, or ten spaces in a row. Of 483 shortcuts on a normal computer one has that.
- Words of the board itself (Yes, Normal window) have no copy button; what comes from the file has one.
- Names that belong to the format stay in English: flags, attributes, properties, known folders, CLSIDs.

## Format notes and gotchas

- **Target resolution order** (`result.target.path`): LinkInfo local/network path, then the
  EnvironmentVariableDataBlock, then the ID list's file-system path, then the Vista ID list. A shell
  object (Control Panel, Applications, …) has items but no path: `target.shellObject` has their names. An ID list
  is a path only when it begins with a drive, a computer or an address (`shellItemsPath`).
- **Installer-advertised (MSI) shortcuts** (`HasDarwinID`, `target.advertised`): the saved path is
  the *icon* file under `C:\Windows\Installer\{GUID}`; Windows Installer finds the program at
  launch. The UI says so instead of presenting the icon as the target. Example: Start Menu `WSL.lnk`.
- **Shell item file entries**: the 8.3 short name is followed by a `0xBEEF0004` extension block. The word at its offset 16 says where the
  long Unicode name begins (20, 38, 42 or 46, by the Windows version); never use fixed offsets. The short name's end is aligned
  to 2 bytes **relative to the item**, not the file (getting this wrong showed `{DC52C~1` names).
  Their FAT date/time values are **UTC** (`formatDosDate` uses `Date.UTC`).
- **Other items**, not in MS-SHLLINK: `0x2e` a CLSID like `0x1f`; `0x74` with `CFSF` a file entry in a wrapper (from offset 10); `0x01` a category and
  `0x71` a page of the Control Panel (CLSID at 14); `0x00` with `APPS` an app, with a property store from offset 22.
- Each **network item** has its whole path (`\\server`, then `\\server\share`): the last one counts.
- **URI items** (type `0x61`, recent web links): flags byte at +3 (`0x80` = UTF-16), a data-size
  dword at +4, the URL from +8 when that size is 0. Not in MS-SHLLINK; other forms are listed by
  kind only.
- **Tracker object IDs** are version-1 UUIDs: the board shows the embedded MAC address and creation
  time. A shortcut therefore reveals the creating machine's name and MAC: never use a real user's
  shortcut for `screenshot.png`.
- **Code page**: the file doesn't name it. `findCodePage()` takes the one that makes the path of LinkInfo the same as that of the ID list, which is Unicode. Without an ID list it is windows-1252.
- Names of **properties** come from `PSGetNameFromPropertyKey`, numbers of **network providers** from `wnnc.h`, names of known folders from `FolderDescriptions` in the registry. Check a new one there, not from memory.
- Console data: only checked with an invented block. None of the 483 shortcuts of a computer with Windows 11 has it.

## Key files

| File | Role |
|------|------|
| `index.html`, `style.css` | The page, and the look of names with their values. |
| `app.js` | Translates the page, then starts `src/viewer.js`. |
| `src/viewer.js` | Opens the file, Reload. |
| `src/page.js` | The head with name, target and kinds; warnings; messages in place of the file. |
| `src/sections.js` | What was read, as names with their values. |
| `src/names.js` | Words for what the file has as numbers: target type, target line, keys, window, network. |
| `src/elements.js`, `src/format.js`, `src/i18n.js` | Rows, copy button, unseen characters; sizes and dates; texts. Keys `kit.…` in `lang/` replace texts of the kit. |
| `lnk-parser.js` | Classic script without a page, loaded first: `window.LnkParser.parse(bytes)`. |
| `lib/ui-kit/` | A copy of the kit's core. Never change a file in it; `VERSION.txt` has the address of its documentation. |

What comes from the file is only ever set as text. Colours and sizes are the `--pk-*` variables of the kit.

## Test

- Persephone's UI tests have `integration-test/tests/published-boards/file-inspectors/shortcut-viewer.test.mjs`, which writes its own shortcuts.
- Windows itself is the best comparison: load each shortcut of the Start menu with `IShellLinkW` from PowerShell, and compare `GetPath(SLGP_RAWPATH)`,
  `GetArguments`, `GetWorkingDirectory`, `GetHotkey` and the name of `GetIDList` with what the parser gives. For 483 shortcuts only comments differ
  that begin with `@`: Windows reads those from a resource of a program, and the board can't.
- Real shortcuts have the name of the computer and the user in them. Keep them, and what was read from them, outside of the repo; `screenshot.png` shows an invented one in a clean window of 1120×700.
- Open one with `pages.openFile(path)`; reload with `pages[id].editor.reload()`; check `ui.log`.

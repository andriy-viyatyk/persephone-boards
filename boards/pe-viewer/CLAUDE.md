# PE Viewer — board notes

## Purpose

Read-only, offline inspector for Windows programs and libraries: `.exe`, `.dll`, `.sys`, `.ocx`, `.scr`. A simple custom editor without any permission:
Persephone gives it the path, it reads the bytes, and never runs or changes the file.

## Files

| File | Role |
|---|---|
| `index.html` / `style.css` | The page, and the look of names with their values and of the entropy. |
| `app.js` | Translates the page, then starts `src/viewer.js`. |
| `src/viewer.js` | Opens the file; Reload in Persephone's toolbar; messages. |
| `src/page.js` | The program at the left, the list of its parts (`PARTS`), and the panel with the selected one. |
| `src/overview.js`, `src/headers.js`, `src/signature.js`, `src/details.js` | Parts that are names with their values; `details.js` has the manifest too. |
| `src/sections.js`, `src/exports.js` | Parts that are a data grid of the kit. |
| `src/imports.js` | Libraries and their functions, a tree of the kit. |
| `src/hashes.js`, `src/format.js`, `src/elements.js`, `src/i18n.js` | Hashes of the whole file; numbers, sizes, dates; rows with values and copy buttons; texts. Keys `kit.…` in `lang/` replace texts of the kit. |
| `pe-parser.js` | Classic script without a page: `window.PEParser.parse(bytes)` returns everything that is shown but the hashes of the file. |
| `lib/md5.js` | MD5, which the browser doesn't have: `md5hex` for the import hash, `md5hexInSteps` for the whole file. |
| `lib/ordinals/` | Names of functions that are imported by number: the table of pefile 2024.8.26, MIT. |
| `lib/ui-kit/` | A copy of the kit with its data grid. Never change a file in it; `VERSION.txt` has the address of its documentation. |

## The page

- **A new part** is an entry in `PARTS`. Its `show(pe, hashes)` returns `{ content, tools?, summary?, dispose? }` and is called when the part is
  selected for the first time; it then stays as the user has left it until another file is opened or Reload.
- **Parts that a file doesn't have** are disabled in the list, and not hidden, so that each has its place. “Signature” is always there, because
  that there is none has to be explained.
- **The title is the description of the file**, not its product: for everything in Windows that is “Microsoft® Windows® Operating System”.
- **Names that stay in English**: the fields and flags of the headers, the columns of the sections that are fields of the format, the protections, the keys
  of the version information. Everybody looks them up by these names.
- **Two columns** come from CSS `columns` in `.pe-flow`, so there is one when the panel is narrow. A section is never divided.
- **The narrow window** has a `Select` in place of the list. Both always exist, and `showPart` sets both.
- Libraries are sorted by name, their functions stay as in the file. Ctrl+C copies the name that is selected.
- The signature is never called valid, and has no colour: it is only said whether there is one.

## The parser

- Each part of the file that isn't necessary is read in `safe()`: when it is damaged, only this part is missing.
- **Checked against pefile.** Import hash, imports, delayed imports, exports with forwarders, all header fields and sections are the same for the
  files of Windows that were compared. Do it again after a change: `pip install --target <somewhere outside of the repo> pefile`, and compare 100 files. pefile stops
  after 8,192 exports, this parser after 65,536.
- **Offsets that were wrong once**: `TimeDateStamp` is at +4 of the COFF header (+8 is the symbol table); the characteristics of a section are at +36;
  `NumberOfRvaAndSizes` comes after LoaderFlags, at `p + 40 + (isPlus ? 32 : 16) + 4`. When it is wrong, all data directories are, while headers and sections still look right.
- **The address of the certificate directory is an offset in the file**, unlike that of all others.
- **The timestamp isn't always a time.** With a debug entry of type 16 (Repro) it is a hash of the content. That is so for nearly all files of Windows.
- **The import hash** has to be the same as elsewhere, or it is worth nothing: only normal imports, in the order of the file, with known names instead of numbers, and only
  `.dll`, `.ocx` and `.sys` are cut off from the name of a library.
- **Exports are two tables**, numbers and names: a function can have no name, or several. An address within the export directory is a text that says where the function goes on.
- **SafeSEH** exists only on 32-bit x86: a table of handlers in the load configuration, or the flag NO_SEH. Otherwise `safeSeh` is `null`, and the row isn't shown.
- **Names in certificates** are found by looking for the OID of a common name in the signature. Publisher, authorities and the time stamp service are all in there, in no useful
  order. Nothing is checked. A file signed through a catalog, as many of Windows are, has no signature in it.
- **The icon** is put into an `.ico` with one picture, which works for the old bitmaps and for PNG.

## Large files

Programs of more than 200 MB, such as those made with Electron, have to open at once. The page is shown as soon as the tables are read; the hashes come later, each by itself. MD5 is
calculated in steps of 4 MB, between which the page can react, and ends when another file was opened. The bytes come from Persephone as they are (`encoding: "binary"`): as
base64 a file of 400 MB is longer than a text may be.

## Check

`_test/screenshot-samples/sample.exe` (also in `screenshot.png`, 1120×700). From `C:\Windows`: `System32\kernel32.dll` (forwarders), `System32\mfc140u.dll` (exports without names),
`SysWOW64\msvbvm60.dll` (32 bits, imports by number), `explorer.exe` (icon, signature, delayed imports), an assembly of .NET, and a program of 200 MB.
Persephone's UI tests: `published-boards/file-inspectors/pe-viewer`, with a small file that they make themselves.

For the bridge, CSP and permissions see Persephone's `persephone://guides/boards`.

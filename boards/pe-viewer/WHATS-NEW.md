# What's New — PE Viewer

## 2.0.0

- New look, the same as in Persephone 5.0.28, rebuilt with persephone-ui-kit: the program and its parts at the left, the selected part at the right. In a narrow window the parts are in a list above.
- Search in imports and exports. In the imports it finds libraries and functions, and all libraries can be opened at once.
- Imports also show the libraries that are loaded only when they are needed. Before, they were missing.
- Functions that are imported by number from OLEAUT32, WS2_32 and WSOCK32 are shown with their names.
- Exports also show functions without a name, and where a function is forwarded to. Before, a library such as mfc140u.dll, which has 14,000 functions without a name, seemed to have no exports.
- All hashes are in the overview. MD5 is calculated for files of any size, and the page can be used meanwhile.
- Every value can be copied. Exports and sections can be sorted and copied like a table.
- The names of fields are in your language too. Names that belong to the PE format stay in English.
- Reload keeps the selected part. The width of the list is remembered.
- Fixed: “Compiled” never showed a date. Where the file has none, because the build is reproducible, it says so.
- Fixed: Imphash was wrong when a program imports functions by number, or from a library that doesn't end with .dll, .ocx or .sys.
- Fixed: SafeSEH was shown as on for nearly every program. It is there only for 32-bit programs now, and says what the file really has.
- Fixed: letters with accents were missing in the names of certificates.

## 1.1.0

- Interface languages: Ukrainian, Polish, Lithuanian, Latvian, Estonian, Belarusian, Romanian, Slovak, Hungarian, German, French, Spanish, Italian, Portuguese (Brazil), Chinese (Simplified), Japanese, Korean.
- Interface text moved to a language pack (`lang/en.json`) so the board can be translated; requires Persephone with board bridge 1.36.0.

## 1.0.4

- Declared the board's bridge permissions.

## 1.0.3

- Reads the file as raw bytes instead of base64 — faster on large files, and files
  over ~400 MB can now be opened at all (base64 of one exceeded the browser's maximum
  string length). Requires Persephone 4.0.21.

## 1.0.2

- Added a catalog screenshot, shown on the board's card in Persephone's Search boards tab.

## 1.0.1

- Toolbar, tab strip, and table-header chrome now follows Persephone's own theme chrome color (Persephone 4.0.16+; unchanged look on older versions), with softer hover highlights.

## 1.0.0

- First release: read-only inspector for Windows PE binaries (`.exe`, `.dll`, `.sys`, `.ocx`, `.scr`).
- Overview: app icon, version/company/copyright, file type, security-mitigation chips (ASLR, DEP, CFG…), and key fingerprints.
- Headers: COFF + optional header fields and the data directories.
- Sections: virtual/raw sizes, permissions, and per-section entropy meters.
- Imports (grouped by DLL) and Exports.
- Digital signature: Authenticode presence, certificate type, and best-effort certificate names.
- Hashes: MD5, SHA-1, SHA-256, and imphash.
- Details: full version-info strings, embedded application manifest, debug/PDB path, and the Rich header.
- Packer/high-entropy hints (UPX, ASPack, Themida, VMProtect, …).

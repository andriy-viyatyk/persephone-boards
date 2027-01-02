# BT-146: PE Viewer — rebuilt with persephone-ui-kit

**Board:** `pe-viewer` 2.0.0

## Goal

The board gets the look and the components of persephone-ui-kit, as the twelfth of the boards that move one after the other.

## What changes

- New page: `index.html`, `app.js`, `style.css` and the modules in `src/`; `lib/ui-kit/` (kit commit ff21944, with the data grid) replaces `board-base.css`.
- The program and its parts at the left, the selected part at the right, instead of eight tabs. Search in imports and exports.
- Repaired in `pe-parser.js`: date, import hash, delayed imports, exports without names and forwarders, SafeSEH, accents in certificate names.
- `"ownPanels": true`, version 2.0.0. `minAppVersion` and `minBridgeVersion` stay.

What the user gets: `WHATS-NEW.md` of the board. Why things are as they are: its `CLAUDE.md`.

## Checked

- The parser against pefile 2024.8.26: 446 files of this Windows for imports, delayed imports, exports and import hash; 61 of them for all header fields and sections. The only
  difference is `mfc140u.dll`, where pefile stops after 8,192 exports. The parser before: import hash wrong in 132 files, delayed imports missing in 188, exports incomplete in 31.
- In a separate Persephone profile: programs, libraries, a driver, .NET, 32 and 64 bits, 247 MB, 14,103 exports; packed, with HTML in a name, damaged, cut and empty files; search, keys,
  copying, sorting, reload, width; dark and light, 440 px, Ukrainian.

## Open

- [x] UI tests of the board in Persephone: 5 passed, 0 skipped (rewritten for the new page, one of them new)
- [x] Review by the user
- [ ] Not tried: VS Code; ARM and Itanium programs

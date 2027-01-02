# BT-145: FTP, Kudu and SSH — rebuilt with persephone-ui-kit

**Boards:** `ftp` 2.0.0, `kudu` 2.0.0, `ssh` 2.0.0

## Goal

The three boards, which are alike by design, get the look and the components of persephone-ui-kit, together and with one page.

## What changes

- One page for the three: `index.html`, `app.js`, `style.css`, the modules in `src/` and `lib/ui-kit/` (kit commit ff21944) are the same files. What a connection is, is in `src/kind.js` of each board.
- `scripts/connection-boards.mjs` compares the copies, and copies them with `--copy`.
- `board-base.css`, `dialog.css` and the old av-grid are gone.
- Stored records, passwords, trees, links, `terminal@1` and permissions stay as they are. The old layout of the columns is read.
- Repaired: FTP without a user sent an empty name instead of `anonymous` (`ftp/scripts/connection.mjs`).
- `"ownPanels": true`, version 2.0.0. `minAppVersion` and `minBridgeVersion` stay.

What the user gets: `WHATS-NEW.md` of each board. Why the page is as it is: “The page” in each `CLAUDE.md`.

## Checked

In a separate Persephone profile, with invented servers on this computer (ssh2's own server, a small FTP server, `_test/kudu-vfs-mock`):

- SSH: unknown, trusted and changed key; password right, wrong, missing; key with a right and a wrong passphrase; no server. FTP: plain, anonymous, explicit, implicit, unknown and changed certificate. Kudu: right and wrong password, app name, checks of the address.
- Trees open, a terminal opens on the SSH server. Kudu: only the message when the server has no terminal.
- New, edit, cancel, delete one and several, switch of the sign-in, clear a password, a password that can't be deleted, records that can't be read, wrong records, 401 connections, names with HTML, a connection added elsewhere meanwhile.
- Keys, menu, search, sorting, the old layout; dark and light, 440 px, Ukrainian.

## Open

- [x] Review by the user
- [ ] Not tried: SSH agent, sign-in with the Azure CLI, VS Code. There are no UI tests of these boards in Persephone.

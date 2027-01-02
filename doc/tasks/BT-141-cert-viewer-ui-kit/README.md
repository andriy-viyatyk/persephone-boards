# BT-141: Certificate Viewer — rebuilt with persephone-ui-kit

**Board:** `cert-viewer` 2.0.0

## Goal

The board gets the look and the components of persephone-ui-kit, as the fifth of the boards that move one after the other.

## What changes

- New page: `index.html`, `app.js`, `style.css` and the modules in `src/`; `lib/ui-kit/` (kit commit ff21944, core) replaces `board-base.css`.
- The list has everything that is in a file, and isn't there for a single certificate. Views: Overview, Extensions, PEM.
- `cert-parser.js` stays, with repairs: CRL and authority addresses, the signature algorithm of a request, names of certificates, a PKCS#12 file with only a key.
- `"ownPanels": true`, version 2.0.0. `minAppVersion` and `minBridgeVersion` stay.

What the user gets: `WHATS-NEW.md` of the board. Why the page is as it is: its `CLAUDE.md`.

## Checked

In a separate Persephone profile, with invented certificates: PEM, DER, PKCS#7, PKCS#12 with empty, right and wrong password and with only a key, a request, a key, a file
with all of them and a damaged block, 40 certificates, the same one twice, no subject, expired, soon expired, not yet valid, a corrupt file; copying, search, width of the list,
Reload with a changed and a broken file, a request for a website certificate and a reload of its page; dark and light, 1120, 560 and 430 px, Ukrainian.

## Open

- [x] UI tests of the board in Persephone: 4 passed, 0 skipped (one of them new)
- [x] Review by the user
- [ ] Not tried: VS Code

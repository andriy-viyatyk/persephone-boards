# Certificate Viewer — board notes

## Purpose

Read-only, offline inspection of X.509 certificates, PEM bundles, DER files, CSRs, PKCS#7
certificate collections, and PKCS#12 (`.pfx` / `.p12`) files. The board is a simple custom editor
for `.cer`, `.crt`, `.der`, `.pem`, `.pfx`, `.p12`, `.p7b`, and `.p7c`. It displays public
certificate data only. It does not validate certificate signatures, chains, trust, or revocation.
It also handles Persephone's `certificate.view` v1 capability, rendering the host-provided
leaf-first base64 DER chain and optional source URL without fetching it.

## How it works

`src/viewer.js` reads the hosted file with `persephone.getFilePath()` and
`persephone.readFile(path, { encoding: "binary" })`; `cert-parser.js` detects PEM/DER from bytes
and creates normalized records using the local `window.x509` API. The pinned x509 UMD bundle
calls `Reflect.getMetadata` during startup but does not bundle the reflect-metadata polyfill;
`x509-reflect-shim.js` supplies the small Reflect metadata API it needs before the bundle loads.
Original DER byte sequences are
retained for SHA-1/SHA-256 fingerprints. For PFX/P12, Forge is injected from the local `lib/` only
after the input is identified as PKCS#12. It handles PKCS#12 PBE and ASN.1 transport; certificate
objects are created by Peculiar X.509. `src/password.js` asks for a password after the
initial empty-password attempt, as long as the parser's error has `needsPassword`; any other error is
shown on the page.

For `certificate.view`, `src/request.js` validates the request, decodes each base64 certificate, and passes
the DER entries to the ordered chain parser without the file parser's best-effort ordering. `src/viewer.js` saves
the title, original base64 strings, and optional source URL as JSON under `persephone.pageState` key
`certificate-chain` before it shows them and resolves the request. On startup, source precedence is
intent, hosted file path, saved page state, then the empty state. Where `persephone.intent` is absent
(the Persephone Boards VS Code extension) the intent hook is skipped and the board opens its hosted file. Reload reads
the saved chain again for such a page, and the file for any other.

`src/contents.js` turns what the parser returns into the entries of the list: certificates, requests, private keys
(only that there is one), and blocks that aren't known or can't be read.

The PFX adapter walks the original PFX AuthenticatedSafe ASN.1. It verifies the PKCS#12 MAC with
Forge's PKCS#12 KDF/HMAC primitives, decrypts encrypted SafeContents with Forge PBE primitives,
and reads SafeBag OIDs directly. It obtains certificate octets from each CertBag's OCTET STRING
and passes those bytes directly to `X509Certificate`. It never calls Forge's `pkcs12FromAsn1()`
reader, whose bag loop would parse certificates and decode private-key bags. No private-key object
or key bytes are materialized by this board. Private material is never part of UI data, output,
clipboard, or diagnostics. Forge is not used for X.509/PKCS#7 parsing or signature/chain validation.

## Key files

| File | Role |
|---|---|
| `index.html` / `style.css` | The page, and the look of names with their values. |
| `app.js` | Translates the page, then starts `src/viewer.js`. |
| `src/viewer.js` | Where the certificates come from: file, request, or what the page has kept. Reload in Persephone's toolbar, summary and scope note in its status bar. |
| `src/request.js` | Checks and decodes a `certificate.view` request. |
| `src/contents.js` | What was read as the entries of the list: names, fingerprints, state by the dates. |
| `src/page.js` | List, details, views and messages, with persephone-ui-kit. |
| `src/certificate.js` | What is seen of one certificate or request: overview, extensions, PEM. |
| `src/password.js`, `src/elements.js`, `src/i18n.js` | The password dialog; rows with values and copy buttons; texts. Keys `kit.…` in `lang/` replace texts of the kit. |
| `cert-parser.js` | Classic script without a page, loaded first: ordered capability DER-chain entry point, PEM/DER detection, CSR and PKCS#7 parsing, PFX decryption/SafeContents traversal, extensions as text, signature formatting, and best-effort issuer/subject ordering for file inputs. |
| `x509-reflect-shim.js` | Local minimal Reflect metadata compatibility required because the Peculiar UMD calls `Reflect.getMetadata` without bundling reflect-metadata. |
| `lib/ui-kit/` | A copy of the kit's core. Never change a file in it; `VERSION.txt` has the address of its documentation. |
| `lib/peculiar-x509/` | @peculiar/x509 2.1.0, MIT; certificate, CSR, and PKCS#7 parsing. |
| `lib/node-forge/` | node-forge 1.4.0; lazy PFX PBE/ASN.1 helper only. See its VERSION.txt for the single CSP patch. |
| `board-manifest.json` | All-false permissions, simple-editor masks, minimum app/bridge versions, and the `certificate.view` v1 handler declaration. |
| `_test/cert-viewer/` | Repo-only synthetic OpenSSL inputs and expected SHA-256 fingerprints. |

The public-key label uses public algorithm names (`RSA · 2048 bits`, `ECDSA · P-256`,
`Ed25519`), not WebCrypto signature-scheme names. Certificate and CSR signature algorithms share
one formatter so the same OID is displayed consistently (for example, `RSA with SHA-256`).

## Run and review

Open a matching certificate file in Persephone, or use the editor switch on an open page. Use
Reload after changing input or board code. A useful synthetic set is described in
`../../_test/cert-viewer/README.md`; generate it with its PowerShell script. Check every certificate's
SHA-256 against that file, including both certificates in the two encrypted multi-cert PFX files.
Exercise empty and wrong passwords, cancel, copy, all three views, theme changes, and malformed input.
Inspect `ui.log` for CSP/runtime errors. `screenshot.png` shows `chain.pem` in a clean Persephone window of 1120×700.

## The page

- The list is hidden when the file has a single entry. The note at its title says that the order is only a guess
  from names; it is a warning when the names give no single order, and isn't there for a website, whose order is that of Chromium.
- "Status" says only what the dates say. Never write that a certificate is valid or trusted.
- A certificate without a subject, as websites may have, is called by its first alternative name.
- Fingerprints are calculated before anything is shown, and are the keys of the entries: so Reload keeps the selection.
- The text for copying is the original one; `<wbr>` between bytes is only for the line breaks.
- The names of extensions and key usages that have no key in `lang/` stay in English, as in every other tool.

## Gotchas

- The object-form manifest keeps every permission false. `minAppVersion` remains 5.0.8 and
  `minBridgeVersion` is 1.34.0 for `persephone.pageState`; page state needs no filesystem permission.
  Bridge 1.32.0 originally enabled reading the exact hosted file without general filesystem access.
  There is no save/export path. The board does not expose an AiVision model. The width of the list is in `persephone.storage`.
- Forge is lazy-loaded only for PFX/P12. The global shim's single `new Function` expression was
  changed unconditionally to `globalThis`; no other vendor bytes were changed.
- @peculiar/x509's browser bundle requires Reflect metadata for its tsyringe registrations and does
  not include the polyfill. `x509-reflect-shim.js` supplies the small metadata API before the UMD
  script without adding an npm dependency.
- Current node-forge advisories include a high-severity RSA signature-verification issue affecting
  1.4.0. This viewer never invokes Forge signature verification; it uses Forge only for PBE, MAC,
  and ASN.1 transport. Keep certificate inspection clearly separate from trust decisions.
- Issuer/subject matching gives a best-effort leaf-first display order. Disconnected and ambiguous
  certificate sets retain deterministic source order. Parsing success is not a trust statement.
- All certificate-provided strings are assigned as text nodes. Do not use HTML insertion. Colours and sizes are
  the `--pk-*` variables of the kit. The external Forge script URL is relative
  to this board and subject to the board CSP; no CDN or remote fetch is used.

## Reference

For the canonical bridge, CSP and permissions contract, see Persephone's
`persephone://guides/boards` resource.

# BT-108: FTP board and connections page

## Status

**Status:** In Progress  
**Priority:** High  
**Board id:** `ftp`  
**Started:** 2026-11-28  
**Completed:** —

## Goal

Create the self-contained FTP board and its connections page, with a service that tests unsaved FTP/FTPS settings and implements explicit certificate trust. BT-109 supplies the tree and file provider, BT-110 the watches, and BT-111 release verification.

## Background

- [Persephone EPIC-220](../../../../persephone/doc/epics/EPIC-220.md) is the binding design: copy `boards/ssh/`, do not share code across boards; passive FTP only; saved links use a connection ID, never a host; writes default off. The epic's host tasks US-2261–US-2263 precede the later board work; BT-108 can start independently. The epic is in the sibling repository `C:/projects/persephone/doc/epics/EPIC-220.md` (the relative link may not resolve from a standalone checkout).
- `boards/ssh/app.js`, `index.html`, `dialog.css`, `lang/`, `scripts/connections.mjs` and `scripts/service.mjs` are the working pattern. SSH saves JSON via `persephone.var`, tests drafts with `persephone.service.request`, and saves a writable change before calling `persephone.refreshTree({ type, config })`, with a retry on failure. Its `openTree` resolves an empty start folder through a service `home` operation. FTP must support that behavior once the provider exists.
- `C:/projects/persephone/assets/guides/boards/content-providers.md` requires a declared, owned `tree: true` content provider to register/open a tree; `openTree` persists `config`, so use only `{ connectionId }`. It does not itself implement a provider. The service guide documents `persephone.service.onRequest`; the languages/env guide documents board variables and language packs. The permissions guide says `service: true` grants an OS-privileged background process; `network: false` only restricts frame bridge networking, not that process.
- [basic-ftp 6.2.6](https://www.npmjs.com/package/basic-ftp/v/6.2.6) is the latest stable npm release checked 2026-11-28; MIT, no runtime package dependencies, with Apache-2.0-derived listing parsers and accompanying notices. Pin it and esbuild; vendor all applicable license and notice texts. Its [Client source](https://github.com/patrickjuchli/basic-ftp/blob/v6.2.6/src/Client.ts) shows `access()` connects, upgrades TLS, then logs in; use the individual methods to check the certificate **before** login. [transfer.ts](https://github.com/patrickjuchli/basic-ftp/blob/v6.2.6/src/transfer.ts) passes `ftp.tlsOptions` and a control-channel session/ticket to data TLS; it attempts resumption, which is not a guarantee. [Node TLS](https://nodejs.org/api/tls.html#tlscheckserveridentityhostname-cert) calls `checkServerIdentity` only after other certificate checks pass, so it alone cannot pin self-signed certificates.

## Implementation Plan

- [x] On `develop`, use the live Persephone MCP `guides.agents.boards.index` and `boards.createBoard("ftp", "C:/projects/persephone-boards/boards")`; inspect the starter and copy/adapt SSH's page, not a shared module. Rewrite `boards/ftp/CLAUDE.md` for this board. Set `boards/ftp/board-manifest.json` to name `FTP`, author `Persephone` (identity `Persephone/FTP`), version `1.0.0`, `minAppVersion: "5.0.24"`, `minBridgeVersion: "1.68.0"`, `languages: { "folder": "lang", "default": "en" }`, `service: "scripts/service.mjs"`, and `contentProviders: [{ "type": "ftp/connection", "schemes": ["ftp"], "tree": true }]`. Use SSH's object permissions: `service: true`, `execute`, `fileSystem`, `openExternal`, `appScripting`, `network`, `clipboardRead`, `camera`, `microphone`, `geolocation`, `notifications`, and `themes` false. Keep scaffold assets such as `board-base.css`. Declare `screenshot: "screenshot.png"` when BT-111 captures it; do not claim a nonexistent image.
- [x] Adapt `boards/ftp/index.html`, `app.js`, `dialog.css` and `lang/` for list, add/edit/delete, Test connection, Trust certificate and Open. Fields: name, host, port, protocol (`ftp`, `ftps-explicit`, `ftps-implicit`), user, password, start folder, Writable. Default to FTP port 21, implicit FTPS port 990; when switching protocols change the default only if the current port is the old default, preserving custom ports. Clearly label plain FTP **unencrypted**, including on the list. Writable starts false. Allow empty passwords and anonymous user; distinguish unchanged saved password from explicitly cleared password. Empty start folder means authenticated server working directory; otherwise validate an absolute POSIX path as SSH does. Validate host/user and port 1–65535, disallow control characters in values sent as FTP commands. Use text nodes for server-provided certificate details.
- [x] Implement `boards/ftp/scripts/connections.mjs` and UI storage around `FTP_CONNECTIONS`: JSON array of `{ id, name, host, port, protocol, user, startFolder, writable, certificate: { sha256, pem } | null }`; the PEM is public certificate data. Use UUID ids; reject malformed or duplicate records without overwriting them, and validate that PEM and fingerprint match. Store password only as `FTP_<UPPERCASE_ID_WITH_UNDERSCORES>_PASSWORD` via `persephone.var.set`; use `persephone.var.delete` to clear or delete it, preserve retries on partial failures, and never put it in the record, URL, or log. Empty/missing secret resolves to `""`, without basic-ftp's default `guest`. Bind trust to host, port and protocol: changing any clears the pin and any pending test result. Ignore stale asynchronous test results after form edits. Confirmation for trust shows fingerprint and identity; explicit replacement is required after change. Match SSH's delete confirmation, error handling and accessible labels.
- [x] Test current form values with `persephone.service.request({ op: "test", connection: { ...draft, password } })`; do not persist a test or reuse its client. `boards/ftp/scripts/service.mjs` registers `persephone.service.onRequest`, validates the draft, returns sanitized `{ ok, code, ... }`, closes the client in `finally`, and maps failures to `host-unreachable`, `timeout`, `auth-failed`, `tls-untrusted` (certificate details), `cert-changed` (new details), `invalid-connection`, or a generic service error. Unknown operations return `invalid-operation`. Never log credentials, FTP command transcripts, raw library errors, or request payloads; keep `ftp.verbose` false. Explicitly pass even an empty password to `login`.
- [x] In `boards/ftp/scripts/tls.mjs` and a reusable connection helper, establish control connection in stages: `connect(host, port)` then `useTLS(options)` for explicit, `connectImplicitTLS(host, port, options)` for implicit, or `connect` for plain. For an unpinned connection use system CAs, `rejectUnauthorized: true`, and the default hostname check. For a pinned connection pass `{ ca: [pinnedPem], allowPartialTrustChain: true, rejectUnauthorized: true, checkServerIdentity }`, with `servername` for DNS names; the callback returns `undefined` only when SHA-256 of `cert.raw` matches the saved fingerprint, otherwise `new Error("cert-changed")`. Do not override the system trust store. `allowPartialTrustChain` supports a pinned non-self-signed leaf; it requires Node 22.9 or later (the target Electron runs Node 24.22.0). Verify the TLS handshake succeeded **before `login`**, then call `login(user, password)` and `useDefaultSettings()`; close on all outcomes. Plain FTP skips TLS verification.
- [x] Only Test connection may collect a fingerprint using a separate, short-lived TLS handshake with `rejectUnauthorized: false` after a verification failure. Never send credentials or perform data transfers on that probe. Read `getPeerCertificate()` with nonempty DER `raw`; calculate SHA-256 over DER, normalize as uppercase colon-separated hex, encode that same DER as PEM, and return subject, issuer, validity, fingerprint and PEM for the trust dialog. Map an unpinned verification failure to `tls-untrusted`, and a pinned mismatch or verification failure to `cert-changed`; do not claim a changed fingerprint unless the probe actually supplies one. Confirm the displayed certificate explicitly before saving `{ sha256, pem }`, then test afresh with verified TLS. Never retry authentication on an untrusted handshake; reject missing certificate evidence.
- [ ] Use the same verified TLS options for **every data channel**, including BT-109 transfers: basic-ftp passes `ftp.tlsOptions` into data `tls.connect`, and attempts to reuse a control-channel session or its subsequent tickets. Node verifies fresh handshakes against the pinned CA and fingerprint or the default system trust and hostname; resumed sessions derive from an already verified connection. Keep verification enabled and propagate failures; do not use global TLS overrides. Bundle basic-ftp unmodified.
- [x] Adapt the SSH Open handler in `boards/ftp/app.js`: with nonempty start folder call `persephone.openTree({ type: "ftp/connection", config: { connectionId: connection.id }, rootPath: connection.startFolder, title: connection.name })`. For an empty folder BT-109 must add a service `home` operation returning the authenticated `pwd()` and resolve it before that call. BT-108 must leave Open visibly disabled with an explanatory localized message until BT-109 registers the provider; a declaration alone cannot make it work. Do not gate valid system-trusted FTPS or plain FTP on a stored pin. Save Writable then call `persephone.refreshTree({ type: "ftp/connection", config: { connectionId: connection.id } })` exactly as SSH, preserving saved state and exposing retry if refresh fails; BT-109 must enforce writable on every mutation.
- [ ] Create all 18 `boards/ftp/lang/*.json` packs matching SSH's locales: `be`, `de`, `en`, `es`, `et`, `fr`, `hu`, `it`, `ja`, `ko`, `lt`, `lv`, `pl`, `pt-BR`, `ro`, `sk`, `uk`, `zh-CN`. Translate every FTP-specific string, warnings, errors, and accessibility label; preserve keys and interpolation placeholders across packs. Use no machine translation tools or network for translations. Check JSON, key parity, placeholders and readable UI in each language.
- [ ] Vendor with `boards/ftp/package.json` and lockfile pinning `basic-ftp: "6.2.6"` and `esbuild: "0.28.2"` (the version in `boards/ssh/package.json`) as dev dependencies. `boards/ftp/scripts/build-basic-ftp.mjs` bundles the unmodified installed package entry to `lib/basic-ftp.bundle.cjs` with esbuild `bundle: true`, `platform: "node"`, `format: "cjs"`, `metafile: true`; audit **all** external imports, allowing only Node built-ins, failing on unexpected bare, relative, absolute or native runtime imports. Commit the bundle, upstream MIT license, Apache license and required notices, `lib/VERSION.txt` (versions and rebuild instructions), and `THIRD-PARTY-NOTICES.md`. Runtime imports only the committed bundle, never `node_modules`.

  - [x] Installed exact build inputs and built the bundle; Claude reports the external-import audit passed.
  - [x] Copied the package's MIT license, included Apache 2.0 license text and the attribution available in the package, and completed the version and third-party documents.
  - [x] Loaded the bundle from an isolated board copy outside `node_modules`; `Client` is a function. Ran `node --check` on the service and its local imports.
  - [ ] Obtain and inspect upstream `NOTICE.txt`, which the installed package README references but the package does not include. VM connection and release checks remain open below.

  Network may be unavailable in Codex's sandbox. Claude can run these exact PowerShell commands from the repo root after creating the package and build script; npm download is solely for vendoring, not for translation or server testing:

  ```powershell
  Set-Location C:\projects\persephone-boards\boards\ftp
  npm install --save-dev --save-exact basic-ftp@6.2.6 esbuild@0.28.2
  npm run build
  ```

  Copy license/notice files from the installed package before removing build inputs; inspect package contents and license headers for all obligations. In a clean checkout or isolated copied board directory **outside every `node_modules` ancestor**, run `node -e "const f=require('./lib/basic-ftp.bundle.cjs'); if(typeof f.Client!=='function') process.exit(1)"` from the board root and exercise a connection on the VM. Keep package lock and generated bundle in version control, never `node_modules`.
- [x] Write `boards/ftp/README.md` for the connections and security limitations and `boards/ftp/WHATS-NEW.md` with a `## 1.0.0` heading matching the manifest. Do not promise tree/file operations before BT-109. BT-111 captures the public-data-free 1120×700 screenshot and performs release checks; this task does not publish.

### Planned behavioral change

There is no FTP board today. The SSH pattern and FTP result at the bridge boundary are:

```js
// Before: boards/ssh/app.js
await persephone.refreshTree({ type: "ssh/connection", config: { connectionId: connection.id } });
// After: boards/ftp/app.js, after the FTP setting is saved
await persephone.refreshTree({ type: "ftp/connection", config: { connectionId: connection.id } });
```

```js
// Before: basic-ftp access() logs in immediately after TLS setup.
// After: FTP helper verifies the control TLS peer before sending credentials.
await client.useTLS(secureOptions); // explicit FTPS; implicit uses connectImplicitTLS
// The verified TLS handshake above rejects untrusted or changed certificates.
await client.login(draft.user, draft.password);
```

## Concerns / Open Questions

- Unpinned FTPS uses system trust and hostname validation; a pin uses the saved leaf as its trust anchor and checks its fingerprint. The probe is only for displaying a certificate after verification fails and never logs in. Data sockets inherit verified TLS options; resumed sessions derive from verified connections, while fresh handshakes must pass the same checks.
- FTPS implicit support must be tested independently; do not silently fall back to plain FTP. System validation reflects Node's configured CA store. A cert may change between a failed test and a new test: trust only the displayed fingerprint, then reconnect and compare.
- This task stops at the service skeleton. BT-109 owns provider registration, home resolution, data operations, and per-write authorization; BT-110 owns watches; BT-111 owns end-to-end tree verification and release prep. No customer or other external test servers.

## Acceptance Criteria

- [ ] The manifest, permission boundaries, 18 complete translated packs, version/changelog, scaffold and local licenses match the plan; board runs without a CDN or runtime `node_modules`.
- [ ] Draft test works for plain FTP and explicit/implicit FTPS; empty passwords and anonymous login are supported. Errors are coded and safe; no secret appears in records, UI logs or service logs.
- [ ] Code review confirms the system-valid path uses default CA and hostname checks; self-signed certificate is refused before authentication and displays SHA-256 and certificate details; explicit trust saves its fingerprint and public PEM, retest succeeds, and a changed certificate warns and fails even if otherwise valid. Trust is cleared when endpoint/protocol changes. Control and data channels use the same verified TLS options, including fresh and resumed data handshakes.
- [ ] Add/edit/delete, secret clear, validation, plain FTP warning and default-read-only toggle work; `refreshTree` failures retain the saved value and offer retry. Open is prepared but disabled pending BT-109; no credential is passed in tree config.
- [ ] Bundle external-import audit and clean-checkout load/connection check pass. `ui.log` is clean, including CSP and secrets.
- [ ] Claude runs all manual checks **only** on the existing `persephone-vm` server at `172.22.0.50`: vsftpd port 21 (plain and explicit FTPS), port 990 (implicit FTPS), passive ports 40000–40100, self-signed `/etc/vsftpd-test/test.crt`, user `ftptest` with `docs/`; Claude holds the credential. Test add/edit/delete, empty/anonymous password handling, unreachable/timeout/auth errors, self-signed trust and replacement after regenerating the VM certificate, implicit FTPS, and writable refresh/error behavior. Once BT-109 provides data operations, verify TLS data session resumption and a fresh handshake with mismatch there. Compare fingerprints on the VM with `openssl x509 -in /etc/vsftpd-test/test.crt -noout -fingerprint -sha256`. Use only throwaway data and capture no secrets. Do not install a test CA or change the Windows host trust store; cover the system-valid path by code review. Open-tree integration is deferred to BT-109; record actual results and limitations here. No other server is permitted.
- [ ] Run the board through Persephone MCP `boards.openBoard`, page editor reload, `window.screen.snapshot()` and screenshot; inspect `boards/ftp/ui.log`. Record commands and results below.

## Notes

- Read `CLAUDE.md`, the full BT-108 plan, and the live boards and services guides. The MCP scaffold operation succeeded and retained its starter `board-base.css`.
- Implemented the connections UI/storage, test service, staged TLS client, unauthenticated certificate probe and trust flow, docs, and all 18 hand-authored language packs. Locale JSON/key/placeholder parity passed (18 packs, 65 keys).
- The initial offline npm install returned `ENOTCACHED`. Claude subsequently installed the pinned inputs and built the bundle with the import audit passing. An isolated board copy outside `node_modules` loaded the bundle successfully and exported `Client` as a function; `node --check` passed for the service and its local imports. No server was contacted.
- The installed basic-ftp package contains `LICENSE.txt` but no `NOTICE.txt` despite the README referencing it. Copied its MIT license, included a local Apache 2.0 license and recorded the available parser attribution. The missing upstream notice still needs inspection before release.
- `boards.openBoard` and a subsequent MCP `pages` read did not return within the tool wait window; no live UI screenshot or `ui.log` review was completed. No server or VM was contacted.
- No changes were made to Persephone, `boards/ssh/`, publishing manifests, or release state. BT-111 screenshot remains intentionally absent.
- No changes needed to the Persephone repo, `boards/ssh/`, `boards-manifest.json`, or any `versions-manifest.json` for BT-108. Publishing manifests are generated by the release automation.

## Files Changed

| File | Planned change |
|---|---|
| `boards/ftp/board-manifest.json`, `CLAUDE.md`, `board-base.css` | Scaffold, identity, permissions and board-specific documentation |
| `boards/ftp/index.html`, `app.js`, `dialog.css`, `lang/*.json` | Connections UI and 18 translations |
| `boards/ftp/scripts/service.mjs`, `connections.mjs`, `tls.mjs` | Draft tests, storage validation, certificate checks |
| `boards/ftp/scripts/build-basic-ftp.mjs`, `package.json`, `package-lock.json` | Pinned, reproducible audited bundle of unmodified basic-ftp |
| `boards/ftp/lib/basic-ftp.bundle.cjs`, `lib/VERSION.txt`, license/notice files, `THIRD-PARTY-NOTICES.md` | Vendored runtime and attribution |
| `boards/ftp/README.md`, `WHATS-NEW.md` | User guidance and 1.0.0 changelog |
| `doc/tasks/BT-108-ftp-board-connections/README.md`, `doc/active-work.md` | Task plan and active dashboard |

## Live verification (Claude, 2026-11-28, persephone-vm vsftpd only)

- Service `op: "test"`: plain FTP ok; explicit FTPS unpinned → `tls-untrusted` with subject/issuer/validity and SHA-256 matching `openssl x509 -fingerprint -sha256` on the VM; wrong password → `auth-failed`; explicit (21) and implicit (990) FTPS with the pin → ok; a self-consistent pin of a different certificate → `cert-changed` with the server's real fingerprint; a pin whose sha256 does not match its PEM → `invalid-connection`.
- Page: add form, Test → certificate panel, Trust → confirm → automatic retest ok → Save; the list shows "Certificate trusted" and Open disabled pending BT-109. `ui.log` has no secret.
- Fixed during verification (Claude): language packs were nested objects instead of `{ "messages": { "flat.key": … } }` (all 18 flattened); `app.js` never applied `data-i18n` labels; `useDefaultSettings()` was not awaited, so `close()` rejected it and the unhandled rejection crashed the service process; Trust refused new connections (`endpointChanged(undefined, …)` is always true) — now an unsaved endpoint keeps the pin on the form until Save, and the unused `errors.trustSaveFirst` string was removed; long fingerprints now wrap in the confirm dialog and test panel.
- Not verified: system-CA-valid certificates (no CA may be installed on the Windows host); data-channel TLS with the pin is exercised in BT-109.
- Upstream `basic-ftp` 6.2.6 references a `NOTICE.txt` that its npm package does not ship; the Apache-2.0 license and source attributions are vendored.

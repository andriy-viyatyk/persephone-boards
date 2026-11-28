# BT-103: SSH board and connections page

## Status

**Status:** Implemented, unreviewed  
**Priority:** High  
**Board id:** `ssh`  
**Started:** 2026-11-28  
**Completed:** —

Implementation note: the connections UI, variable-store handling, service request, build recipe, language packs, and bundled dependency license notices are written. The generated `lib/ssh2.bundle.cjs` is intentionally pending Claude's `node scripts/build-ssh2.mjs` run because esbuild cannot spawn in this sandbox. Persephone bridge 1.67.0 APIs are not present in the running 5.0.24 app; delete and refresh are feature-checked. The MCP stopped responding after the live `boards.openBoard` request, so the UI and `ui.log` live check remains for Claude. VM verification and BT-107's screenshot remain deferred; no screenshot was created.

## Goal

Create the SSH board's saved-connections page, credential storage, explicit host-key trust, and one-shot connection test. Prepare Open for the tree provider delivered by BT-104; do not implement the provider here.

## Background

- Binding parent: [EPIC-219](https://github.com/andriy-viyatyk/persephone/blob/upcoming-v5.0.24/doc/epics/EPIC-219.md), decisions 1 and 3–8. Test can be developed alongside US-2259 because it sends unsaved credentials; deletion depends on US-2259's page API. BT-104 needs US-2259 and BT-103. US-2260 supplies tree refresh and the Linux agent environment. Both host tasks ship with bridge 1.67.0. BT-103 includes the service skeleton and vendoring, not SFTP operations, polling, or exec fallback. Keep the board on `develop` until the app with bridge 1.67.0 ships.
- `boards/torrent-viewer/board-manifest.json`, `scripts/service.mjs`, `scripts/build-webtorrent.mjs`, `lib/LICENSE`, `lib/VERSION.txt`, and `lang/` are service, bundling, licensing and localization precedents; `boards/speech-to-text/board-manifest.json` is another declared service. The scaffold contains `board-base.css`, `lang/en.json` and i18n wiring. Use the live MCP `guides.agents.boards.index` and linked bridge, services, permissions, integration-tier, languages-and-env, theme-and-assets, lifecycle-and-ui, toolbar-and-footer, files-and-app-access and testing guides, plus `assets/guides/boards/content-providers.md` in the Persephone repository.
- Verified API: page `persephone.service.request(message)` reaches top-level `persephone.service.onRequest(handler)` in a lazily started service; rejections preserve `error.code`. Page `persephone.var.get(name)` and `.set(name, value)` are board-scoped and can wait for a store prompt or reject. US-2259 adds page `persephone.var.delete(name, env?)` and `persephone.var.keys(env?)` (alias of `list`) in bridge 1.67.0; these are planned, not present in the current page router. The administrative `app.boardVars` is not the board page API.
- `persephone.openTree({ type, config, rootPath, title? })` requires bridge 1.65.0, a valid absolute POSIX provider path, and an accepted tree declaration owned by the caller; config is persisted JSON. Same type/config/root focuses the existing page, as confirmed in `src/renderer/api/boards/board-tree-page.ts`; it does not refresh it. Planned US-2260 adds page `persephone.refreshTree({ type, config, rootPath? })` in bridge 1.67.0, re-listing the root of every open caller-owned tree matching type and config, optionally filtered by rootPath, without focusing it.
- Pin [ssh2 1.17.0](https://github.com/mscdex/ssh2/tree/v1.17.0), MIT; its [package manifest](https://github.com/mscdex/ssh2/blob/v1.17.0/package.json) identifies runtime dependencies and optional native packages. Its [hostVerifier](https://github.com/mscdex/ssh2/blob/v1.17.0/README.md) receives the raw host key when `hostHash` is omitted; `utils.parseKey()` gives its type. Hash raw key bytes with SHA-256 and encode OpenSSH-style `SHA256:` plus unpadded base64. The [optional native crypto load](https://github.com/mscdex/ssh2/blob/v1.17.0/lib/protocol/crypto.js) is guarded; enforce and exercise the pure-JS fallback.

## Implementation Plan

- [x] Manifest change from the scaffold's disabled service to the requested service (retain its other fields):

  ```json
  // Before: "permissions": { "service": false }, with no service entry
  // After:
  "permissions": { "service": true, "fileSystem": false, "network": false },
  "service": "scripts/service.mjs"
  ```

  This is an illustrative fragment, not a complete JSON file; preserve all scaffold permission keys.
- [x] On `develop`, use the running Persephone MCP `call` with path `boards.createBoard` and args `["ssh", "C:/projects/persephone-boards/boards"]` at implementation time. Do not manually create the board folder. Read MCP `version` then set `minAppVersion` to that running app version for this new board; it was `5.0.24` when this plan was verified, but re-read at implementation. BT-107 must set the actual release containing bridge 1.67.0 before publication. The scaffold had already been created; the MCP reported version `5.0.24`. Rewrote scaffold `boards/ssh/CLAUDE.md` with board-specific notes.
- [x] In `boards/ssh/board-manifest.json`, keep scaffold identity fields and set `name: "SSH"`, version `1.0.0`, `service: "scripts/service.mjs"`, `minBridgeVersion: "1.67.0"` for the planned US-2259 and US-2260 APIs, and `languages: { "folder": "lang", "default": "en" }`. Use `permissions.service: true`; leave `execute`, `fileSystem`, `network`, `appScripting`, `openExternal` and other unused permissions false. Service Node filesystem and networking use ordinary OS privileges; page bridge file and network grants do not sandbox that process. If implementing a page file-picker, add `fileSystem: "board"` for picked files; otherwise use a typed key path. Theme CSS variables need no `themes` permission. BT-104 owns the eventual `{ "type": "ssh/connection", "schemes": ["ssh"], "tree": true }` content-provider declaration and registration; use that exact stable type and config contract in both tasks.
- [x] Build `boards/ssh/index.html`, `app.js`, and CSS from the scaffold with vanilla HTML/JS, `board-base.css`, `.p-*` controls and `--p-*` theme tokens. Provide accessible labels, keyboard focus, empty/error/loading states and a nonblocking native `<dialog>` with `dialog.css` for add/edit/delete confirmation. Localize UI strings through `persephone.i18n.t` and `lang/en.json`; provide the same language-pack coverage as `torrent-viewer/lang/`, with English fallback. List connections; add, edit, delete, Test, Trust and Open. Fields: name, host, integer port 1–65535 (default 22), user, auth method `agent` / `key` / `password`, key path and optional passphrase for key, password for password auth, start folder, Writable switch (default false, editable later). Mask secrets; distinguish unchanged secret from explicitly cleared input. Validate required fields and never display stored secrets in lists.
- [x] Persist only in board vars. `SSH_CONNECTIONS` is a JSON array of `{ id, name, host, port, user, authMethod, keyPath, startFolder, writable, hostKey: { algorithm, sha256 } | null }`. Generate a stable UUID for each new record, retain it on edits; uppercase the UUID with hyphens replaced by underscores for var names `SSH_<ID>_PASSWORD` and `SSH_<ID>_PASSPHRASE`. Do not store credentials in the array, page descriptors, board files, logs, URLs or localStorage. On edit load only the applicable secret via `persephone.var.get`; preserve a blank unchanged field unless the user explicitly clears it. Clear obsolete secrets when changing auth method.
- [x] Deletion: after confirmation, call `persephone.var.delete` for both secret keys (idempotently), then remove the record and persist the array. Use deletion also for explicitly cleared or obsolete secrets. During development before US-2259 lands, guard with `typeof persephone.var.delete === "function"`; if unavailable, disable the dependent operation and explain that bridge 1.67.0 is required, preserving the record and secrets. If any operation rejects, show a visible storage error and Retry; retain enough pending state to finish idempotently, do not claim deletion or save success prematurely. For multi-var saves, write secrets first then the record, surface partial failures and permit retry; never silently discard user input. Handle malformed JSON without overwriting it. A store prompt may take indefinitely; display waiting state and allow retry after rejection.
- [x] Test uses the current form values, including unsaved password/passphrase and previously saved fingerprint, via `await persephone.service.request({ op: "test", connection: formValues })`. Do not persist on Test. Disable duplicate requests, show coded errors, and display the fingerprint separately from authentication status. Trust is an explicit page action, never automatic: confirm a new or changed fingerprint, persist only the fingerprint returned for the same current host/port and form revision, and invalidate pending results when relevant fields change. A changed fingerprint must warn and require explicit replacement. Never send credentials before the user has explicitly trusted a new or changed key: first Test captures the key and stops before authentication; Trust records it, then a second Test verifies and authenticates. A changed key returns a coded mismatch with the observed fingerprint for review, without authenticating.
- [x] Implement `boards/ssh/scripts/service.mjs` with `persephone.service.onRequest` and an `op: "test"` branch. Validate inputs; use the vendored `Client` and `utils` from `../lib/ssh2.bundle.cjs`, `node:fs/promises` for the private key, and `node:crypto` for fingerprint. Configure `hostVerifier` on every connection; compare algorithm and hash to the saved value before returning true. When absent/mismatched, capture the fingerprint and reject the handshake; return a coded `host-key-untrusted` / `host-key-changed` result carrying the observed fingerprint without logging raw key or secrets. On trusted match, connect once with agent, key + optional passphrase, or password; close on ready, error, timeout and shutdown. Return `{ ok: true, fingerprint: { algorithm, sha256 }, banner? }` after successful auth; return structured `{ ok: false, code, fingerprint? }` for `auth-failed`, `host-unreachable`, `timeout`, `host-key-untrusted`, `host-key-changed`, and invalid key/agent failures. Catch service lifecycle rejections separately. Set an explicit SSH timeout below the service request deadline; never log input, private keys, passwords, passphrases, or raw library error strings that could include them. No keyboard-interactive, 2FA, SFTP, or exec here.
- [x] Agent selection: Windows `\\\\.\\pipe\\openssh-ssh-agent`; Linux/macOS `process.env.SSH_AUTH_SOCK`. US-2260 passes `SSH_AUTH_SOCK` through the Linux service environment allowlist. Show an actionable agent-unavailable error if the pipe or socket is missing or inaccessible; key/password remain usable. The service reads the selected key path directly under the user's OS account.
- [x] Open uses only a saved, trusted connection. Contract shared with BT-104:

  ```js
  await persephone.openTree({
    type: "ssh/connection", config: { connectionId: connection.id },
    rootPath: connection.startFolder || "/", title: connection.name,
  });
  ```

  Validate `startFolder` as `/` or absolute POSIX path without empty, `.`, `..`, backslash or NUL segments. Define `/` as the provider's remote home root when start folder is empty; BT-104 must implement that mapping and encode file links as `ssh://<connection-id>/<path>` without host or secrets. Before BT-104, keep Open visible but disabled with “Remote browsing available after the SSH tree provider is installed”; do not claim it opened. When BT-104 adds the declaration and registration, enable it and catch/display ownership or service errors. An unknown connection id must fail, never become a hostname.
- [x] Writable toggle saves the record immediately, then calls US-2260's `await persephone.refreshTree({ type: "ssh/connection", config: { connectionId: connection.id } })` to re-list roots of matching caller-owned open trees without focusing them. Catch and visibly report refresh errors, distinguishing the saved setting from the failed refresh and offering retry. BT-104 must reread writable and reject every write regardless of stale UI. Test this end-to-end after BT-104 and US-2260.
- [ ] Optional only: a service request reads `~/.ssh/config` using Node `os.homedir()` and `fs.readFile` under the service's OS privileges (`service: true`; no page `fileSystem` grant needed). Offer literal `Host` aliases as form prefills for `HostName`, `User`, `Port`, `IdentityFile`; skip wildcards, negation, includes, `Match`, `ProxyJump` and unsupported expansion, explain partial support, never edit config or `known_hosts`. If unavailable, show a recoverable message and allow manual entry. Do not rely on config for agent socket forwarding.
- [ ] Vendor offline into `boards/ssh/lib/`. At implementation, run the following PowerShell commands from the repo root on a network-enabled machine (Codex's sandbox may have no network). These install only build inputs in the ignored board `node_modules`; lock exact transitive versions in `package-lock.json` and commit the lock and build script, not `node_modules`:

  ```powershell
  Set-Location C:/projects/persephone-boards/boards/ssh
  npm init -y
  npm install --save-exact --ignore-scripts --omit=optional ssh2@1.17.0
  npm install --save-dev --save-exact --ignore-scripts esbuild@0.28.2
  node scripts/build-ssh2.mjs
  ```

  Create `scripts/build-ssh2.mjs` before running the final command. Use esbuild `build({ entryPoints: ["node_modules/ssh2/lib/index.js"], bundle: true, platform: "node", format: "cjs", outfile: "lib/ssh2.bundle.cjs", external: ["cpu-features", "*.node"], metafile: true })`. Omit optional packages and scripts to prevent native builds; ensure native requires are guarded and cannot load any `.node` file, use JS fallback; inspect the metafile and emitted code for other bare runtime imports and bundle or replace them with relative committed assets. Preserve Node built-ins only as external runtime dependencies. `import ssh2 from "../lib/ssh2.bundle.cjs"; const { Client, utils } = ssh2;` in the service. Copy `node_modules/ssh2/LICENSE` to `lib/LICENSE`; include licenses and notices for every bundled transitive dependency in `lib/` and exact versions/build instructions in `lib/VERSION.txt`. Lock and audit the bundle inputs. If esbuild's binary is unavailable because installation scripts were suppressed, run `node node_modules/esbuild/install.js` on the network-enabled machine before bundling.
- [ ] Before release, load the committed entry and exercise the pure-JS client from a clean checkout outside every `node_modules` tree, with no installed dependencies; test against `persephone-vm` only. Verify both import and a real connection, and confirm no `.node` is present or resolved. Create `boards/ssh/WHATS-NEW.md` with `## 1.0.0` and concise entries matching the manifest version. Add a non-personal `screenshot.png` and bare manifest filename when available (BT-107 covers release capture); never edit generated catalog/version manifests. Use `boards.openBoard`, `pages[<id>].editor.reload()`, `window.screen.snapshot()` and screenshot; inspect `boards/ssh/ui.log` for errors and leaked secrets.

## Concerns

- US-2259 supplies page var deletion and keys; US-2260 supplies scoped tree refresh and Linux `SSH_AUTH_SOCK` propagation. These are planned bridge 1.67.0 dependencies, not current APIs; verify them once the host tasks land before completing integration and publishing.
- The service request deadline and host-key-first flow must leave enough time for a user to trust separately; no prompt may block the service. A failed authentication can still return the already verified fingerprint without disclosing secrets.
- A fresh Test with unknown fingerprint intentionally stops before authentication. Do not interpret the fingerprint-only response as a successful login. Authentication is checked on the next Test after Trust.
- Board dependencies are bundled locally, but SSH itself necessarily uses a network. Never test customer servers: use only `persephone-vm` and containers on it. Do not publish before the epic's bridge release.

## Acceptance Criteria

- [x] Scaffold, manifest, theme-aware accessible connections UI and language packs follow the plan; no board data or credentials are written inside `boards/ssh/`.
- [ ] Add/edit/delete, defaults, persistence across reload, secret replacement/clearing, failure/retry and malformed store handling work. Deletion removes both secret vars idempotently before removing the record; pre-US-2259 development handles the missing API visibly.
- [ ] Against `persephone-vm` only: create a connection using values that work with host `ssh persephone-vm`, Test unknown key, compare fingerprint independently with `ssh-keyscan`/`ssh-keygen` for that VM, Trust, retest with the available agent or key and, if a VM password is available, password. Confirm success, wrong auth, unreachable host, timeout, and changed-key warning without connecting to any other server; simulate error paths locally if necessary. No test may accept a changed key or send credentials before Trust.
- [ ] Edit host/port invalidates stale trust; Writable defaults off and persists when toggled. After BT-104 and US-2260, verify refresh re-lists every matching root without focusing it, updates read-only controls, reports failures, and the service refuses all writes immediately after disabling Writable.
- [x] Open is wired to the documented descriptor and accurately disabled until BT-104; after BT-104, verify saved ID-only descriptor, restore and unknown-ID failure.
- [ ] Bundle and all runtime licenses are committed; clean-checkout, no-`node_modules`, no-native-add-on load and VM connection succeed. Agent-unavailable is explicit when the pipe or socket is missing or inaccessible; verify Linux agent propagation after US-2260.
- [ ] `ui.log` has no CSP errors or secrets; page assets and libraries use no CDN. The VM is the only network target during manual verification.
- [x] `WHATS-NEW.md` and manifest versions agree; board remains on `develop` until the EPIC-219 publication prerequisite is met.

## Files Changed

| File | Planned change |
|------|----------------|
| `boards/ssh/board-manifest.json` | New scaffold identity, service, permissions, versions and language declaration. |
| `boards/ssh/index.html`, `app.js`, `board-base.css`, `dialog.css`, `lang/*.json` | Scaffold-based connections UI, themed controls and translations. |
| `boards/ssh/scripts/service.mjs`, `scripts/build-ssh2.mjs` | One-shot service test and reproducible vendoring build. |
| `boards/ssh/lib/ssh2.bundle.cjs`, `lib/LICENSE`, `lib/VERSION.txt`, transitive license files | Self-contained runtime and notices. |
| `boards/ssh/package.json`, `package-lock.json` | Exact build dependencies and lock; never ship or rely on `node_modules`. |
| `boards/ssh/CLAUDE.md`, `WHATS-NEW.md` | Board-specific author notes and matching initial release history. |
| `boards/ssh/screenshot.png` | Non-personal catalog image when captured, with manifest declaration. |
| `doc/active-work.md`, `doc/tasks/BT-103-ssh-board-connections/README.md` | Planning dashboard and this task document. |

No changes in this task: Persephone repository (US-2259 and US-2260 are separate host tasks), `boards-manifest.json`, any `versions-manifest.json`, BT-104 provider implementation, `known_hosts`, or user SSH config.

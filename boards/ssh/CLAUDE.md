# SSH board

This board keeps saved SSH connection profiles, credentials in Persephone's board variable store, and explicit host-key trust. Its background service tests SSH authentication and provides trusted SFTP-backed trees and editable remote files. Every reconnect verifies the explicitly trusted host key, and every write re-reads connection authorization from the variable store.

## Key files

- `board-manifest.json` declares identity `Persephone/SSH`, bridge 1.68.0, language packs, the service, and its permissions.
- `index.html`, `app.js`, `dialog.css`, and `lang/` implement the connections page: a full-width top
  panel and an av-grid of connections (`lib/av-grid.*`, 2.14.0). Double-click opens the tree, or the
  editor with a test when the host key is not trusted yet. The context menu has Open, Edit, Test
  connection, the writing toggle, Copy and Delete. Column order and widths are saved in
  `persephone.storage` under `grid-layout`.
- `scripts/service.mjs` registers the `ssh/connection` content and tree providers, handles `op: "test"` and `op: "home"`, and imports only `../lib/ssh2.bundle.cjs` at runtime. `scripts/sessions.mjs` selects one session-bound SFTP or exec backend after authentication; `sftp-ops.mjs` and `exec-ops.mjs` implement its file operations.
- `scripts/terminal.mjs` provides the `terminal@1` methods and remote PTY channel, holding an
  existing pooled SSH lease for each shell. `scripts/terminal-integration/bash.sh` is vendored
  from Persephone's `assets/terminal-integration/bash.sh` for the 5.0.25 contract. Keep it byte-for-
  byte synchronized with that source (LF line endings) when updating shell integration; it is read
  locally by the service and never uploaded to a remote host.
- `scripts/build-ssh2.mjs` bundles the pinned `ssh2` build inputs and audits external runtime imports.
- `scripts/terminal-resume.mjs` is shared terminal-resume logic (headless screen mirror, session registry and limits, attach validation, `sessions` and `onOwnerReleased` registration). It is an **identical copy** of `boards/kudu/scripts/terminal-resume.mjs`: edit both and check with `cmp`. The mirror (`@xterm/headless`, `@xterm/addon-serialize`, `@xterm/addon-unicode11`) is bundled into `lib/xterm-mirror.bundle.cjs`; rebuild with `npm run build:mirror` (`scripts/build-xterm-mirror.mjs`, `scripts/xterm-mirror-entry.cjs`).
- `lib/` contains the generated self-contained runtime, version information, and third-party licenses.

## Data and security

`SSH_CONNECTIONS` contains profile metadata and a trusted host fingerprint, never credentials. Passwords and key passphrases use `SSH_<UUID_WITH_UNDERSCORES>_PASSWORD` and `_PASSPHRASE` variables. The service rejects unknown or changed host keys before SSH user authentication. It does not log host keys, credentials, or raw library errors. Key paths are read by the service under the user's OS account.

Tree descriptors use type `ssh/connection` and `{ connectionId }` config; content URLs are self-contained `ssh://<connection-id>/<absolute-path>` links. Empty start folders resolve through the shared SSH session's remote home, while `/` opens the remote filesystem root. Passwords and passphrases are loaded from variables only when a new authenticated session is established. Writes use exclusive sibling `.tmp` files and replace targets at commit; a crash can leave a stray `.tmp`, and servers without OpenSSH POSIX rename use a non-atomic `.bak` fallback.

## Remote file watches

The `ssh/connection` content provider watches open files by polling SFTP metadata every two seconds. Equivalent links share a path watch and one connection lease; the lease keeps the shared SSH/SFTP session open while any file on that connection is watched. After the last listener closes, the normal 60-second idle disconnect resumes. The baseline compares existence, byte size, and SFTP `mtime` (seconds); observed changes, deletion, and recreation emit the provider's `change` event. Transient failures back off to 60 seconds, while host-key and authentication failures pause until a successful foreground operation. Reconnects reload the saved connection and credentials and enforce its current host-key trust.

Both buffered and chunked saves suppress polling for the target during publication, then refresh its metadata baseline after a successful rename. A failed baseline refresh does not fail an already completed save. SFTP v3's one-second timestamp resolution can miss same-size edits or delete/recreate cycles with the same metadata between polls.

## Remote folder watches

`scripts/tree-watch.mjs` shares one poller per exact connection id and provider path. It compares
sorted visible entry names, displayed type, size, and mtime, with explicit unknown markers and the
5,000-item truncation state. It uses the selected SFTP or exec backend, follows symlink targets as
`treeList` does, and polls every 10 seconds. Transient failures back off to 60 seconds; host-key and
authentication failures pause until a successful foreground operation resumes the folder watches.
Only folders the active Explorer subscribes to are polled. The service stops tree watches before
session shutdown, invalidating late results and releasing each connection watch reference.

## Remote terminal provider

The `terminal@1` provider exposes saved IDs and display names only. It re-reads connection storage
on each open, verifies the trusted host key through `acquireSession()`, and keeps one active pool
lease until the terminal channel closes. Do not close the shared SSH client for a terminal event.

### Terminal resume

A session opened by a board page (the service gets `info.ownerKey`) survives a `channel-detached` close: the shell stream and the lease keep running and a headless mirror (fed from `queueOutput`) keeps the screen. `sessions()` lists the owner's sessions and `attach({ sessionId, cols, rows })` replays the screen as `output` chunks, then streams live. A consumer `close()` still ends the session; `persephone.service.onOwnerReleased` ends every session of the page. The `busy` and `no-session` error texts are fixed English strings (the Terminal board maps the codes). Callers without an owner key get the old behaviour with no mirror.
Shell access can modify the server even when the Explorer tree is read-only.

The bash rcfile is inlined into a PTY exec command; no remote setup file is created. Integration
startup waits up to five seconds for OSC 133 A and preserves buffered bytes whether the marker
arrives or times out. The markers are cooperative. A PTY close requests hangup of the attached
shell, but detached processes or processes that ignore hangup may survive.

## Servers without SFTP

After SSH authentication and trusted host-key verification, the service selects the exec backend only when ssh2 reports the exact SFTP subsystem rejection or a numeric exit while establishing SFTP. Other connection and SFTP setup failures stay failures. The fallback needs a POSIX `sh`, `cat`, `find` with NUL-capable `-printf` or shell globbing, a supported `stat` flavor, `dd` with byte offsets or `tail -c`/`head -c` plus `mkfifo`, and `mv`, `rm`, `mkdir`, `rmdir`, and `chmod`. The service probes the metadata, range, and move options it uses and fails safely when a required operation is unsupported.

Exec paths must be absolute and cannot contain NUL, CR, or LF. Listing skips names that cannot be represented; SFTP keeps its existing path rules. Staged writes use exclusive sibling `.tmp` files and raw stdin bytes. A process crash can leave a temporary file, and closing an exec channel during cancellation cannot guarantee the remote process stopped or undo an already completed rename. Without `mv -T`, replacement checks that the target is not a directory before `mv`; a concurrent directory creation can still race that check. Recursive deletion uses one `rm -rf`, so cancellation or failure can leave a partial deletion and writable revocation cannot interrupt a running remote delete. Never retry an uncertain mutation automatically. BusyBox and BSD utility combinations remain unverified until separately exercised.

## Build and live check

From this directory, run `node scripts/build-ssh2.mjs` after the pinned dev dependencies are installed. The generated bundle is required for the board to load and is committed as an ordinary board asset. Before release, verify it from a clean checkout with no `node_modules`, exercise the pure-JavaScript SSH client against `persephone-vm` only, and check `ui.log` for errors or leaked secrets. Run the Board through Persephone's MCP with `boards.openBoard`, the page editor reload/snapshot/screenshot methods, and inspect `boards/ssh/ui.log`.

This board requires bridge 1.67.0 for `persephone.var.delete`, service variables, tree refresh, and the Linux agent socket environment. The UI feature-checks tree refresh and reports when the host API is unavailable. Claude should verify watches against `persephone-vm` after the bridge and US-2260 changes land; do not use another SSH host for board acceptance.

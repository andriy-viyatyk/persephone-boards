# SSH board

This board keeps saved SSH connection profiles, credentials in Persephone's board variable store, and explicit host-key trust. Its background service tests SSH authentication and provides trusted SFTP-backed trees and editable remote files. Every reconnect verifies the explicitly trusted host key, and every write re-reads connection authorization from the variable store.

## Key files

- `board-manifest.json` declares identity `Persephone/SSH`, bridge 1.67.0, language packs, the service, and its permissions.
- `index.html`, `app.js`, `dialog.css`, and `lang/` implement the connections page.
- `scripts/service.mjs` registers the `ssh/connection` content and tree providers, handles `op: "test"` and `op: "home"`, and imports only `../lib/ssh2.bundle.cjs` at runtime. Focused sibling modules own connection variables, paths, sessions and SFTP calls.
- `scripts/build-ssh2.mjs` bundles the pinned `ssh2` build inputs and audits external runtime imports.
- `lib/` contains the generated self-contained runtime, version information, and third-party licenses.

## Data and security

`SSH_CONNECTIONS` contains profile metadata and a trusted host fingerprint, never credentials. Passwords and key passphrases use `SSH_<UUID_WITH_UNDERSCORES>_PASSWORD` and `_PASSPHRASE` variables. The service rejects unknown or changed host keys before SSH user authentication. It does not log host keys, credentials, or raw library errors. Key paths are read by the service under the user's OS account.

Tree descriptors use type `ssh/connection` and `{ connectionId }` config; content URLs are self-contained `ssh://<connection-id>/<absolute-path>` links. Empty start folders resolve through the shared SSH session's remote home, while `/` opens the remote filesystem root. Passwords and passphrases are loaded from variables only when a new authenticated session is established. Writes use exclusive sibling `.tmp` files and replace targets at commit; a crash can leave a stray `.tmp`, and servers without OpenSSH POSIX rename use a non-atomic `.bak` fallback.

## Build and live check

From this directory, run `node scripts/build-ssh2.mjs` after the pinned dev dependencies are installed. The generated bundle is required for the board to load and is committed as an ordinary board asset. Before release, verify it from a clean checkout with no `node_modules`, exercise the pure-JavaScript SSH client against `persephone-vm` only, and check `ui.log` for errors or leaked secrets. Run the Board through Persephone's MCP with `boards.openBoard`, the page editor reload/snapshot/screenshot methods, and inspect `boards/ssh/ui.log`.

This board requires bridge 1.67.0 for `persephone.var.delete`, service variables, tree refresh, and the Linux agent socket environment. The UI feature-checks tree refresh and reports when the host API is unavailable. Claude should verify the provider against `persephone-vm` after the bridge and US-2260 changes land; do not use another SSH host for board acceptance.

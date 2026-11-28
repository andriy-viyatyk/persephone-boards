# SSH board

This board keeps saved SSH connection profiles, credentials in Persephone's board variable store, and explicit host-key trust. Its service performs one-shot SSH authentication checks. BT-104 will add the remote tree provider; until then, Open stays visible and disabled.

## Key files

- `board-manifest.json` declares identity `Persephone/SSH`, bridge 1.67.0, language packs, the service, and its permissions.
- `index.html`, `app.js`, `dialog.css`, and `lang/` implement the connections page.
- `scripts/service.mjs` handles `op: "test"` and imports only `../lib/ssh2.bundle.cjs` at runtime.
- `scripts/build-ssh2.mjs` bundles the pinned `ssh2` build inputs and audits external runtime imports.
- `lib/` contains the generated self-contained runtime, version information, and third-party licenses.

## Data and security

`SSH_CONNECTIONS` contains profile metadata and a trusted host fingerprint, never credentials. Passwords and key passphrases use `SSH_<UUID_WITH_UNDERSCORES>_PASSWORD` and `_PASSPHRASE` variables. The service rejects unknown or changed host keys before SSH user authentication. It does not log host keys, credentials, or raw library errors. Key paths are read by the service under the user's OS account.

Tree descriptors use type `ssh/connection` and `{ connectionId }` config. Empty start folders map to `/`; BT-104 owns the provider's remote-home mapping. No content-provider declaration is present yet.

## Build and live check

From this directory, run `node scripts/build-ssh2.mjs` after the pinned dev dependencies are installed. The generated bundle is required for the board to load and is committed as an ordinary board asset. Before release, verify it from a clean checkout with no `node_modules`, exercise the pure-JavaScript SSH client against `persephone-vm` only, and check `ui.log` for errors or leaked secrets. Run the Board through Persephone's MCP with `boards.openBoard`, the page editor reload/snapshot/screenshot methods, and inspect `boards/ssh/ui.log`.

This board requires bridge 1.67.0 for `persephone.var.delete`, tree refresh, and the Linux agent socket environment. Those host APIs are not available in Persephone 5.0.24; dependent actions are feature-checked in the UI.

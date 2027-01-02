## 2.0.0

- New look, the same as in Persephone 5.0.28, rebuilt with persephone-ui-kit.
- Each connection has its actions in its row: Explorer, terminal, edit, and a menu with the rest. Enter opens it, F2 edits it, Delete deletes it.
- Search in all connections, columns can be hidden, and the sorting is remembered as well as order and widths.
- The form says at each field what is wrong with it.
- A server key is trusted in the form, and the test goes on by itself. For a key that has changed, both fingerprints are shown. Nothing is stored before you save.
- Opening a connection whose server key isn't trusted, or has changed, leads to the test at once.
- After a change in the form, open trees are refreshed too.
- A connection that was added in another window meanwhile isn't lost when this one saves.

## 1.1.0

- Added a trusted remote terminal provider for saved SSH connections.
- **Open Terminal** in a connection's context menu opens a Terminal page on that server.
- Terminal sessions keep running while their page is moved to another window or the board reloads, and reconnect with their screen and scrollback.

## 1.0.0

- First release: saved SSH connections with agent, private key or password authentication, stored in Persephone's variables.
- Explicit host-key trust: the first test shows the fingerprint; unknown or changed keys are refused.
- Remote folders open as Explorer trees; files open, edit and save back with permissions kept.
- Per-connection "Allow changes" switch, off by default; read-only connections refuse every change.
- Open remote files update when they change on the server.
- Open roots and expanded Explorer folders refresh when remote entries change.
- Servers without SFTP work through standard shell commands.

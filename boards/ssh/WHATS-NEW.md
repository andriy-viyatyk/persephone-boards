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

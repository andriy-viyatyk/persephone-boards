# What's New — Shortcut Viewer

## 1.0.0

- First release: a read-only viewer for Windows shortcuts (`.lnk`). It shows what the Properties dialog's Shortcut tab shows (target, arguments, start-in folder, shortcut key, run mode, comment, icon, run as administrator), plus the target's saved size, times and attributes, the drive and network location, the shell item path, taskbar properties (AppUserModelID), link tracking IDs, console settings and installer (MSI) data.
- Parses the file in the board itself; it needs no permissions and never runs the shortcut's target.

# What's New — Shortcut Viewer

## 2.0.0

- New look, the same as in Persephone 5.0.28, rebuilt with persephone-ui-kit: the shortcut and its target at the top, and everything in it below in two columns, or in one in a narrow window.
- A warning when the arguments have more than the Properties dialog of Windows shows, or a long gap. Commands can be hidden this way.
- Characters that nobody sees, or that turn the text around, are shown with their numbers in paths, names and arguments.
- Every path, name and number can be copied.
- Shortcuts to pages of the Control Panel, to apps and to what is in the folder of the user show the names of all their items.
- The colors of a console window, and the number of bytes that stand after the end of the shortcut, which Windows ignores.
- Known folders also have a name where the file has only their number.
- Reload keeps the place in the page.
- Fixed: shortcuts that were made before Windows 8.1 showed short names, such as FIELDN~1, in place of the long ones.
- Fixed: a folder on a network share had the name of its computer twice in the path.
- Fixed: paths with letters that aren't western, such as Cyrillic, were unreadable when the shortcut has them only in the code page of its computer.
- Fixed: WebDAV, NFS and Remote Desktop weren't recognized as network providers, and three properties of the taskbar had wrong names.
- Fixed: a damaged item list hid also the items before the damage.

## 1.0.0

- First release: a read-only viewer for Windows shortcuts (`.lnk`). It shows what the Properties dialog's Shortcut tab shows (target, arguments, start-in folder, shortcut key, run mode, comment, icon, run as administrator), plus the target's saved size, times and attributes, the drive and network location, the shell item path, taskbar properties (AppUserModelID), link tracking IDs, console settings and installer (MSI) data.
- Parses the file in the board itself; it needs no permissions and never runs the shortcut's target.

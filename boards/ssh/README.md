# SSH board

Browse and edit files on SSH servers from Persephone's Explorer.

The board page keeps a list of saved connections. **Open** on a connection shows the remote folder
as an Explorer tree; files open in ordinary Persephone pages and save back to the server.

## Connections

- **Add connection** asks for a name, host, port, user and one authentication method: the SSH
  agent, a private key file (with an optional passphrase), or a password. The remote start folder
  is optional: leave it empty to start in the remote home folder, or give an absolute path such as
  `/srv/app`.
- **Test connection** checks that the server is reachable and that authentication works. The first
  test of a new server shows its host key fingerprint and stops there. Compare it with the
  fingerprint the server's administrator gives you (or `ssh-keygen -lf` on the server), choose
  **Trust key**, then test again. The board never connects to a server whose key you have not
  trusted, and it refuses a server whose key has changed until you trust the new one.
- **Allow changes in this connection** is off by default. While it is off the tree is read-only:
  you can browse, open and download, but every change is refused. Turn it on to create, rename,
  delete, upload and save files. The switch takes effect at once on open trees.
- **Delete** removes the connection and its saved password or passphrase.

Connection details are stored in Persephone's variables for this board (`SSH_CONNECTIONS`).
Passwords and passphrases are stored as separate secret variables and never in the board folder.

## Working with remote files

- The tree supports **New File**, **New Folder**, **Rename**, **Delete**, copy and paste to and from
  local trees, and **Download**. The remote home folder and `/` cannot be deleted or renamed.
- Saving writes to a temporary file next to the original and then replaces it, so a failed save
  leaves the original intact. The file keeps its permissions.
- An open file updates when it changes on the server (checked every two seconds). If the file is
  deleted on the server, the page shows it as deleted and keeps your text. Edits made within the
  same second that leave the size unchanged can be missed.
- The open root and expanded folders refresh when files change on the server. Folders are polled
  only while an active Explorer is watching them; collapsing a folder or closing its page stops
  that folder's polling.
- Links have the form `ssh://<connection-id>/<absolute path>`. They identify a saved connection,
  so they only work on a machine where that connection is saved.

## Servers without SFTP

If the server refuses SFTP, the board falls back to running standard shell commands over SSH
(`find`, `stat`, `cat`, `dd`, `mv`, `rm`). This works on typical Linux servers. File names that
contain a line break cannot be shown in this mode.

## Limits

- One connection per saved server is shared by all open trees and files; it closes a minute after
  the last remote page is closed.
- A crash during a save can leave a hidden `.<name>.persephone-<id>.tmp` file next to the target.
- Requires Persephone 5.0.24 or later.

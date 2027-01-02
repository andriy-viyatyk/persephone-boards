# SSH board

Browse and edit files on SSH servers from Persephone's Explorer.

The board page keeps a list of saved connections. **Open Explorer** on a connection shows the remote folder
as an Explorer tree; files open in ordinary Persephone pages and save back to the server.

## Connections

- **Add connection** asks for a name, host, port, user and one authentication method: the SSH
  agent, a private key file (with an optional passphrase), or a password. The remote start folder
  is optional: leave it empty to start in the remote home folder, or give an absolute path such as
  `/srv/app`.
- **Test connection** checks that the server is reachable and that authentication works. The first
  test of a new server shows its host key fingerprint and stops there. Compare it with the
  fingerprint the server's administrator gives you (or `ssh-keygen -lf` on the server), choose
  **Trust key**, and the test goes on. **Save** keeps the key with the connection. The board never connects to a server whose key you have not
  trusted, and it refuses a server whose key has changed until you trust the new one.
- **Allow changes in this connection** is off by default. While it is off the tree is read-only:
  you can browse, open and download, but every change is refused. Turn it on to create, rename,
  delete, upload and save files. The switch takes effect at once on open trees.
- **Delete** removes the connection and its saved password or passphrase.

Connection details are stored in Persephone's variables for this board (`SSH_CONNECTIONS`).
Passwords and passphrases are stored as separate secret variables and never in the board folder.

## Remote terminals

Choose **Open Terminal** in the row of a trusted connection, or in its menu, to open a Terminal page on that server
(this needs the Terminal board, which uses this board as its `terminal@1` provider). Agents can open
the same page through `terminal.session` with the connection's ID or name. Only the saved connection ID
and display name leave this board; credentials stay in the SSH board's variable store. Unknown and changed host
keys remain blocked until you test the connection on this page, verify the fingerprint, and trust
it explicitly.

A remote shell can change files and run commands regardless of the connection's **Allow changes**
tree setting. Treat terminal access as full control of that remote account. Each terminal holds a
lease on the shared SSH session. A terminal keeps running (shell and lease) while its Terminal page is
moved to another window or the board reloads, and reconnects with its screen and scrollback; it ends when
you close its tab, close the Terminal page or its window, or quit Persephone. Closing a terminal ends its attached shell and releases only that
lease; file trees, watches, and other terminals keep the connection alive. After the last lease ends,
the connection follows the normal 60-second idle disconnect.

Shell integration is available for bash. It loads `/etc/profile` and then the first readable
`~/.bash_profile`, `~/.bash_login`, or `~/.profile`, and reports command completion through OSC 133
markers. Unsupported shells and servers that reject or constrain remote exec run without
integration. Closing the terminal asks the server to end its attached shell through PTY hangup;
detached processes and processes or servers that ignore hangup can continue running.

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
- Requires Persephone 5.0.25 or later.

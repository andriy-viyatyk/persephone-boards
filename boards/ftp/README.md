# FTP board

Browse and edit files on FTP and FTPS servers from Persephone's Explorer.

The board page keeps a list of saved connections. **Open Explorer** in the row of a connection, or a
double-click, shows the remote folder as an Explorer tree; files open in ordinary Persephone pages and save back to the server.

## Connections

- **Add connection** asks for a name, host, port, protocol, user, password and an optional start
  folder. The protocols are **FTP (unencrypted)**, **Explicit FTPS** (port 21) and **Implicit
  FTPS** (port 990). Leave the user empty for anonymous login; an empty password is allowed. Leave
  the start folder empty to start in the server's working directory, or give an absolute path such
  as `/srv/app`.
- Plain FTP sends the password and file contents unencrypted. Prefer FTPS when the server offers it.
- **Test connection** checks the current form values, saved or not. An FTPS certificate that your
  system trusts is accepted. One it does not trust (for example a self-signed certificate) stops the
  test before the password is sent and shows the certificate's subject, issuer, validity and SHA-256
  fingerprint. Compare the fingerprint with the one the server's administrator gives you, choose
  **Trust certificate**, then **Save**. A trusted certificate that later changes is refused until
  you trust the new one. Changing the host, port or protocol clears the trusted certificate.
- **Allow writing** is off by default. While it is off the tree is read-only: you can browse, open
  and download, but every change is refused. Turn it on to create, rename, delete, upload and save
  files. The switch takes effect at once on open trees.
- **Delete** removes the connection and its saved password.

Connection details are stored in Persephone's variables for this board (`FTP_CONNECTIONS`). The
password is stored as a separate secret variable and never in the board folder.

## Working with remote files

- The tree supports **New File**, **New Folder**, **Rename**, **Delete** (including folders with
  their contents), copy and paste to and from local and other remote trees, and **Download to…**.
- Saving uploads to a temporary file next to the original and then renames it over the original.
  Servers that refuse to rename over an existing file get the old file deleted first, so a failure
  at that moment can leave the file missing.
- An open file updates when it changes on the server (checked every two seconds), and open folders
  show added and removed files (checked every ten seconds while the folder is visible). Servers
  report modification times to the second or minute, so an edit that keeps the same size within
  that window can be missed.
- Links have the form `ftp://<connection-id>/<absolute path>`. They identify a saved connection, so
  they only work on a machine where that connection is saved.

## Limits

- Passive mode only. Up to three connections per saved server are shared by all open trees and
  files; they close a minute after they were last used.
- A crash during a save can leave a hidden temporary file next to the target.
- Requires Persephone 5.0.24 or later.

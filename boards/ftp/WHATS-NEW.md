## 2.0.0

- New look, the same as in Persephone 5.0.28, rebuilt with persephone-ui-kit.
- Each connection has its actions in its row: Explorer, edit, and a menu with the rest. Enter opens it, F2 edits it, Delete deletes it.
- Search in all connections, columns can be hidden, and the sorting is remembered as well as order and widths.
- The form says at each field what is wrong with it.
- **Open** is now called **Open Explorer**. Writing can be allowed in the menu of a connection too.
- A certificate is trusted in the form, and nothing is stored before you save. For one that has changed, both fingerprints are shown.
- Repaired: without a user the login was sent with an empty name, and not as `anonymous`.
- Repaired: when a saved Implicit FTPS connection gets another protocol, the standard port goes along.
- A connection that was added in another window meanwhile isn't lost when this one saves.

## 1.0.0
- Save FTP, explicit FTPS and implicit FTPS connections; test them before saving and trust a self-signed certificate after checking its fingerprint.
- Open a remote folder as an Explorer tree; open, edit and save remote files; copy files and folders to and from local and other remote trees.
- Connections are read-only until you allow writing.
- Open files and folders update when they change on the server.

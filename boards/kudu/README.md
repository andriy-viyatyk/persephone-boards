# Kudu board

Browse and edit files in an Azure App Service's home folder from Persephone's Explorer using Kudu's file API.

The board page stores connections. **Open** shows the selected start folder as an Explorer tree; remote files open in Persephone pages and can be saved back to the app.

## Connections

- **Add connection** accepts an SCM URL or an App Service app name. An app name fills in the default `https://<app>.scm.azurewebsites.net` address. Choose **Azure CLI** or **Publishing credentials** to sign in.
- **Azure CLI** is the default. Run `az login` first in your terminal. You may enter an optional tenant. The board sends the token only over HTTPS to Azure App Service SCM hosts, such as `*.scm.azurewebsites.net`. It does not send the token to other hosts.
- **Publishing credentials** use the publishing user and password. Azure policy often disables these credentials. HTTP is allowed only with publishing credentials and is labeled **UNENCRYPTED** because credentials and file data travel without encryption; prefer HTTPS.
- **Start folder** is relative to the app's home folder. The default is `site/wwwroot`; an empty value starts at the home folder.
- **Writable** is off by default, so an opened tree is read-only. Turn it on to create folders, delete items, upload, and save files. The board checks the current setting when each write is attempted.
- **Test connection** checks the current form, including an unsaved connection. **Open** saves the connection and opens its selected start folder.
- **Delete** removes a saved connection and its saved password.

Saved pages and links contain only the connection id and home-relative path, in the form `kudu://<connection-id>/<path>`; they do not contain a host. Credentials live in Persephone's encrypted board variables. Nothing secret is logged.

## Working with files

The tree supports opening, saving, creating folders, deleting, and copying or moving files between this and other trees. **Rename is unavailable** because Kudu's VFS API has no rename operation. Moving between trees still works through copy and delete.

Saves overwrite the target using `If-Match: *`. A server-side change to an open file is picked up by polling about every 10 seconds; open folders are checked about every 30 seconds for changes.

## Limits

- **Uploads must finish within about 10 seconds per file.** A larger or slower upload reports a timeout and may still complete on the server. The practical size depends on the connection's uplink.
- Kudu writes directly to the target. A failed upload can leave a partial file.
- Azure CLI account changes take effect when the cached token expires (up to about an hour) or when the server refuses it and the board refreshes the token.
- Publishing credentials may be disabled by Azure policy. Use Azure CLI when they are unavailable.
- Requires Persephone 5.0.24 or later.

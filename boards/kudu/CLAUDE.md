# Kudu board

This board manages Azure App Service Kudu connections and opens the app's home folder as an
Explorer tree. Azure CLI sign-in is the default; publishing credentials are an optional Basic
authentication fallback. HTTP publishing credentials are unencrypted in transit. Connections are
read-only by default.

## Files

- `board-manifest.json` declares the `kudu/connection` provider and tree, plus the module service.
- `index.html`, `app.js`, `dialog.css`, `board-base.css`, and `lang/` implement the connection page:
  a full-width top panel and an av-grid of connections (`lib/`, av-grid 2.14.0). Double-click opens
  the tree; the context menu has Open Explorer, Open Terminal, Edit, Copy and Delete. Column order and widths are saved in
  `persephone.storage` under `grid-layout`.
- `scripts/connections.mjs` validates drafts and records, normalizes SCM URLs, and stores passwords
  separately as `KUDU_<UUID_WITH_UNDERSCORES>_PASSWORD` using `persephone.var`.
- `scripts/paths.mjs` validates home-relative paths and `kudu://<connection-id>/<segments>` links,
  and builds encoded VFS request paths without trusting server-provided links.
- `scripts/auth.mjs` obtains Azure CLI tokens, caches them by tenant, and clears or refreshes them
  on shutdown and authentication failures.
- `scripts/http.mjs` applies the bearer host policy, Basic authentication, request queue, redirect
  rejection, safe HTTP errors, and the unsaved-profile connection test. Its WebSSH request helper
  shares the authorization and redirect policy, with independent bounded GET and POST capacity.
- `scripts/terminal.mjs` registers `terminal@1`, discovers saved IDs and labels, and owns one
  long-polling shell session per Terminal channel. `scripts/terminal-integration/bash.sh` adds the
  prompt markers; keep it aligned with the SSH board's marker script.
- `scripts/watch.mjs` polls file and folder metadata while subscribed and stops when the final
  subscriber leaves.
- `scripts/service.mjs` registers the content and tree providers, streams reads and staged writes,
  and handles mkdir, delete, connection tests, and shutdown cleanup.

## Security notes

Saved records never contain passwords. Azure CLI bearer tokens may be sent only over HTTPS to an
allowlisted Azure App Service SCM hostname: standard and regional `*.scm.azurewebsites.net`,
`*.scm.<ase>.p.azurewebsites.net`, US Government and China SCM hostnames, or
`*.scm.<ase>.appserviceenvironment.net`, with exact label boundaries and no non-default port.
Publishing credentials may target other valid hosts; HTTP is allowed for that mode and must be
labeled unencrypted. Requests never follow redirects, so credentials cannot be forwarded to a
redirect target. Never log tokens, passwords, account names, raw CLI output, or server response
bodies. Tree configuration and links identify a saved connection by UUID and use paths relative to
the app's home folder; they do not contain a host or credential.

The service permission runs Node even though `execute` is disabled. Trust grants should be reviewed
before enabling the board.

## Terminal provider

The terminal supports Linux WebSSH only, using engine.io polling through the existing authenticated
HTTP path. It constructs requests only for the fixed WebSSH endpoints, refuses redirects, and
keeps each channel's affinity-cookie jar and session state separate. Cookie values, tokens, input,
output, session identifiers, and query strings must never appear in diagnostics. Long-poll GETs
and serialized POSTs have separate bounded service capacity; each session allows one of each at a
time. Response, input, integration, and output buffers are capped, and polling pauses when the
consumer or channel window is backpressured. Closing a channel sends a best-effort close packet.

The provider reuses the saved connection auth mode and resolves the connection again during open
to detect edits or deletion. Terminal commands have the same remote authority whether Explorer
writing is enabled or not. The WebSSH process is already running, so reject nonempty shell args,
cwd, and env overrides. There is no remote process exit status. Basic-auth live behavior and the
bash integration script on other images still need user verification.

## Upload limits

BT-119 sends a completed staged upload as one request. `writeCommit` and `writeBinary` have the
host's 10-second deadline, so uploads are limited to what transfers in about 10 seconds per file.
After a file PUT starts, cancellation, the deadline, and `writeAbort` do not cut it off; only
service shutdown can destroy it. A timed-out commit may therefore report a timeout while the upload
continues and may still complete on the server. A failed upload can leave a partial remote file
because Kudu has no remote temporary rename.

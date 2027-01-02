# Kudu board

This board manages Azure App Service Kudu connections and opens the app's home folder as an
Explorer tree. Azure CLI sign-in is the default; publishing credentials are an optional Basic
authentication fallback. HTTP publishing credentials are unencrypted in transit. Connections are
read-only by default.

## Files

- `board-manifest.json` declares the `kudu/connection` provider and tree, plus the module service.
- The page: see [The page](#the-page).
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
- `scripts/terminal-resume.mjs` is shared terminal-resume logic (headless screen mirror, session registry and limits, attach validation, `sessions` and `onOwnerReleased` registration). It is an **identical copy** of `boards/ssh/scripts/terminal-resume.mjs`: edit both and check with `cmp`. The mirror (`@xterm/headless`, `@xterm/addon-serialize`, `@xterm/addon-unicode11`) is bundled into `lib/xterm-mirror.bundle.cjs`; rebuild with `npm run build:mirror` (`scripts/build-xterm-mirror.mjs`, `scripts/xterm-mirror-entry.cjs`).
- `scripts/watch.mjs` polls file and folder metadata while subscribed and stops when the final
  subscriber leaves.
- `scripts/service.mjs` registers the content and tree providers, streams reads and staged writes,
  and handles mkdir, delete, connection tests, and shutdown cleanup.

## The page

The boards `ftp`, `kudu` and `ssh` have **the same page**. Only `src/kind.js`, `lang/` and the service in `scripts/` differ. Each board has its own copy, because a
board is installed alone. Change `index.html`, `app.js`, `style.css`, the other files in `src/` or `lib/ui-kit/` in one board, then run
`node scripts/connection-boards.mjs --copy <that board>` in the root of the repository; without `--copy` it says whether the copies are the same. Look at all three boards then.

| File | Role |
|---|---|
| `src/kind.js` | What a connection is here: records and names of the passwords, columns, fields with their checks, what the test gets, what can be trusted, texts of errors. |
| `src/list.js` | The grid (kit's `AVGrid`), buttons and menu of a connection, keys, layout, opening trees and terminals, deleting. |
| `src/editor.js` | The dialog: fields made from `kind.fields()`, check, test, trust. |
| `src/store.js` | Reads and writes the variables. |
| `src/errors.js`, `src/elements.js`, `src/i18n.js` | Texts for codes of errors; small things; texts. Keys `kit.…` in `lang/` replace texts of the kit. |
| `lib/ui-kit/` | A copy of the kit: core, dates, advanced, av-grid. Never change a file in it; `VERSION.txt` has the address of its documentation. |

- **Every change reads the records again** (`change` in `src/store.js`): the board may be open in a second window, and the list is stored as one value.
- **Order when saving:** the new password, the record, then the password that isn't needed any more. When deleting, the passwords first: a record whose password can't be deleted stays, and
  a notification offers to try again.
- **Nothing is stored before Save**, also no trust. The trust belongs to one address: with another one it is gone.
- **The test** is the button of the dialog, also when it starts by itself, so that the button shows it. An answer to an older state of the form is dropped (`revision`).
  A second question comes only when something trusted is replaced, because the test that follows sends the password.
- The check of the fields isn't in the promise of a button: while a button waits, the dialog takes the focus from the field.
- A saved password is never shown in the form; it is read to test the connection, and to know whether there is one.
- `grid-layout` in `persephone.storage`: columns and sorting. Widths only when the user has changed them, because the others go with the language (`widthFor`). Until 1.x it was `{ order, widths }`; `loadLayout` reads both.
- Keys of the grid: Enter opens, F2 edits, Delete deletes, Ctrl+F searches. The buttons in a row can't be reached with Tab; the menu has the same.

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

A session opened by a board page (the service gets `info.ownerKey`) survives a `channel-detached` close: polling continues with no consumer (nothing is paused or dropped), the password and cookies stay until the session ends, and a headless mirror (fed from `queueOutput`) keeps the screen. `sessions()` lists the owner's sessions and `attach({ sessionId, cols, rows })` re-checks the saved connection with `assertUnchanged`, then replays the screen as `output` chunks and streams live. `attach` adds no endpoint (it reuses the existing authenticated requests); the session id is a random UUID, never the engine.io `sid`, and neither it nor output is logged. A consumer `close()` or `onOwnerReleased` sends the close packet. The `busy` and `no-session` error texts are fixed English strings. Callers without an owner key get the old behaviour with no mirror.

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

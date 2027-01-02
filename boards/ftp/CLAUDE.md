# FTP board

This board manages saved FTP and FTPS connection profiles and tests unsaved drafts. FTP is passive only, plain FTP sends credentials and files without encryption, and writing is disabled by default. Certificate trust is explicit and tied to host, port, and protocol.

## Files

- `board-manifest.json` declares the `ftp/connection` content and tree type. `scripts/service.mjs` registers file and folder watches with a bounded client pool, range reads, staged writes, and guarded Explorer mutations.
- The page: see [The page](#the-page).
- `scripts/connections.mjs` validates saved metadata and drafts; passwords are stored separately as `FTP_<UUID_WITH_UNDERSCORES>_PASSWORD` using `persephone.var`.
- `scripts/service.mjs`, `sessions.mjs`, `range-reader.mjs`, `paths.mjs`, `connection.mjs`, and `tls.mjs` provide saved FTP/FTPS sessions and test drafts. FTPS verifies the control-channel TLS handshake before login and uses the same trust policy for data TLS; the certificate probe is a separate unauthenticated connection.
- `scripts/build-basic-ftp.mjs` bundles the pinned basic-ftp package into `lib/basic-ftp.bundle.cjs`. Runtime code imports only that generated bundle.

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

## Watches

`scripts/watch.mjs` owns shared FTP file and folder pollers and the grouped file, tree, and retry
interval constants. `scripts/service.mjs` registers both watch routes, brackets save publication,
and stops watches before session shutdown. Explorer subscriptions control folder-poll lifetime;
each poll queues as ordinary work through `sessions.mjs` and never pins a busy FTP client. The
session pool retains at most one healthy idle slot per watched connection without reserving
operation capacity.

## Security notes

Saved records contain no password. Certificate PEM is public certificate data. Unpinned FTPS uses the system trust store and hostname validation. A saved pin uses the leaf certificate as a trust anchor and verifies its SHA-256 fingerprint. The test-only probe disables verification solely to display certificate details; it never logs in or transfers data. Do not disable TLS verification for normal connections or data channels.

BT-109 implements the tree and file provider, home-folder lookup, transfers, and write authorization. BT-110 owns watches. BT-111 owns end-to-end tree checks, screenshot, and release preparation.

## Build and manual verification

Run `npm install --save-dev --save-exact basic-ftp@6.2.6 esbuild@0.28.2`, then `npm run build` from this folder. The committed runtime bundle must load outside any `node_modules` ancestor. Manual server checks are restricted to the existing `persephone-vm` and are run by Claude; never test against another server.

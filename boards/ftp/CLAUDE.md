# FTP board

This board manages saved FTP and FTPS connection profiles and tests unsaved drafts. FTP is passive only, plain FTP sends credentials and files without encryption, and writing is disabled by default. Certificate trust is explicit and tied to host, port, and protocol.

## Files

- `board-manifest.json` declares the `ftp/connection` content and tree type. `scripts/service.mjs` registers file and folder watches with a bounded client pool, range reads, staged writes, and guarded Explorer mutations.
- `index.html`, `app.js`, `dialog.css`, `board-base.css`, and `lang/` implement the connection form and localized UI:
  a full-width top panel and an av-grid of connections (`lib/av-grid.*`, 2.14.0). Double-click opens the
  tree; the context menu has Open, Edit, Copy and Delete. Column order and widths are saved in
  `persephone.storage` under `grid-layout`.
- `scripts/connections.mjs` validates saved metadata and drafts; passwords are stored separately as `FTP_<UUID_WITH_UNDERSCORES>_PASSWORD` using `persephone.var`.
- `scripts/service.mjs`, `sessions.mjs`, `range-reader.mjs`, `paths.mjs`, `connection.mjs`, and `tls.mjs` provide saved FTP/FTPS sessions and test drafts. FTPS verifies the control-channel TLS handshake before login and uses the same trust policy for data TLS; the certificate probe is a separate unauthenticated connection.
- `scripts/build-basic-ftp.mjs` bundles the pinned basic-ftp package into `lib/basic-ftp.bundle.cjs`. Runtime code imports only that generated bundle.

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

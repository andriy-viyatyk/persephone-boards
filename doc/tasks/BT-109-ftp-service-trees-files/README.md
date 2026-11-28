# BT-109: FTP service — trees and files

## Status

**Status:** In Progress  
**Priority:** High  
**Board id:** `ftp`  
**Started:** 2026-11-28  
**Completed:** —

## Goal

Complete the FTP board service with a bounded, reconnectable client pool, an `ftp/connection` content provider and Explorer tree provider, and safe FTP/FTPS file operations. Enable the existing Open action, preserve connection-id-only links, and enforce current saved write permission on every mutation.

## Background

- Binding decisions: [Persephone EPIC-220](../../../../persephone/doc/epics/EPIC-220.md), especially BT-109, decisions 1–5, and concerns on one transfer per control connection, REST reads, rename-over-existing, and VM-only testing. Source: `C:/projects/persephone/doc/epics/EPIC-220.md`; do not edit that repository.
- Provider contracts: `C:/projects/persephone/assets/guides/boards/content-providers.md`. `ftp/connection` is already declared with scheme `ftp` and `tree: true` in `boards/ftp/board-manifest.json`. Register providers from `boards/ftp/scripts/service.mjs`. Content methods receive `{ signal }`; `readRange` is inclusive, returns at most 1 MiB, and returns bytes (not a stream). All four chunk-write methods are required together. Tree `list` and `stat` are required; optional mutations are `mkdir`, `rename`, and `delete`; root `list` carries current `readOnly`. Do not implement `watch` here: BT-110 owns file/folder watches.
- FTP implementation verified: `boards/ftp/scripts/service.mjs` currently only accepts `op: "test"`; it delegates to `testDraft` and sanitizes its result. `boards/ftp/scripts/connections.mjs` defines `FTP_CONNECTIONS`, the password key `FTP_<UUID_WITH_UNDERSCORES>_PASSWORD`, saved-record validation, and start-folder validation, but has no connection/password reload helper. `boards/ftp/scripts/connection.mjs` makes a one-off client for test; it stages TLS before login, uses `tlsOptions()`, passes an empty password explicitly, and keeps verbose logging off. `boards/ftp/scripts/tls.mjs` implements system trust or pinned leaf-certificate validation for control and data TLS. `boards/ftp/app.js` already requests `op: "home"` for an empty start folder and then calls `openTree` with `{ connectionId }`, but `treeProviderInstalled = false` disables Open.
- SSH reference: `boards/ssh/scripts/service.mjs`, `sessions.mjs`, `sftp-ops.mjs`, `paths.mjs`, and `boards/ssh/CLAUDE.md`. It provides saved-var reloads, 60-second idle disconnect, cancellation, staged writes, provider registration, root `readOnly`, protected root/home paths, and `deleteMode: "recursive"` for directories. The host accepts `recursive` and `empty-only` delete modes (`src/ipc/module-service-channels.ts`). FTP must implement guarded recursion itself: basic-ftp `removeDir()` changes the working directory and recursively follows directories.
- Vendored-source verification: the present `boards/ftp/node_modules/basic-ftp/dist/` is basic-ftp 6.2.6 (runtime uses committed `boards/ftp/lib/basic-ftp.bundle.cjs`). `Client.useDefaultSettings()` sends `OPTS UTF8 ON`, sets binary mode, tries `FEAT`, selects MLSD when `MLST` is advertised, otherwise LIST; list candidates fall back from MLSD to `LIST -a` to `LIST`. `FileInfo` exposes name/type, directory and symbolic-link flags, size, `modifiedAt`, `rawModifiedAt`, and link; its size initializes to 0, so omitted size facts need care; `modifiedAt` is reliable only with MLSD. `Client.features()`, raw `send("MLST …")`, `size()`, and `lastMod()` support metadata probes. `downloadTo(destination, path, startAt)` sends REST before RETR for positive offsets and streams bytes to the destination. `uploadFrom(stream, path)` uses STOR. `rename`, `remove`, `removeEmptyDir`, `list`, `pwd`, and `close()` are available. `transfer.js` applies `ftp.tlsOptions` to passive data TLS and tries session/ticket resumption; `close()` closes control/data sockets. Use the staged connection setup, not `Client.access()`, so TLS verification precedes login.
- BT-108 already declares `ftp/connection`, scheme `ftp`, `tree: true`, bridge 1.68.0, and service `scripts/service.mjs`. Preserve the names, saved record format, certificate pin, and connection-id-only configuration.

## Implementation Plan

- [x] **Client pool and session lifecycle — `boards/ftp/scripts/sessions.mjs`.** Use one pool per saved connection. Put `MAX_CLIENTS_PER_CONNECTION = 3`, `IDLE_DISCONNECT_MS = 60_000`, and `RANGE_CONTINUATION_IDLE_MS = 10_000` together in one constants block (pool size follows EPIC-220's 2–3 guidance; idle timeout matches SSH; continuation idle timeout bounds a paused RETR). Lease clients exclusively; serialize every command and transfer per client; queue when full and remove canceled waiters. Reconnect on demand. Before creating every new client, reread and validate `FTP_CONNECTIONS`, locate the saved record, and reload its password via the corresponding `persephone.var` key. Use the staged setup in `connection.mjs`; pass `tlsOptions()` to explicit and implicit TLS, verify the control peer before login, then await `useDefaultSettings()`. Discard idle clients when host, port, protocol, user, or pin changes. Close idle clients after 60 seconds and all clients on shutdown. A range continuation owns an exclusive pool lease while RETR is open and counts against the per-connection limit. An aborted transfer closes and removes the client; never return an uncertain control state to the pool. Do not log/cache credentials or put them in URLs.
- [x] **Path and href validation — `boards/ftp/scripts/paths.mjs`.** Add absolute POSIX path validation, segment/basename/parent/child helpers, and href encode/parse. Reject CR, LF, NUL, backslashes, empty/dot/dot-dot segments, invalid UUID authority, userinfo, port, query, fragment, malformed escapes, encoded separators, and overlong values. Generate exactly `ftp://<connection-id>/<absolute path>` with each path segment encoded separately; parse only that form, never a host. Skip listing names that cannot make one safe child segment. Validate all paths before sending commands. UTF-8 handling uses basic-ftp's `OPTS UTF8 ON` behavior.
- [x] **Provider operations — `boards/ftp/scripts/service.mjs` and `boards/ftp/scripts/range-reader.mjs`.** Preserve `op: "test"`; register one `ftp/connection` provider using `persephone.providers.register` with `writable: true`, `readBinary`, `readRange`, `stat`, `writeBinary`, and the complete write method group. Parse `config.url` with `paths.mjs`; resolve only its saved connection id. Buffer `readBinary` only up to 256 MiB, checking known size before transfer. Delegate `readRange` to a sequential continuation reader. For the first range for a connection, start one REST + RETR using `downloadTo(..., startAt)` and a backpressure-aware destination. Deliver at most the requested inclusive range; if one incoming stream chunk crosses the boundary, retain its small remainder and pause upstream by holding the destination write callback. When the next `readRange` for the same path begins exactly at the prior end plus one, consume retained bytes and continue that same RETR. Keep at most one continuation per connection; any other offset or a different path aborts the prior transfer and evicts its client, then the new request may start its own REST + RETR. Cancellation and the 10-second continuation idle timeout also abort and evict. The lease remains occupied while RETR is paused, so ordinary listings/downloads can use another pool client. On EOF, return fewer than requested bytes and release the lease. `stat` returns `exists`, optional size, and ISO mtime: issue MLST when advertised and parse its facts, then use SIZE/MDTM when supported, with a listing fallback as appropriate. Convert only definite absence into `{ exists: false }`; permission and connection failures must remain errors.
- [x] **Tree listing and metadata — `boards/ftp/scripts/service.mjs`.** Register one `ftp/connection` tree provider with `list`, `stat`, `mkdir`, `rename`, and `delete`. Use `client.list()` so the library performs MLSD with LIST fallback. Map `FileInfo` files, directories, and symlinks to safe single-segment items with child path, connection-only href and known size/mtime; use `isDirectory` only for actual directories. Cap listings at 5,000 items and set `truncated`. Include `readOnly: true` on listings when the current saved connection is not writable; Persephone applies it from the tree's root listing. `stat` reports correct `linkKind`, optional metadata, and `deleteMode: "recursive"` for directories; only proven missing entries return `exists: false`.
- [x] **Writes and mutations — `boards/ftp/scripts/service.mjs`.** Re-read `FTP_CONNECTIONS` before every target mutation (each write begin/chunk/commit, `writeBinary`, `mkdir`, `rename`, and `delete`); refuse if `writable` is false. `writeAbort` also reloads the record, but must still remove only its private staged temp after permission is revoked so cancellation does not strand the upload; it never changes the requested destination. At begin, create a PassThrough/Readable source and start `client.uploadFrom(source, tempPath)` immediately; each awaited chunk writes into that stream with backpressure rather than accumulating the whole file. Enforce sequential chunks of at most 1 MiB; permit zero chunks for an empty file. Commit ends the stream, awaits successful STOR completion, then renames temp over target. If rename-over-existing is refused, delete target then retry rename and document the non-atomic window. Abort closes the source, waits for the transfer to settle, removes temp, is idempotent, and reports cleanup failure. `writeBinary` delegates through the same stage and is capped at 256 MiB. `mkdir` creates one directory; `rename` validates source/destination; delete files with DELE, empty directories with RMD, and recursively delete directories with an explicit guarded walk. Never recurse through symlinks. Protect `/` and authenticated home; recheck writable during recursive work (at least every 10 entries). Do not use basic-ftp `removeDir()`.
- [x] **Home and UI — `boards/ftp/scripts/service.mjs`, `boards/ftp/app.js`.** Add `op: "home"`; use an authenticated pooled client to call `pwd()` and return validated `{ path }`. Keep `startFolder` when set; otherwise `app.js` resolves home and calls `persephone.openTree({ type: "ftp/connection", config: { connectionId }, rootPath, title })`. Enable Open after provider registration. Do not put credentials or host details in tree config.
- [x] **Error mapping — `boards/ftp/scripts/connection.mjs` or `service.mjs`.** Normalize definite absence to `file-not-found`; authorization failure to `permission-denied`; saved writable-off to `provider-read-only`; socket/DNS/timeout failures to `connection-failed`; untrusted TLS to `tls-untrusted`; and pin mismatch to `cert-changed`. Preserve safe test codes. Messages must identify the connection, not expose credentials, raw errors, command transcripts, or untrusted server text. Keep `ftp.verbose = false`. The host's current wire union uses generic codes such as `provider-read-only`, `provider-invalid-result`, and `provider-failed`; do not invent FTP-specific host wire codes.
- [ ] **Manual verification — Claude on `persephone-vm` only.** Test only its vsftpd at `172.22.0.50`: port 21 plain and explicit FTPS, port 990 implicit FTPS, self-signed certificate, user `ftptest`, `docs/`, passive ports 40000–40100. Do not include the credential here. Check configured and empty start folder, `pwd()`, listing and nested paths, file open and ranges, listing during a download (second client), cancellation and reconnect, trust/pin change, and TLS on control/data channels. Check default read-only, writable toggles during use, new/replacement upload, rename-over-existing fallback, abort cleanup, mkdir/rename, file/empty/recursive delete, missing versus permission failures, connection loss, and UUID-only hrefs. Use throwaway data; Claude holds the credential. Never test another/customer server.
- [x] Do not add file/folder watch (BT-110), release checks, screenshot, version/changelog, or publishing changes (BT-111).

### Before → after contract

```js
// Before: boards/ftp/scripts/service.mjs
if (message?.op !== "test") return { ok:false, code:"invalid-operation" };
```

```js
// After: keep test; also register the content/tree APIs and handle home.
persephone.providers.register("ftp/connection", { /* reads + complete write group */ });
persephone.treeProviders.register("ftp/connection", { /* list/stat/mutations */ });
// op: "home" returns the authenticated client.pwd().
```

```js
// Before: boards/ftp/app.js
const treeProviderInstalled = false;
```

```js
// After: enable Open for the registered FTP tree.
const treeProviderInstalled = true;
```

## Concerns / Open Questions

- **Resolved:** pool size starts at 3 per connection; idle timeout is 60 seconds. They share one constants block. Aborted queued requests must not later acquire a client.
- **Resolved:** adjacent range requests for one connection/path continue one open RETR. `scripts/range-reader.mjs` owns the paused stream and its bounded overflow bytes; the continuation expires after 10 seconds idle. There is one continuation per connection, and a gap/other offset, different path, cancellation, or idle expiry aborts and evicts it. A later request can start a fresh REST at its requested offset. This avoids a new TCP/TLS/login per MiB for normal sequential reads while keeping an interrupted transfer out of the reusable pool.
- **Limit:** a paused continuation occupies one of the three pool clients, so other work has at most two remaining slots (and queues if both are occupied). Only exactly adjacent reads to the same path reuse it. If the remote file changes during an open RETR, the server stream is not a snapshot and subsequent bytes may reflect the server's transfer-time behavior. A large surplus from one incoming chunk is not accumulated: backpressure pauses the source, retaining only the boundary-crossing remainder.
- **Resolved:** directory stat reports `deleteMode: "recursive"` like SSH. Files and symlinks delete as one entry; recursive walks never follow symlinks. `/` and authenticated home are protected.
- **Resolved:** FTP may use 550 for both missing and forbidden paths. Return `exists: false` only when absence is definite; otherwise preserve permission/unknown failure.
- **Resolved:** host provider wire errors are generic; FTP-specific categories are normalized in board code and mapped to supported generic wire errors. Never claim unsupported host wire codes.
- **Risk:** delete-then-rename fallback is non-atomic and a subsequent failure can leave the old target absent. Do not retry uncertain mutations automatically.
- **Risk:** basic-ftp has no AbortSignal API. Cancellation closes/evicts the leased client, but a remote mutation's outcome may be uncertain after socket close.
- **Scope:** the manifest already declares bridge 1.68.0, scheme, and tree. This task registers providers; optional tree `watch` belongs to BT-110.

## Acceptance Criteria

- [x] Pool has at most 3 serialized clients per connection, reconnects on demand, reloads record/password on each new client, evicts canceled/uncertain clients, and disconnects idle clients after 60 seconds.
- [ ] Plain FTP, explicit FTPS and implicit FTPS work; pin/system validation applies to control and data TLS before credentials are sent; there is no downgrade. *(Awaiting Claude's VM-only checks.)*
- [x] Both providers register as `ftp/connection`; URLs have `ftp://<saved-id>/<absolute-path>` only. Paths reject CR/LF/NUL and unsafe segments.
- [x] Listings use MLSD with LIST fallback and map files/directories/symlinks and available metadata. Non-writable root listings say `readOnly: true`; stat does not confuse permission or connection errors with missing.
- [x] Buffered reads cap at 256 MiB. Sequential adjacent `readRange` calls for the same connection/path continue one REST + RETR, return no more than requested or 1 MiB, and retain only a bounded boundary-crossing remainder. A gap, different path, cancellation, or 10-second idle expiry aborts and evicts the transfer. Its leased client counts against the pool limit; an abort closes/removes it.
- [x] Chunk writes stream to sibling STOR temp files, commit by rename with documented fallback, and abort cleans up idempotently. `writeBinary` remains capped at 256 MiB.
- [x] Every mutation rereads `FTP_CONNECTIONS` and refuses when writable is off. mkdir, rename, and file/empty/recursive directory delete follow SSH safety semantics and protect root/home.
- [x] `op: "home"` returns authenticated `pwd()` and Open calls `openTree` with `{ connectionId }` only.
- [x] Errors are safely mapped for missing, permission, read-only, connection, untrusted TLS and changed pin. No credentials, raw transcripts, or raw server replies are logged.
- [ ] Claude completes and records manual verification only against the stated `persephone-vm`; BT-109 performs no release verification.

## Notes

### Verified findings

- Read `C:/projects/persephone/doc/epics/EPIC-220.md`, `.claude/rules/task-docs.md`, and `assets/guides/boards/content-providers.md`. The task structure follows Goal → Background → Implementation Plan → Concerns → Acceptance Criteria, includes exact paths/methods, before/after snippets, no-change list, and a Files Changed table.
- Verified FTP current code: `service.mjs` has only `test`; `connections.mjs` has storage key/record validation but no per-session credential loader; `connection.mjs` stages TLS before login and closes the test client; `tls.mjs` contains the pin enforcement; `app.js` has the home/open flow but hard-disables Open.
- Verified the installed basic-ftp 6.2.6 source for FEAT/MLSD/LIST fallback, FileInfo fields, UTF-8, REST/RETR, STOR streams, TLS data options/session tickets, and socket close. `Client.removeDir()` recursively changes cwd and is unsuitable for guarded root/home/link handling.
- Verified SSH pool idle timeout (60 seconds), 256 MiB buffer cap, 1 MiB chunk size, 5,000 listing limit, root `readOnly`, protected root/home, and recursive delete metadata/behavior. Persephone accepts `recursive`/`empty-only`; host error wire codes are generic.
- VM settings were verified against the binding EPIC-220 and BT-108 plan. No server was contacted while preparing this task document.

### Implementation results

- Added an exclusive three-client pool per saved profile, on-demand TLS-authenticated reconnects through `createAuthenticatedClient()`, variable reloads, canceled-waiter removal, stale-profile eviction, and 60-second idle shutdown.
- Added path/href validation, content and tree provider registrations, bounded buffered/ranged reads, MLST/SIZE/MDTM plus listing metadata, streamed sibling-temp writes, guarded mutation methods, home lookup, and enabled Open. Writability is reloaded before each mutation; FTP 550 is treated as ambiguous unless a parent listing establishes absence.
- Added three FTP error strings to each of the 18 language packs using the existing `{ "messages": { "flat.key": "..." } }` format. Updated FTP board documentation; no release metadata, watch support, or server checks were added.
- `npm run build` was attempted from `boards/ftp` and failed because the sandbox denied esbuild's child-process spawn (`EPERM`). The existing vendored `lib/basic-ftp.bundle.cjs` remains present; this run did not rebuild it. Claude can rerun the build in the supported environment.
- Still open for Claude: the manual verification checklist above, plus the plain/explicit/implicit FTP/FTPS acceptance item. No server was contacted and no release verification was performed.

### Files that do not need changes

- `C:/projects/persephone/**`: read-only reference; do not edit Persephone app, guide, or epic.
- `boards/ssh/**`: reference only; do not modify.
- `boards/ftp/board-manifest.json`: provider type/scheme/tree, service, and bridge are already declared.
- `boards/ftp/scripts/tls.mjs`: reuse existing `tlsOptions()`; no TLS policy change is needed.
- `boards-manifest.json` and all `versions-manifest.json`: generated release files.
- `boards/ftp/WHATS-NEW.md`, screenshot, README, release artifacts: BT-111 owns release preparation.

## Files Changed

| File | Change |
|---|---|
| `doc/tasks/BT-109-ftp-service-trees-files/README.md` | Reviewed plan, implementation checklist/results, and VM-only manual steps |
| `doc/active-work.md` | Add BT-109 under Active immediately after BT-108 |
| `boards/ftp/scripts/service.mjs` | Register providers, pooled operations and `home` request |
| `boards/ftp/scripts/sessions.mjs` | New serialized per-connection client pool, var reload, cancellation and idle cleanup |
| `boards/ftp/scripts/range-reader.mjs` | New sequential REST/RETR continuation, backpressure, bounded remainder, cancellation and idle cleanup |
| `boards/ftp/scripts/paths.mjs` | New FTP path and connection-only href validation/helpers |
| `boards/ftp/scripts/connections.mjs` | Add saved-record/password reload helper for new sessions |
| `boards/ftp/scripts/connection.mjs` | Reuse staged TLS for provider clients; normalize errors if needed |
| `boards/ftp/app.js` | Enable Open using existing home/openTree flow |
| `boards/ftp/lang/*.json` | Add manually translated FTP permission, read-only, and missing-path messages in all 18 packs |
| `boards/ftp/README.md`, `boards/ftp/CLAUDE.md` | Document the implemented provider, transfers, write checks, and rename fallback |

## Live verification (Claude, 2026-11-28, persephone-vm vsftpd only)

- Explicit FTPS connection with a pinned self-signed certificate, start folder `/docs`: Open lists the folder (data channel verified with the pin); opening `readme.txt` reads it (`ftp://<connection-id>/docs/readme.txt`, no host in the link).
- Read-only connection: Save refused with "Writing is disabled for FTP connection …". After enabling Allow writing: Save writes the file; no temp file left.
- Local folder with a 5,242,917-byte random file copied into the FTP tree (chunked writes): SHA-256 identical on the VM. The remote folder copied back to the local disk: identical; vsftpd logged one RETR of 5,242,917 bytes, so the sequential range continuation reuses one transfer.
- Recursive delete of the uploaded folder removed it and its files. `ui.log` has no secret.
- Not exercised: implicit FTPS trees (test op verified in BT-108), rename-over-existing fallback, abort cleanup, connection loss mid-transfer.

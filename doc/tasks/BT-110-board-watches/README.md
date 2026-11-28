# BT-110: Board watches

## Status

**Status:** In Progress  
**Priority:** High  
**Board id:** `ftp`, `ssh`  
**Started:** 2026-11-28  
**Completed:** —

## Goal

Add polling watches for open FTP files and visible FTP Explorer folders, and add visible-folder watches to the existing SSH board. A changed file or folder listing signals the host to refresh its open page or re-list the watched folder.

## Background

- Binding scope and VM restrictions: [Persephone EPIC-220](../../../../persephone/doc/epics/EPIC-220.md), BT-110 and decisions 6–7. The FTP endpoint for manual checks is `172.22.0.50`; use only `persephone-vm`.
- The Persephone [content-provider guide](../../../../persephone/assets/guides/boards/content-providers.md) defines content `watch(config, onChange)` and tree `watch(config, path, onChange)`. Tree watch is optional and requires `minBridgeVersion: "1.68.0"`. The host calls it synchronously for the root and every effectively expanded folder visible through expanded ancestors. A signal causes the host to re-list that folder; its payload is ignored. Return a disposer synchronously. The host disposes watches on collapse, removal, page close, or provider ownership loss, and replays desired watches after service restart. Inactive Explorer pages release their subscriptions; the board owns polling and cleanup.
- The [service guide](../../../../persephone/assets/guides/agents/boards/services.md) confirms providers register in the module service and `persephone.service.onShutdown()` is the lifecycle hook. Keep both board coordinators service-local and synchronously invalidate their timers/generations before their pooled sessions are shut down.
- The [tree-watch host task](../../../../persephone/doc/tasks/US-2262-board-tree-watch/README.md) supplies that host route. It passes provider paths and expects change signals to cover additions, removals, and metadata changes. Do not add host polling or change the API contract here.
- The implemented [BT-109](../BT-109-ftp-service-trees-files/README.md) code is the FTP integration reference. `boards/ftp/scripts/sessions.mjs` exports `acquireClient(connectionId, { signal })` with exclusive `{ client, record, identity, release(), discard() }` leases, `withClient(connectionId, fn, options)` and `shutdown()`; it queues at three clients and `scheduleIdle()` closes each idle slot after 60 seconds. It has no watch retention API yet. `boards/ftp/scripts/paths.mjs` exports `parseHref`, `validatePath`, `validateSegment` and `encodeHref`; `parseHref` lowercases the UUID authority and preserves path case. `boards/ftp/scripts/service.mjs` owns `contentStat`, `statInfo`, `treeList`, `safeItems`, `publishStage`, both registrations and the shutdown hook. `statInfo` uses MLST, SIZE, MDTM and listing fallbacks; reuse it through `contentStat` for file polls. `boards/ftp/scripts/range-reader.mjs` keeps one exclusive lease per connection during a continuing RETR and releases it at EOF or discards it on abort/10-second idle timeout. Watches queue alongside it and never take over that lease.
- SSH file-watch precedent is `boards/ssh/scripts/watch.mjs`, registered by `boards/ssh/scripts/service.mjs` using `subscribe`, `beginPublishing`, `resumeConnection`, and `shutdownWatches`. It deduplicates equal paths, holds a connection watch lease, compares metadata baselines, backs off transient errors, pauses after authorization/trust failures, suppresses polling during publication and refreshes the baseline after commit. SSH sessions expose `retainWatch()` / `ensureWatchSession()` and backends expose `stat()` / `readdir()` for SFTP and exec.
- Before: `boards/ssh/scripts/service.mjs` registers a tree provider with `list`, `stat`, mutations and no `watch`; `boards/ssh/board-manifest.json` requires bridge `1.67.0`; the README says open folders do not refresh automatically.

## Implementation Plan

- [x] **FTP pool retention — `boards/ftp/scripts/sessions.mjs`.** Add synchronous `retainWatch(connectionId)` returning an idempotent `{ release() }` reference, counted on the pool independently of busy operation leases. While retained, keep at least one existing healthy idle slot from idle expiry; cancel its idle timer on retain and have `scheduleIdle`/its callback respect the reference. On the last release, re-arm normal `IDLE_DISCONNECT_MS` cleanup for idle slots. Do not keep a slot busy, reserve pool capacity, create a connection from the synchronous subscribe call, or bypass identity checks: normal `acquireClient()` and `pump()` still choose free slots, evict stale identities and obey the three-client limit. A first poll creates a client on demand. Shutdown clears references with pools and closes all slots. If the server closes an idle retained connection, the next operation discards/reconnects it through the normal pool path.
- [x] **FTP watch lifecycle and file watches — `boards/ftp/scripts/watch.mjs` and `boards/ftp/scripts/service.mjs`.** Add a coordinator modelled on `boards/ssh/scripts/watch.mjs`. Pass `contentStat` and `treeList` as callbacks from `service.mjs` when constructing the coordinator, avoiding a circular import. Parse `config.url` using `parseHref`; keep one entry per canonical lower-case connection id and validated case-sensitive path. Equivalent links share one file entry and stat poll. Retain the pool once per connection with `retainWatch`; each call to injected `contentStat({ url }, { signal })` uses `withClient` and releases the exclusive operation lease. Abort queued/in-flight work on final disposal or shutdown, then ignore late completions using generation tokens. Subscribe returns an idempotent synchronous disposer; the last listener removes that path and the last file/folder path releases the pool retention reference. Acquire the initial baseline immediately, without emitting a false change.
- [x] **FTP watch cadence and recovery — `boards/ftp/scripts/watch.mjs`, `sessions.mjs`, `connection.mjs` and `service.mjs`.** Put file interval `2_000` ms, tree interval `10_000` ms and exponential backoff cap `60_000` ms together in a named constants block. Compare `{ exists, size, mtime }`, including explicit missing-metadata markers; emit on changed metadata, deletion or recreation. Back off transient failures. The existing `normalizeError()` maps FTP 530/532 and ordinary 550 permission failures to `permission-denied`, and maps `unknown-connection`/`auth-failed` to generic failures; do not pause every permission denial or rely on those lost codes. In `createAuthenticatedClient()` tag a login-stage 530/532 failure as an internal authentication category, and in `sessions.mjs` preserve that category and `loadSavedConnection()`'s missing-record category as non-secret internal metadata through `acquireClient`/`withClient`, while retaining existing safe public error codes/messages. Preserve TLS `tls-untrusted`/`cert-changed` distinctions. Pause retries for authentication and certificate trust failures; drop the watches on a deleted saved connection. Wire successful foreground operations in `service.mjs` (including reads, tree operations, range reads and committed writes) to `resumeConnection(id)`; poll operations themselves must not count as foreground successes or recursively resume. On resumption re-read connection credentials and certificate policy through the existing pool. Report safe codes at most once per connection; never log credentials, raw server replies or certificate contents.
- [x] **FTP save publication coordination — `boards/ftp/scripts/watch.mjs` and `boards/ftp/scripts/service.mjs`.** Export `beginPublishing(connectionId, path)` from the watch module. Call it around both buffered and chunked commit publication (the temp-file rename, including any documented delete-then-rename fallback). While publication is active, cancel/suppress that target's poll timer and defer an in-flight result. On successful commit, refresh the watched path's metadata baseline after publication completes, without emitting a change for the board's own save; if the baseline refresh fails, keep the completed save successful and retry through normal polling. On failed/aborted publication, resume polling without treating the board's incomplete temp write as a target change. Handle overlapping publications with a count/sequence so a later poll cannot overwrite a newer baseline.
- [x] **FTP folder watch — `boards/ftp/scripts/watch.mjs` and `boards/ftp/scripts/service.mjs`.** Add `watch(config, path, onChange)` to the registered `ftp/connection` tree provider. Validate the UUID using `encodeHref(config?.connectionId, path)`, validate the path and callback synchronously, canonicalize only the id to lower case, and return an idempotent synchronous disposer. Share one folder entry per canonical id and exact provider path. Call injected `treeList({ connectionId }, path, { signal })`: its `withClient` queues a normal lease, `client.list()` obtains the listing, and `safeItems` applies the same validation, type mapping, metadata and 5,000-item cap as Explorer. Sort tuples of `name`, `linkKind`/`isDirectory`, `size` and `mtime`, with explicit unknown markers, plus `truncated`, to form a stable signature. Changes to visible entries or truncation signal the host. Changes only beyond the 5,000-item cap are not detectable until the visible listing changes. Skip a tick while a prior poll is in flight; after disposal abort pending work and ignore late results. Use the same backoff/pause policy as file watches.
- [x] **SSH folder watch — `boards/ssh/scripts/tree-watch.mjs`, `boards/ssh/scripts/service.mjs`.** Add a separate tree-watch coordinator. Use `retainWatch(id)` and `ensureWatchSession(record, loadAuth, identityOf(record))` from `sessions.mjs`, releasing retention after the last folder; check transport generation after `backend.readdir(path)` to discard stale results. Mirror `treeList`'s filtering, 5,000-item limit and symlink target stat: derive each representable row's name, displayed directory/type, size and mtime via `filename`, `attrs`, `backend.isSymlink`, `backend.stat`, `backend.isDirectory`, and `backend.metadata`; include truncation in the sorted signature. Preserve case and unknown markers. Share entries per id/path; establish a baseline before signaling. Put `TREE_WATCH_INTERVAL_MS = 10_000` and a 60-second backoff cap together in a constants block; skip overlapping ticks, invalidate late results on disposal, pause on host-key/auth failures and resume from successful foreground operations in `service.mjs` via a separate `resumeTreeConnection(id)` without changing existing file-watch resume behavior. Avoid holding operations between ticks and retain existing SFTP/exec backend selection and host-key checks.
- [x] **SSH registration and lifecycle — `boards/ssh/scripts/service.mjs`.** Add `watch(config, path, onChange)` to `persephone.treeProviders.register("ssh/connection", { ... })`, dispatching to `tree-watch.mjs`. Use `parseHref`/`validatePath` or the existing `connectionId` config validation; keep the exact provider path supplied by the host. Add `shutdownTreeWatches()` to the existing `persephone.service.onShutdown` callback before session shutdown, alongside the existing `shutdownWatches()` content cleanup, so all tree timers, listeners and late polls stop before `shutdown()` closes SSH transports.
- [x] **SSH manifest, docs and changelog — `boards/ssh/board-manifest.json`, `boards/ssh/README.md`, `boards/ssh/CLAUDE.md`, `boards/ssh/WHATS-NEW.md`.** Raise `minBridgeVersion` from `1.67.0` to `1.68.0`; set `minAppVersion` to `5.0.24`, which carries that bridge. Document that open root/expanded folders refresh on external changes, are polled only while watched, and stop polling when no active Explorer watches the folder. In CLAUDE.md document the tree-watch module, listing signature, cadence, retry/pause behavior and shutdown. Add a terse tree-watch line under the current unreleased `## 1.0.0` heading in WHATS-NEW; retain manifest version `1.0.0` and keep its changelog heading consistent.
- [x] **FTP board notes — `boards/ftp/CLAUDE.md`.** Document that `scripts/watch.mjs` owns shared FTP file/folder pollers and the grouped file/tree/backoff constants; `scripts/service.mjs` registers both watches, brackets save publication and stops watches before `sessions.mjs` shutdown. State that Explorer subscription lifetime controls folder polling and the pool queues each poll as ordinary work.
- [x] **FTP shutdown — `boards/ftp/scripts/service.mjs`.** Call `shutdownWatches()` first in the existing `persephone.service.onShutdown` callback, before aborting `staged` writes, `shutdownRanges()` and pool `shutdown()`. Clear timers, abort queued/in-flight poll controllers, invalidate generations, clear listeners and release every pool retention reference; never wait for a poll to fire after shutdown.
- [ ] **Manual VM verification — Claude on `persephone-vm` only.** Use FTP `vsftpd` at `172.22.0.50` (the FTP scenarios established by BT-109) and the VM's `sshd`; do not connect to other hosts. With both boards' active Explorer page open, change files from an SSH shell on the VM: create, modify and remove a remote file in the watched root and in a nested expanded folder. Confirm the open FTP and SSH folders re-list additions/removals/metadata changes without manual refresh; confirm an open file page updates when its remote size or mtime changes. Save a file from each board and verify its own save does not cause a duplicate external-change reload, while the next outside change is detected. Collapse a folder or close its page and confirm that watch polling stops; re-expand/reopen to confirm it resumes. Exercise a folder poll while a transfer/listing occupies the FTP pool and confirm the watch waits/uses a free queued operation rather than pinning a client. Check transient server interruption recovers with backoff and that auth/cert trust errors pause until foreground reconnect. Record results in this task's Notes; no customer server is in scope.

### Before → after contract

```js
// Before: FTP content provider has no watch; SSH tree provider has no watch.
persephone.providers.register("ftp/connection", { stat, readBinary, readRange, /* writes */ });
persephone.treeProviders.register("ssh/connection", { list, stat, mkdir, rename, delete });
```

```js
// After: file changes use the content watch route; folder changes use US-2262's tree route.
persephone.providers.register("ftp/connection", {
    stat, readBinary, readRange, /* existing write methods */
    watch(config, onChange) { return subscribeFile(config, onChange); },
});
persephone.treeProviders.register("ssh/connection", {
    list, stat, mkdir, rename, delete,
    watch(config, path, onChange) { return subscribeTree(config, path, onChange); },
});
```

```text
// Before (SSH): "minBridgeVersion": "1.67.0"
// After (SSH):  "minBridgeVersion": "1.68.0", "minAppVersion": "5.0.24"
```

## Concerns

- **Resolved pool model:** BT-109 has no watch reference today; BT-110 adds `retainWatch` to its existing pool. A retained healthy idle slot remains available to all operations. Stats and listings use existing `withClient` leases and queue behind a paused RETR or other occupied clients. Server-side idle timeouts still require normal reconnect handling.
- **Metadata limits:** servers can omit or round modification time, and FTP SIZE/MDTM/MLST availability varies. Compare only normalized known values and preserve explicit unknown markers in folder signatures; polling cannot detect a same-size rewrite within the server's timestamp resolution.
- **Service restart:** host replay may recreate desired tree watches after service restart. Service shutdown must synchronously invalidate local timers and late result generations; do not persist pollers in the board page or retain inactive pages' watches.
- **Polling load:** one shared poll per file path or folder path prevents duplicate work for equivalent links/pages. Tree cadence is deliberately slower than file cadence, polls only host-subscribed folders, and skips an overlapping tick.
- **No Persephone changes:** US-2262 owns the API and host lifecycle. BT-110 only consumes the documented 1.68.0 contract.

## Acceptance Criteria

- [x] FTP content `watch(config, onChange)` deduplicates equivalent connection/path links, uses BT-109 normalized size/mtime/existence, emits changes including deletion/recreation, and has an idempotent disposer.
- [x] FTP file watch keepalive references prevent pool idle disconnects without monopolizing an exclusive client; each stat uses a bounded ordinary pool operation, with backoff for transient failures and trust/auth pause until foreground resume.
- [x] FTP save commit suppresses the target during publication and refreshes its baseline after success; failed baseline refresh does not fail a committed save.
- [x] FTP tree `watch(config, path, onChange)` deduplicates exact connection/path pairs, compares sorted name/type/size/mtime listing signatures, skips overlapping polls, queues through the regular FTP pool, and stops on final disposal.
- [x] SSH tree watch uses the established SFTP or exec backend listing and emits only on a listing signature change. It has a longer folder cadence than the existing 2-second file poll, skips overlap, deduplicates subscriptions and disposes on collapse/removal/page close.
- [x] Both services stop watch timers and invalidate in-flight callbacks on shutdown. SSH registers tree watch only on `ssh/connection`; existing SSH content-watch and save behavior remains intact.
- [x] SSH manifest requires bridge `1.68.0` and app `5.0.24`; README, CLAUDE.md and WHATS-NEW explain automatic watched-folder refresh and watch lifetime.
- [ ] Claude completes manual VM verification only on `persephone-vm`, using its vsftpd at `172.22.0.50` and sshd and making external changes over SSH.

## Notes

BT-109 is implemented but uncommitted. The plan above uses the actual FTP `sessions.mjs`, `paths.mjs`, `range-reader.mjs`, and `service.mjs` interfaces as read on 2026-11-28. Claude records VM verification here during implementation.

- Implemented FTP file and visible-folder polling with shared subscriptions, normal pool leases, idle retention, retry/pause handling, foreground resume, and quiet save-publication baseline refresh.
- Implemented SSH visible-folder polling through the selected SFTP/exec backend and registered the 1.68.0 tree-watch route. The existing SSH content-watch module and behavior were left intact.
- `node --check` passed for all 11 changed `.mjs` files in the working tree, including the staged BT-108/109 files and the new FTP/SSH watch modules.
- Manual VM verification was not run. Claude will perform it on `persephone-vm`; no server was contacted.
- Manual VM verification was not run: Claude will perform it on `persephone-vm`; no server was contacted.

## Files Changed

| File | Planned change |
|---|---|
| `boards/ftp/scripts/watch.mjs` | New shared file/tree watch coordinator, interval/backoff constants, pool keepalive integration, signatures, save suppression and disposal. |
| `boards/ftp/scripts/service.mjs` | Register content file watch and tree folder watch; coordinate save publication; stop watches on service shutdown. |
| `boards/ftp/scripts/sessions.mjs` | Add watch retention to existing pool idle lifecycle and preserve safe internal login/deleted-record failure categories. |
| `boards/ftp/scripts/connection.mjs` | Identify login-stage authentication failures for internal pause decisions while preserving safe public errors. |
| `boards/ftp/CLAUDE.md` | Document watch module ownership, pooled operation behavior, cadence and shutdown. |
| `boards/ssh/scripts/tree-watch.mjs` | New SSH folder-list polling, deduplication, backoff and cleanup. |
| `boards/ssh/scripts/service.mjs` | Register tree watch and stop its coordinator before session shutdown. |
| `boards/ssh/board-manifest.json` | Set minimum bridge to 1.68.0 and minimum app to 5.0.24. |
| `boards/ssh/README.md` | Explain automatic refresh for open/watched folders. |
| `boards/ssh/CLAUDE.md` | Record tree-watch module, signature, cadence, failure handling and shutdown. |
| `boards/ssh/WHATS-NEW.md` | Add the folder-watch feature to the current 1.0.0 release notes. |
| `doc/tasks/BT-110-board-watches/README.md` | New implementation plan and VM verification checklist. |
| `doc/active-work.md` | Link BT-110 under Active immediately after BT-109. |

**No changes:** `C:/projects/persephone/**` (read-only binding contract; US-2262 owns host support); `boards/ftp/board-manifest.json` (already declares tree and bridge 1.68.0); `boards/ftp/scripts/paths.mjs` and `boards/ftp/scripts/range-reader.mjs` (reuse their existing APIs); `boards/ftp/scripts/tls.mjs` (existing trust policy); `boards/ssh/scripts/watch.mjs` (existing content-file watch behavior stays as-is); generated catalog and version manifests; screenshots and FTP release prep (BT-111).

## Live verification (Claude, 2026-11-28, persephone-vm only)

- FTP (explicit FTPS, pinned): a file created in the watched `/docs` root on the VM appeared in the open Explorer, and a server-side edit of the open `readme.txt` updated its page, both without refresh. Saving the page from Persephone left it unmodified with no external-change reload on the following polls.
- SSH: after a service restart, files created in the home folder appeared in the open tree; appending to the open `~/.profile` updated its page.
- A change made while a board service is stopped is not detected for an open file: the restarted watch takes its baseline from the already-changed file (accepted limit; reopening shows the current content).
- Not exercised: nested expanded folders on FTP/SSH, polling while a transfer occupies the FTP pool, backoff after a server outage, auth/trust pause.
- All VM test files reverted.

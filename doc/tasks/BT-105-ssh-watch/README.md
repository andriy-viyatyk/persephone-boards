# BT-105: Watch remote files by polling

## Status

**Status:** Implemented  
**Priority:** High  
**Board id:** `ssh`  
**Started:** 2026-11-28  
**Completed:** —

## Goal

Detect changes, deletion and recreation of an open SSH file while it is watched, without treating the board's own saves as external edits. Keep the connection alive for active watches and restore idle disconnect after the last watch ends.

## Background

- Binding parent: [EPIC-219](https://github.com/andriy-viyatyk/persephone/blob/upcoming-v5.0.24/doc/epics/EPIC-219.md), especially BT-105 and the connection, trust and VM-only testing decisions. [BT-104](../BT-104-ssh-sftp-service/README.md) supplies `ssh/connection`, staged replacement, one shared SFTP channel and 60-second idle disconnect. Do not publish before bridge 1.67.0 ships.
- Verified `C:/projects/persephone/assets/guides/boards/content-providers.md`, `assets/guides/agents/boards/services.md`, `src/module-service-host/provider-dispatch.ts`, `src/renderer/content/providers/ProxyProvider.ts`, and `src/renderer/api/module-service.ts`: `watch(config, onChange)` on the content provider must synchronously return a disposer function; `config.url` is the SSH href. The host sends `watchSubscribe` / `watchUnsubscribe`, forwards a string as `provider-event`, disposes on lease loss and replays watch intent after lease recovery. Events emitted synchronously during registration are dropped. Subscribe and unsubscribe have a 10-second deadline; content reads and `stat` have no deadline and accept an optional signal. Shutdown has a two-second host budget. This is not the board filesystem `persephone.watch` API.
- `src/renderer/content/source-watch.ts` routes `available` to recovery, `moved` to a path update only with details, and other strings to change. Emit `change` for metadata and existence transitions; the proxy transports no move details. `src/renderer/editors/content-host/TextFileIOModel.ts` checks `stat().exists`, marks deletion, preserves modified text and re-reads unmodified content on change. It neither suppresses provider writes nor compares content before re-reading. Current SSH `contentStat` throws for missing files, so the editor assumes they still exist.
- **Persephone follow-up:** Board tree providers have no watch route; folder auto-refresh needs a host task. `src/module-service-host/tree-provider-dispatch.ts` defines only `list`, `stat`, `mkdir`, `rename`, `delete`; `src/renderer/content/tree-providers/ProxyTreeProvider.ts` has no watch route. The fixture `integration-test/fixtures/boards/trees/tree-board/scripts/service.mjs` has no provider watch. Local and Mneme tree watches are separate capabilities. The board registers no tree watch. `persephone.refreshTree` is a board-page API, not a service tree-watch event.

## Implementation Plan

- [x] **Register and initialize:** In `boards/ssh/scripts/service.mjs`, parse `config.url` synchronously with `parseHref` and register `watch(config, onChange)` with a synchronous, idempotent disposer. Schedule asynchronous setup after return and check disposal/generation after every await. Use one entry per normalized connection ID and validated absolute path, with a listener set, one timer and at most one in-flight stat. Equivalent hrefs share it; removing one listener keeps the others, and removing the last cancels the timer, invalidates pending results and removes the entry. Initial successful stat establishes a baseline without an event; later subscribers share it. Never emit synchronously from `watch`.

  ```js
  // Before: no content watch
  stat: contentStat,
  // After: return the disposer immediately; network work starts later
  stat: contentStat,
  watch(config, onChange) { return watches.subscribe(parseHref(config.url), onChange); },
  ```

- [x] **Poll and deletion:** Add `boards/ssh/scripts/watch.mjs` with grouped, commented tuning constants `WATCH_INTERVAL_MS = 2_000`, `WATCH_BACKOFF_CAP_MS = 60_000`, and `WATCH_CONNECTION_CHECK_MS = 30_000`; group the SSH keepalive constants with the session lifetime tuning in `boards/ssh/scripts/sessions.mjs`. Poll SFTP `stat` through the shared channel; compare `{ exists, size, mtime }` from valid SFTP attributes (mtime is seconds). Treat `file-not-found` as `{ exists: false }` and emit `onChange("change")` once per observed transition, including absent→present and present→absent. Other errors are not deletion. Change `contentStat` to return `{ exists: false }` on `file-not-found` and `{ exists: true, size, mtime }` with ISO mtime using `sftpOps.metadata`. Retry transient stat failures with exponential backoff from the interval capped at `WATCH_BACKOFF_CAP_MS`; successful polls reset backoff. Never overlap stats for a path: skip a tick if its previous stat is in flight. Do not add a poll timeout or close a shared session because of a poll. Guard asynchronous results by generation. Setup failures cannot be returned by `watch`: report bounded, safe coded diagnostics and retain the baseline. Never log raw errors, connection objects, keys, passwords or passphrases.
- [x] **Session lifecycle:** In `boards/ssh/scripts/sessions.mjs`, add a watch lease kind alongside `active` and `staged`. The first watched path for a connection acquires a shared watch lease, and the last releases it; guard every idle timer scheduling and disposal check with the watch count. A watch keeps the session open even without foreground operations; after the final watch ends, idle disconnect resumes after `IDLE_DISCONNECT_MS` if no active or staged work remains. Retain watch intent and baseline across a real transport drop and reconnect on demand for the watch with exponential backoff from `WATCH_INTERVAL_MS` to `WATCH_BACKOFF_CAP_MS`; compare the retained baseline after reconnect. Share one connect attempt and SFTP channel per connection. Stop automatic retries for `host-key-changed`, `host-key-untrusted`, `auth-failed`, or `unknown-connection`; retain intent except on removal, and resume after a successful foreground operation. Other transient failures back off. Re-read the saved record and enforce trust on each reconnect; never replay mutations.
- [x] **Keepalive:** The existing ssh2 `client.connect` options in `boards/ssh/scripts/sessions.mjs` do not set keepalives. Add `KEEPALIVE_INTERVAL_MS = 15_000` and `KEEPALIVE_COUNT_MAX = 3` to its grouped commented connection/lifetime constants and pass them as ssh2 `keepaliveInterval` and `keepaliveCountMax`. A dead TCP path then becomes a transport drop; a stat that has not returned stays in flight and subsequent ticks skip it until that happens. Invalidate old channel results on drop and do not allow concurrent polls from the same generation. Do not fail foreground or staged operations from the poller.
- [x] **Removal and shutdown:** Re-read the record through `getConnection` only on initial connection/reconnect and at the slow `WATCH_CONNECTION_CHECK_MS` cadence, shared per connection rather than per path. On `unknown-connection`, stop and drop all watches of that connection, cancel retries and release its watch lease so its session can idle out; no page-to-service removal message is needed. A transient variable-store error is not removal: retain watches and retry with capped backoff. Guard pending variable requests and all late completions by generation. In `persephone.service.onShutdown`, synchronously stop and drop all watches, timers and callbacks before staged-write cleanup and `shutdown()`; do not wait indefinitely for network work and respect the two-second budget. Late completions after unsubscribe, removal, drop or shutdown must neither emit nor re-arm a timer.
- [x] **Own saves:** In `boards/ssh/scripts/service.mjs` and `watch.mjs`, maintain a per-path `publishing` counter around `publishStage`, shared by `writeBinary` and chunked writes. Polls skip that path while the counter is positive; invalidate any earlier in-flight poll result so it cannot publish a stale or fallback-gap observation. On successful publication, take one fresh target `stat`, set the shared baseline from it and emit nothing; if it fails, retain the old baseline and report a safe coded error. A failed publish leaves the baseline alone and the next poll compares normally. Handle overlapping publishes and late stats with a generation guard so an earlier completion cannot overwrite a newer baseline. Preserve commit/cancellation and 10-second host deadline semantics; never automatically retry a completed rename. A baseline refresh failure must not turn an already successful save into a failed write.
- [x] **Board notes:** Update `boards/ssh/CLAUDE.md` and `boards/ssh/WHATS-NEW.md` with watch leases, reconnect behavior and the tree limitation. Follow root release rules for a future version; BT-107 owns release preparation.

## Concerns

- SFTP v3 mtime commonly has one-second resolution. Same-size edits with unchanged mtime, or delete/recreate between polls with the same token, are invisible; the verified string event protocol supplies no change token. An external edit between our rename and the post-save stat is absorbed into the baseline, and a replacing save may overwrite an external edit. These windows are accepted.
- Suppressing the board's own publication for all listeners avoids reloading the saving page, but another open page of that path also receives no event for that save: the wire listener carries no writer identity. External changes remain broadcast to all listeners. The text editor marks a deleted file modified, so recreation clears its deleted state but preserves the modified buffer instead of automatically overwriting it.
- A non-transient reconnect failure pauses retries until a successful foreground operation; changes in that period are detected only after reconnection. `getConnection` can wait for a variable prompt. Prevent late results from resurrecting watches and handle variable failures without leaking data or declaring deletion. Verify the running host includes bridge 1.67.0 and US-2259/US-2260.

## Acceptance Criteria

- [ ] Shared canonical path subscriptions use one non-overlapping stat and one channel per connection. A watch prevents idle close; the last release permits it. Real drops retry with capped backoff, non-transient failures pause until foreground recovery, and reconnection compares the retained baseline. Unsubscribe, lease loss, removal and shutdown leave no late callbacks or timers; failed polls never falsely signal deletion.
- [ ] Existing→changed, existing→missing and missing→recreated transitions emit string `change`; `contentStat` reports absence as `{ exists: false }`. Dirty editor contents survive; external updates to a clean editor appear. State the metadata limitations above.
- [ ] Both write paths use the publishing counter and post-success stat; concurrent polling, fallback rename, failed writes and the accepted external-edit window behave as specified. A save causes no reload loop. Errors use safe codes and `ui.log` contains no secrets.
- [ ] Claude runs manual verification **only on `persephone-vm`** (host `172.22.0.50`, user `dev`, key `~/.ssh/persephone-vm`, scratch `~/persephone-ssh-test`): open a scratch text file in Persephone, leave it open over 60 seconds, edit it via `ssh persephone-vm` and see the clean page update; delete it and confirm deleted state, recreate it and confirm recovery without losing dirty text; save from Persephone and observe no reload loop. On the VM use `ss -tnp` or a `who`-style check to identify the board's SSH connection separately from the manual shell: confirm it stays open while watched and closes about 60 seconds after the last watched page closes and other operations end. Check duplicate watches, controlled drop and backoff, non-transient retry pause, connection removal and shutdown; inspect `boards/ssh/ui.log`, record outcomes and clean scratch files. Do not use customer hosts.
- [x] Verify the tree host gap remains accurately stated; do not register an invented tree watch or folder poller.

## Files Changed

| File | Planned change |
|---|---|
| `boards/ssh/scripts/watch.mjs` | Shared subscriptions, polling, snapshots, publishing counter and teardown. |
| `boards/ssh/scripts/service.mjs` | Content watch, missing-file stat, save synchronization, removal and shutdown. |
| `boards/ssh/scripts/sessions.mjs` | Watch leases, keepalives, reconnect and lifecycle hooks. |
| `boards/ssh/CLAUDE.md`, `boards/ssh/WHATS-NEW.md` | Document behavior and pending release note. |
| `doc/tasks/BT-105-ssh-watch/README.md`, `doc/active-work.md` | Task plan and dashboard link. |

**No changes:** `C:/projects/persephone/` (tree-watch host gap is separate), `boards/ssh/app.js`, `boards/ssh/board-manifest.json` (existing provider declaration and bridge suffice), `boards/ssh/lib/`, dependency build inputs, generated catalog/version manifests, SSH config and `known_hosts`; BT-106 owns exec fallback.

## Verification (Claude, 2026-11-28, persephone-vm only)

- Node harness against the VM: an external edit gave one `change` within one poll; our own save gave none; delete and recreate each gave one `change`; `contentStat` on the missing file returned `{ exists: false }`; after 70 s with no foreground activity the watch still held the session and caught an edit.
- Live app: a clean `ssh://` page picked up a server-side append; saving from Persephone left the page unmodified with no reload; deleting the file on the server marked the page deleted and kept its text.
- Session lifetime: the board's SSH connection closed ~61 s after the last watched page closed (checked with `ss` on the VM). This exposed a Persephone host bug, fixed there: lease attach replays watch intents, so a subscribe already in flight reached the board twice with one id and `watchSubscribe` overwrote the first provider watch without disposing it, leaving a watch (and the SSH session) alive forever.

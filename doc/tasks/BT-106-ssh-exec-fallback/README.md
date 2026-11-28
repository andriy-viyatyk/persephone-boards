# BT-106: Exec-channel fallback for servers without SFTP

## Status

**Status:** Implemented  
**Priority:** Medium  
**Board id:** `ssh`  
**Started:** 2026-11-28  
**Completed:** —

## Goal

Allow the SSH tree and content provider to work on a trusted SSH server that rejects the SFTP subsystem, using exec channels over POSIX `sh`. Preserve BT-104's authorization, path protection, provider behavior and staged-write guarantees.

## Background

- Binding decisions and ordering: [EPIC-219](C:/projects/persephone/doc/epics/EPIC-219.md), [BT-104](../BT-104-ssh-sftp-service/README.md); BT-105 watch is implemented first. Read [BT-105](../BT-105-ssh-watch/README.md) and its resulting implementation before starting BT-106. Its `boards/ssh/scripts/watch.mjs` polls size and mtime, borrows an already connected session without extending idle lifetime, and coordinates polling with `publishStage`; preserve those lifecycle and save-serialization rules while routing stat through the backend. Do not implement or redesign watch here.
- Verified `boards/ssh/scripts/sessions.mjs` authenticates and checks host key before `client.sftp(callback)`; it currently maps every callback error to `sftp-unavailable`, stores `entry.sftp`, resolves home with `sftp.realpath(".")`, and `acquireSession` tests `!entry.sftp`. `service.mjs` calls `sftp-ops.mjs` directly. `paths.mjs` protects `/` and the exact resolved home; preserve that rule, including both rename endpoints. `service.mjs` re-reads writable on begin, commit, buffered write and mutations, and periodically during recursive delete; chunks do not re-read it. Abort remains allowed after revocation.
- Verified against `boards/ssh/lib/ssh2.bundle.cjs` (1.17.0): `client.sftp(cb)` opens a channel then requests `sftp`; `CHANNEL_FAILURE` passes `true` to `reqSubsystem`, which constructs plain `Error("Unable to start subsystem: sftp")` with no code. Channel-open errors and errors/exit/close while waiting for SFTP ready have other shapes; an early exit constructs `Error("Received exit code ... while establishing SFTP session")` (or signal/unexpected termination), with `code` and `signal`. A numeric early exit while establishing SFTP also selects exec, including exit 127 for a missing sftp-server. Signal and unexpected termination, channel-open errors, authentication, transport loss and timeouts do not select exec. A subsystem rejection can also mean server policy denies it, so exec can itself be denied; report that failure safely.
- Verified `client.exec(command, callback)` supplies a channel on success; rejected exec produces `Error("Unable to exec")`. The channel is a duplex stream: stdout is the channel, stderr is `channel.stderr`; exit status/signal arrive via `exit`/`close`, and `channel.close()` sends channel close. Use the callback, drain both streams, end stdin, observe completion and reject missing/nonzero exit status or signal; do not infer success from stdout alone. No PTY.
- Verified `C:/projects/persephone/assets/guides/boards/content-providers.md` and `assets/guides/agents/boards/services.md`: `persephone.providers.register` uses `readBinary(config, options)`, `readRange(config, range, options)`, `stat(config, options)`, `writeBinary`, and the complete `writeBegin`, `writeChunk`, `writeCommit`, `writeAbort` group; the pipe's separate API is `beginWrite`. Ranges have inclusive `start`/`end`, max 1 MiB; buffered reads/writes cap at 256 MiB. Tree `list(config, path, { signal })` and `stat(config, path, { signal })` have no host timer; content reads and stat likewise have no host timer. Mutations and each chunk operation have a 10 s host deadline, at most 16 staged sessions, with no whole-transfer deadline. A root listing's `readOnly` controls UI, not authorization. The guide calls for eventual orphan reconciliation; BT-104 has none. Retain its current cleanup behavior and record durable recovery as a follow-up for both backends.

## Implementation Plan

- [x] **Seam and session ownership — `boards/ssh/scripts/sessions.mjs`, `sftp-ops.mjs`, new `exec-ops.mjs`, `service.mjs`:** Define a single session-bound backend interface using the operations currently invoked by `service.mjs`: `readdir`, `stat`, `lstat`, `mkdir`, `rename`, `unlink`, `rmdir`, `chmod`, `open`, `close`, `readAt`, `writeAt`, `unlinkIfPresent`, `hasPosixRename`, and `publishRename`. Keep `isSymlink`, `isDirectory`, and `metadata` as shared normalized-attribute helpers, and `withOperationTimeout` as shared deadline orchestration, rather than backend methods. Resolve home at backend initialization and add an explicit backend-level `deleteTree` operation for the different recursive-delete strategies below. Reconcile any additional BT-105 calls after it lands. Document the concrete signatures and normalized attributes in code; service orchestration and BT-105 polling call only `lease.backend`, never inspect mode or raw `sftp`. Handles may be backend-specific opaque objects. Ensure every current SFTP call, including stage cleanup, recursive delete, home and the BT-105 stat path, crosses the seam. Keep the same per-connection shared connect promise, active/staged leases, identity checks, idle disposal, drop handling and shutdown.

  ```js
  // Before (service.mjs)
  const rows = await sftpOps.readdir(lease.sftp, path);
  // After (both adapters implement this contract)
  const rows = await lease.backend.readdir(path, { signal });
  ```

- [x] **Detection — `sessions.mjs`:** After authenticated `ready`, call `client.sftp`. Only a callback error whose `message === "Unable to start subsystem: sftp"`, or whose `message` matches `^Received exit code [0-9]+ while establishing SFTP session$` and whose numeric `code` matches that exit code, selects exec for this connection; ensure the client is still live, and close/dispose the failed SFTP channel as needed. Other callback or synchronous errors retain safe coded failures and normal cleanup. Select and initialize exactly one backend, resolve and validate home, and store backend on the entry; replace `!entry.sftp` as readiness test with backend readiness. Clear backend and home on close, retry detection after reconnect, never switch during an operation or replay uncertain writes. Host-key and Test connection behavior remain unchanged.

  ```js
  // Before: every SFTP callback error becomes sftp-unavailable
  client.sftp((error, channel) => error ? reject(coded("sftp-unavailable", "SFTP is unavailable on this server.")) : resolve(channel));
  // After: recognize subsystem rejection or a numeric SFTP startup exit
  const exit = /^Received exit code (\d+) while establishing SFTP session$/.exec(error?.message || "");
  if (error?.message === "Unable to start subsystem: sftp"
      || (exit && Number.isInteger(error.code) && error.code === Number(exit[1]))) return selectExec(client);
  if (error) throw safeSftpOpenError(error);
  return selectSftp(channel);
  ```

- [x] **Command runner and path protocol — `exec-ops.mjs`, `paths.mjs`:** Implement `quotePath(s)` as a single-quoted shell word with each `'` replaced by `'\''`; never interpolate unquoted remote data. Validate absolute paths and reject NUL and newline for exec mode at every entry point, including home and listing names; skip unrepresentable names consistently rather than emit malformed records. Keep SFTP's existing accepted paths unchanged. All operands are absolute, so leading `-` in a filename cannot become an option; quote every operand and do not rely on non-POSIX `--`. Do not use `eval`, shell expansion on untrusted values, or put file data in command strings. Fixed command scripts and validated decimal offsets/counts only. Run with `LC_ALL=C` in the script. Handle stdout as bytes, cap metadata/stderr and buffered output, drain stderr even after its cap, respect backpressure for stdin, and never log raw stderr, paths containing secrets, credentials or command data.
- [x] **Listing and stat - `exec-ops.mjs`:** Probe GNU find's `-mindepth 1 -maxdepth 1 -printf` behavior on controlled fixtures before selecting it; do not assume uutils `stat` is GNU. For the fast path execute `find 'dir' -mindepth 1 -maxdepth 1 -printf ...` with quoted absolute directory and NUL-delimited fields using the literal format `%f\0%y\0%Y\0%s\0%T@\0%m\0`. Parse `%T@` as fractional epoch seconds, preserving sufficient precision for the BT-105 token and converting to ISO only at the provider boundary. Find normally reports link metadata in `%s`, `%T@` and `%m`; for a symlink whose `%Y` is a valid target kind, obtain *followed* metadata separately with the probed stat command. Skip broken links, as BT-104 does. Probe malformed/unsupported format directives and ensure names are never line-parsed. If desired, use independently probed `find 'path' -maxdepth 0 -printf ...` for single-path metadata with the same follow-link correction. Otherwise probe GNU/uutils/BusyBox `stat -L -c '%s %Y %a'` and BSD `stat -L -f '%z %m %Lp'` on a known file; also probe non-following equivalents without `-L`. Validate numeric output and fail safely if neither metadata route works.

  When find's fast path is unavailable, use a small `sh` loop over quoted directory prefix glob patterns `/*`, `/.[!.]*`, `/..?*` (handle `/` without double-slash), skipping unmatched patterns via `-e` or `-L`. Emit fixed NUL-delimited fields with `printf '%s\0'`; quote loop variables, never use command substitution for names, and use following stat for links. The fallback may launch one stat per entry; the fast path avoids that cost for ordinary entries. Parse incrementally; reject malformed/incomplete records and duplicates, enforce segment/path/href limits and 5,000 item truncation without unbounded buffering. Drain remaining output or otherwise handle early termination without mistaking SIGPIPE for success. A non-directory/unreadable directory must fail instead of looking empty. Normalize attrs (type/mode, safe size, epoch seconds); preserve tree stat `exists`, symlink `linkKind`, recursive directory `deleteMode`, href and ISO mtime. BT-105 polls the same `stat` and must retain its cancellation, baseline and lifecycle semantics.
- [x] **Reads - `exec-ops.mjs`:** `home` executes `pwd -P` at login, strips only its final newline, validates an absolute representable path and fails closed on invalid output. `readBinary` uses binary stdout from `cat` with the existing size cap. `readRange` validates inclusive offsets, limits output to 1 MiB and permits short reads at EOF. Probe actual byte-accurate `dd iflag=skip_bytes,count_bytes` support, including on uutils, before using it. Otherwise probe `tail -c +K` and `head -c M` with known bytes (`K = start + 1`); use their pipeline with explicit status handling for both producer and consumer, not POSIX sh's last-command-only pipeline status. For example, run the producer through a private FIFO with a recorded PID, wait for both processes, clean the FIFO, and accept producer SIGPIPE only when the consumer obtained the full requested byte count and producer stderr has no error; reject other producer/consumer failures. Handle EOF and missing files, and cap/drain stderr. If this safe fallback cannot be established, fail the range with a coded error rather than return corrupted data. Retain no host timer for reads/list/stat, but cancel the channel on signal.
- [x] **Staging and mutations - `service.mjs`, both adapters:** Preserve exclusive random sibling `.<name>.persephone-<uuid>.tmp`, sequential writes, mode and cleanup semantics. Exec `open(..., "wx")` creates with `set -C` (noclobber) under the remote umask, never follows an existing name; test collisions and symlinks. Stream each host chunk (at most 1 MiB) as raw binary via stdin to `cat >> 'temp'` on an exec channel without PTY, end stdin, and check channel exit before advancing. Respect stdin backpressure; never put data in command strings. Empty writes still create a temp. On commit recheck authorization and target type, obtain the existing followed target's numeric permission bits as BT-104 does, and `chmod` temp. Probe `mv -fT`; use it when available. Otherwise immediately re-check `[ ! -d 'target' ]` then `mv -f 'temp' 'target'`. Check exit status, preserve same-directory replacement and never replay an uncertain commit. The fallback has a check/rename race: a directory appearing between the check and `mv` may receive the temp. Guard missing/replaced temp, clean only owned names, and keep abort idempotent and ordered after in-flight work. Preserve BT-104's SFTP replacement/backup behavior.
- [x] **Mutation parity - `service.mjs`, both adapters:** Keep `checkTarget` and `assertMutablePath` for `/` and home for writes, mkdir, both rename endpoints and delete. `mkdir` creates one directory. Rename validates parent and refuses an existing destination, including symlinks. Probe `mv -nT` for no-clobber/no-target-directory behavior and verify the source moved because `-n` may return success when it skips. If unavailable, immediately re-check `[ ! -e 'destination' ] && [ ! -L 'destination' ]`, then `mv -f 'source' 'destination'`; explicitly document that a concurrent destination creation can race the check and be overwritten or treated as a directory. For recursive delete, put strategy behind `backend.deleteTree`: SFTP keeps BT-104's bottom-up `lstat`/unlink/rmdir walk and periodic writable rechecks; exec rechecks writable and `checkTarget`/`assertMutablePath` immediately before one `rm -rf 'absolute-path'`, with every path safely quoted. This removes a symlink itself without traversing it; a nonzero exit reports failure and possible partial deletion. Revocation after exec starts cannot interrupt individual deletions. Honor the existing deadline and cancellation without replay.
- [x] **Errors and cancellation — `exec-ops.mjs`, `service.mjs`:** Prefer explicit controlled status markers and precondition tests for missing, permission and existing targets; map to existing `file-not-found`, `permission-denied`, `already-exists`, `invalid-path`, `timeout`, `request-cancelled`, `provider-read-only`, `write-cleanup-failed`, or safe `sftp-unavailable` for an unclassified backend failure. Set `LC_ALL=C`; do not pretend arbitrary stderr reliably distinguishes all OS errors, and do not expose it to users. Bound stderr. Handle channel-open failures, nonzero status, remote signal and missing status. On AbortSignal or the existing 7,500 ms internal mutation deadline, close the exec channel, detach listeners, stop accepting data and await settlement/cleanup; handle cancellation before the exec callback by closing any late channel. Closing an SSH channel cannot guarantee a remote process has stopped or undo a rename; document uncertain outcome and never retry a mutation automatically. Preserve a single deadline across a whole mutation, including cleanup, rather than resetting it per subprocess; each host chunk request gets its own deadline. No added timer on host-unbounded reads.
- [x] **Board documentation — `boards/ssh/CLAUDE.md`, `boards/ssh/WHATS-NEW.md`:** Explain exec prerequisites (POSIX shell, supported metadata and range utilities, and core utilities), representable filenames, fallback trigger, possible crash-left temp files and cancellation limitations. Add a concise pending release note under the existing next release heading; follow root version rules when released. No manifest version bump is needed just to plan this task.

## Concerns

- POSIX does not specify `stat`, `find -printf`, or byte-based `tail`; probe behavior instead of assuming GNU, BusyBox, BSD or uutils. The authorized VM has `stat (uutils coreutils) 0.10.0` on Ubuntu 26.04 and `find (GNU findutils) 4.10.0`. Manual verification there covers those utilities only; BusyBox and BSD remain unverified. Locale, unusual names, races and permissions must not silently corrupt metadata. Newline rejection is an exec-only limitation.
- The guide calls for durable orphan reconciliation, but BT-104 has no recovery. Both backends clean owned dot-temps on abort/failure when possible; a crash can leave one behind. Durable recovery is a separate follow-up; do not add service `var.set` journaling, sweeping, or crash-boundary recovery tests here.
- POSIX shell cannot eliminate the fallback check-then-`mv` race, comparable to BT-104's backup-swap limitations. A remote process may continue after channel close; report uncertain outcomes without replay. A single exec `rm -rf` cannot periodically recheck writable once started and may partially delete before failure or cancellation.

## Acceptance Criteria

- [ ] ssh2 subsystem rejection and numeric exit during SFTP establishment select exec; channel-open, transport, auth, host-key, timeout, signal and unexpected-termination errors do not. Reconnect redetects. SFTP and BT-105 watch behavior continue to work through the seam.
- [ ] Probed GNU find fast path and shell-loop fallback preserve metadata, handle names with spaces, quotes, `$` and leading `-`, file/directory symlinks and broken links, invalid newline paths and 5,000-item truncation. Verify inclusive ranges, EOF, byte limits and both range strategies where supported; unsupported tools fail safely. Record uutils/GNU find coverage and leave BusyBox/BSD unverified unless separately tested.
- [ ] Begin/chunk/commit/abort, raw binary input, mode preservation, empty and >1 MiB files, replacement, read-only revocation, protected roots, recursive delete, cancellation and failure codes satisfy the plan. Both `mv -T` and fallback are tested where available, including their documented race. Cleanup failures are reported; crash leftovers are acknowledged. A timeout cannot report success or trigger automatic mutation replay. `ui.log` contains no secrets or raw remote errors.
- [ ] Claude uses the already configured second unprivileged sshd on the authorized `persephone-vm` only. It runs as user `dev` at `172.22.0.50:2222`, with `/home/dev/nosftp/sshd_config`, own host key `~/nosftp/host_ed25519`, pid file `~/nosftp/sshd.pid`, no `Subsystem` line, and key authentication using `~/.ssh/persephone-vm`. Claude has verified exec works and `sftp -P 2222` reports `subsystem request failed on channel 0`. There is no Docker, Podman or LXC on the VM.

  When not already running, connect as `dev` to the VM and start the configured server:

  ```sh
  /usr/sbin/sshd -f /home/dev/nosftp/sshd_config -E /home/dev/nosftp/sshd.log
  ```

  In Persephone create a separate connection to `172.22.0.50:2222`, user `dev`, key `~/.ssh/persephone-vm`; Test and explicitly trust the second sshd's displayed host key. In a scratch folder browse, open/edit/save; upload and download at least 2 MiB and compare bytes (e.g. SHA-256); mkdir, rename and recursive delete; verify read-only hides actions and stale direct writes are refused. Exercise names with spaces, single quotes, `$` and leading `-`, symlinks and broken links, ranges and mode preservation. Repeat ordinary SFTP against the VM's port 22 for regression. Record outcomes and inspect `ui.log`; clean scratch data. To stop only the second sshd:

  ```sh
  kill $(cat ~/nosftp/sshd.pid)
  ```

  Never use `pkill -f`: it can match the invoking shell. Do not disturb the VM's primary sshd.

## Files Changed

| File | Planned change |
|---|---|
| `boards/ssh/scripts/sessions.mjs` | Detect rejection, select and manage backend lifecycle. |
| `boards/ssh/scripts/sftp-ops.mjs`, `boards/ssh/scripts/exec-ops.mjs` | Implement one backend contract and portable exec operations. |
| `boards/ssh/scripts/service.mjs` | Backend-neutral provider orchestration, safe path handling and staged cleanup. |
| `boards/ssh/scripts/watch.mjs` | Route polling stat through the backend seam; preserve watch behavior. |
| `boards/ssh/CLAUDE.md`, `boards/ssh/WHATS-NEW.md` | Prerequisites, limitations and pending release note. |
| `doc/tasks/BT-106-ssh-exec-fallback/README.md`, `doc/active-work.md` | Plan, verification results and dashboard link. |

**No changes:** `C:/projects/persephone/`; `boards/ssh/lib/`, dependency build inputs, provider manifest and page UI; generated catalog/version manifests; SSH config and known_hosts. BT-105's watch design and BT-107's release work remain separate.

## Verification (Codex, 2026-11-28)

- `node --check` passed for every changed SSH `.mjs` file: `sessions.mjs`, `sftp-ops.mjs`, `exec-ops.mjs`, `service.mjs`, and `watch.mjs`.
- No unit tests, harnesses, bundle builds, or dependency installs were run, per the task instructions.
- VM and live Persephone verification remain for Claude as assigned. No runtime probe result is claimed here; the new backend probes the connected host at initialization. Record uutils/GNU find and ordinary SFTP port 22 outcomes in this section after the manual run.
- The Errors and cancellation checklist remains open for manual confirmation of deadline settlement and cleanup ordering; cancellation closes an active exec channel and maps deadline expiry safely, but a remote process may outlive channel close as documented above.

## Verification (Claude, 2026-11-28, persephone-vm only)

A Node harness drove the service's registered providers with the same suite against the no-SFTP sshd on port 2222 (exec backend; uutils coreutils 0.10.0, GNU find 4.10.0) and against the VM's normal sshd on port 22 (SFTP). All passed on both:

- Listing with a symlink to a file and to a folder (followed) and a broken link (skipped); names with spaces, a single quote, `$` and a leading `-` (listed, read, and written as `a 'b' $c.txt`).
- `stat` of a file, a directory symlink and a missing path; content `stat`.
- 2.5 MiB chunked upload (SHA-256 matches on the server), whole download and a 64 KiB `readRange` at an odd offset byte-identical, range past EOF returns the short tail.
- Overwrite keeps mode 640; empty new file is 0 bytes; no leftover temp files.
- `mkdir`, `mkdir` on an existing name -> `already-exists`, rename, rename onto an existing name -> `already-exists`, recursive delete of a tree containing a symlink to home (home untouched), delete of home -> `protected-path`, missing read -> `file-not-found`.
- Watch emits `change` on an external edit; read-only connection reports `readOnly` and refuses writes and mkdir.

The suite found one pre-existing SFTP difference, fixed in `sftp-ops.mjs`: OpenSSH answers `mkdir` on an existing name with the generic failure status, which mapped to `invalid-path`; mkdir now checks the name and reports `already-exists`. BusyBox and BSD userlands remain unverified.

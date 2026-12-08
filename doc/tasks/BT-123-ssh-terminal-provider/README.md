# BT-123: SSH board `terminal@1` provider

## Status

**Status:** Active
**Priority:** High
**Board id:** `ssh`

## Goal

Provide a real remote PTY over each saved SSH connection to the provider-neutral Terminal board in [EPIC-231](C:/projects/persephone/doc/epics/EPIC-231.md). Implementation is complete; VM verification remains with Claude under US-2308 and BT-122.

## Verified findings

- `boards/ssh/board-manifest.json` is version `1.0.0`, declares `scripts/service.mjs`, `service: true`, bridge `1.68.0`, and the `ssh/connection` tree/content provider. The service runs without an SSH page, using the committed `lib/ssh2.bundle.cjs`. `app.js` manages UUID connection IDs, names, secrets and the host-key confirmation UI. `scripts/connections.mjs` reads and validates `SSH_CONNECTIONS` through `persephone.var`; credentials are separate variables. `readConnections()` can fail if storage is unavailable or declined; do not turn that into an empty list.
- `scripts/sessions.mjs` verifies the saved fingerprint before authentication and returns `host-key-untrusted` or `host-key-changed`; `app.js` Test shows the observed fingerprint, lets the user confirm Trust/Replace, and saves it. A service cannot perform that page confirmation itself. Session entries share an SSH client by connection ID, with active, staged-write and watch leases; the last release schedules a 60-second idle disconnect, not an immediate disconnect. A changed connection identity is rejected while an active lease exists. File and folder watches and staged writes also retain the connection.
- `acquireSession()` authenticates and creates an SFTP backend or probes the exec file backend and resolves home once per pooled connection. Reuse it as-is for terminals; a terminal lease retains the pooled client for the shell's lifetime. `service.mjs` currently has no terminal channel; `authorized()` enforces `writable` for file mutations only. A shell can change the remote machine even when that file-tree switch is off; explain this clearly in the README.
- Live MCP guides `guides.agents.boards.services`, `guides.agents.boards["capability-handlers"]`, `guides.agents.capabilities.index` and `guides.agents.capabilities["client-and-wire"]` describe a service-backed `capabilities` declaration with `methods`, synchronous startup registration via `persephone.service.onChannel` and `persephone.capabilities.handle`, exact consumer `uses` grants, and provider-bound discovery. `onChannel` receives `(channel, openMessage, info)`; the router supplies `openMessage.type` and `info.interface`. Calls receive `(args, ctx)` with an abort signal. Channels are never agent-invocable; `agent: false` is enforced for calls. `send` can fail at 256 unacknowledged messages; `writable` / `whenWritable()` and close notifications are available. Limits are 16 channels per consumer, 128 per service and 1 MiB per message.
- The provider declaration requires US-2308's Persephone 5.0.25 change permitting boards to declare and use the exact `terminal` ID.
- The current `C:/projects/persephone/assets/terminal-integration/bash.sh` sources `~/.bashrc`, installs a `PROMPT_COMMAND` wrapper emitting OSC 133 D/status and A, adds B to PS1 and best-effort C to PS0. Claude adds the login-profile behavior described below to US-2308; vendor that updated script and record its source/revision and synchronization requirement.

## Contract and decisions

- Declare `terminal`, version `1`, with `open` of kind `channel`, `shells` and `connections` of kind `call`; set each method `agent: false` and provide required summaries and descriptors. No `uses` grant is needed merely to provide it. BT-122 declares `uses: [{ "id": "terminal", "version": 1 }]`, discovers providers and their declared `connections` method, and binds a page to the selected provider and ID. No SSH-specific logic belongs in Terminal. BT-126 supplies agent access through Terminal; the SSH calls do not expose credentials to agents.
- `connections()` returns `{ connections: [{ id, label }] }` from validated records (`id` and `name` only); IDs remain stable across edits. Honor cancellation and surface storage failures using recognized capability error codes and safe messages. `shells()` returns `{ shells: [{ id: "default", label: "shell" }], defaultId: "default" }`; it has no connection argument and cannot reliably know a particular server's login shell.
- `open` accepts `{ shell?, args?, cwd?, env?, cols, rows, shellIntegration?, connection? }`. SSH requires a saved `connection` ID. Validate documented fields, types, NUL-free values and integer dimensions 1–65535; reject unknown fields. Only an omitted shell or `"default"` is supported; an absolute path, any other shell or any `args` produces `invalid-open` with “not supported by the SSH provider”. Support `cwd` with POSIX-quoted `cd -- '<cwd>' &&` before the exec; a failed `cd` produces `spawn-failed`. Accept only `TERM` and `COLORTERM` in `env`, rejecting other keys with `invalid-open`; SSH servers commonly refuse client environment requests via `AcceptEnv`. Default TERM is `xterm-256color` and COLORTERM is `truecolor`; honor overrides without relying on `AcceptEnv`.
- Probe once per open with a non-PTY `exec` that prints `$SHELL`. Set `opened.label` to its basename or `"shell"` if unavailable. Set optional `opened.dialect: "posix"` when the basename is `bash`, `sh`, `dash`, `zsh`, `ksh` or `ash`; otherwise omit it. Claude adds the optional `"posix" | "powershell" | "cmd"` field to US-2308's `opened` contract.
- Successful open sends `{ type: "opened", shellId, label, shellIntegration, dialect? }` before output. Then send ordered `{ type: "output", data }` and, after draining, one `{ type: "exit", exitCode, signal }`, then close. For ssh2's `exit` event `(code)` or `(null, signalName, …)`, send `exitCode: code ?? null` and `signal: null`. An established channel gets a terminal `{ type: "error", code, message }` then closes: use only `invalid-open`, `no-shell`, `spawn-failed`, or `invalid-message`. Missing/deleted connections and unknown/changed keys map to `spawn-failed` with a safe actionable message: open the SSH board, test the connection, compare and trust the fingerprint, then retry. If establishment itself fails, use the existing capability rejection mapping with the same actionable message. Never expose fingerprints, secrets, raw ssh2 errors, terminal output or environment in logs.
- Choose **inline bash rcfile via `client.exec` with a PTY** only when integration was requested and the probed login shell is bash. The SSH exec command line runs under the login shell, so process substitution is available only when that shell is bash. Start `PERSEPHONE_SHELL_LOGIN=1 exec bash --rcfile <(printf '%s' '<quoted script>') -i`, safely quoting the vendored script and requested cwd. Buffer the session output with a strict bound until the first `ESC ] 133 ; A BEL` arrives or five seconds pass; then send `opened` with `shellIntegration: true` if the marker appeared, otherwise false, and flush all buffered output unchanged and in order. Do not remove a marker or restart the PTY on timeout. The hooks provide OSC 133 A and D with decimal exit status; B/C are best-effort.
- Claude updates US-2308's bash script so `PERSEPHONE_SHELL_LOGIN=1` sources `/etc/profile`, then the first of `~/.bash_profile`, `~/.bash_login`, `~/.profile`, instead of `~/.bashrc`, matching login-bash profile selection. Vendor that updated script. Inline setup avoids a remote temporary file; SFTP upload could leave one after failure. Forced commands, restricted shells, wrappers, slow startup and later prompt-hook overrides may prevent or break integration. A timeout reports false without restarting; markers are cooperative, not authenticated. Test profile behavior and success, nonzero, multiline and Ctrl+C.

## Implementation plan

- [x] In `boards/ssh/board-manifest.json`, add the `terminal@1` methods declaration and a suitable establishment deadline accounting for the existing 8-second connection timeout and storage unlock. Keep existing provider declarations, permissions and `minBridgeVersion`; set `minAppVersion` to `5.0.25`. Bump the board version to the next unreleased semver and use the same top heading in `boards/ssh/WHATS-NEW.md`.
- [x] Reuse `acquireSession()` in `boards/ssh/scripts/sessions.mjs` as-is, holding its active lease as the terminal lease for the whole shell lifetime and releasing it exactly once on every path. Keep the existing 60-second idle policy after **all** terminal, file, staged and watch leases end. A closing terminal must not close another shell or an active tree. Close terminal streams during service shutdown before pool shutdown.
- [x] Register both call handlers and the single `onChannel` handler synchronously in `boards/ssh/scripts/service.mjs`, delegating to a focused `scripts/terminal.mjs`. Dispatch only `info.interface` `terminal@1` plus `openMessage.type === "open"`; reject unrelated traffic. Re-read the saved record on each open, use existing `loadAuth` and fingerprint verification, and respect close/cancellation during storage, connect, probe and shell setup; dispose a late-returned stream or lease. Never require a board page for an already trusted host.
- [x] For ordinary default sessions call `client.shell({ term: "xterm-256color", cols, rows })`; use `client.exec(command, { pty: { term, cols, rows } })` for integration or a requested cwd/environment override. Quote cwd and permitted values safely, detect a failed `cd` and report `spawn-failed`. Send input in order with `stream.write`, honoring Node stream write backpressure with a bounded input queue and `drain`; apply `stream.setWindow(rows, cols, 0, 0)` on resize. Reject malformed messages with `invalid-message`. Map idempotent consumer pause/resume to stream pause/resume, independently of transport backpressure so one resume cannot override another pause.
- [x] Decode bytes with `StringDecoder` or streaming `TextDecoder`, preserving UTF-8 and escape sequences across chunks. Batch at about 4 KiB or 8 ms, without splitting surrogate pairs or exceeding the serialized message cap. Serialize sends and retain a bounded tail; pause the SSH stream while `!channel.writable`, await `whenWritable()`, drain in order, then resume only if the consumer has also resumed. On overflow close with `channel-backpressure`. Flush the decoder and output before exit; capture ssh2's `exit` event, and tolerate missing exit metadata. Handle timers, errors, channel close, revocation, client disconnect and service shutdown exactly once, including while paused or waiting for writable/drain.
- [x] On channel close close/end the SSH shell channel, not the shared client, to end the attached remote shell and its processes through PTY hangup/SIGHUP where the server supports it. Do not promise termination of detached processes or servers/processes that ignore hangup. Release the lease once; no automatic reconnect of a terminal. Preserve unrelated shells, trees and watches.
- [x] Vendor the updated US-2308 `assets/terminal-integration/bash.sh` into `boards/ssh/scripts/terminal-integration/bash.sh`, with a source/version and keep-in-sync note in `boards/ssh/CLAUDE.md`; implement the inline launch and marker wait above. Do not depend on a file in the other checkout at runtime. Add relevant user-visible errors to `boards/ssh/lang/en.json`, using service locale as appropriate; document picker use, trust, shell integration, shell's ability to modify files, lifecycle and limitations in `boards/ssh/README.md`. Add the concise release line to `WHATS-NEW.md`.

## Acceptance criteria

- [ ] Claude verifies using Persephone and **only `persephone-vm`**: Terminal's generic picker lists saved SSH IDs and labels, connects to the selected saved host, and binds the page to it. Empty, deleted, unavailable and malformed storage states are actionable; no credential appears in discovery or logs. Unknown and changed host keys are refused until explicitly verified and trusted on the SSH page.
- [ ] On the VM, bash renders and operates `vim` and `htop`, accepts input, responds to resize, reports a nonzero shell exit code, and closes its remote shell on tab close. Closing one of two sessions leaves the other and existing Explorer activity alive; closing the last lease allows the normal idle disconnect. Check page close, provider shutdown/revocation and close during connection or pause. Record actual process-hangup limitations.
- [ ] Integration on VM bash has no visible setup text; inspect raw output for A and D with correct success and nonzero statuses, including multiline and Ctrl+C. Verify `/etc/profile` and first available login profile behavior, dialect and label; test unsupported shell, rejected/forced exec and marker timeout. On timeout, integration is false and buffered output is unchanged; no shell restart occurs.
- [ ] Slow-consumer and high-volume multibyte output preserve text and ordering through `pause`/`resume` and channel backpressure, with bounded buffers; resize and input continue safely, exit follows drained output, and closing while blocked releases resources. Check invalid input/options, absent exit code/signal, and channel errors. Existing SSH file operations and watches still work with a shared pool.
- [ ] README, English strings, manifest version and changelog agree; inspect `boards/ssh/ui.log` for errors and leaked secrets. No unit tests or harnesses are introduced, and no commit is made as part of this task.

## Verification log

**2026-12-08, Persephone 5.0.25 dev, persephone-vm (Ubuntu, bash 5.3), Claude.**

- **Fixed in Persephone (US-2308):** `src/main/capability-registry.ts` filtered out board declarations of the
  backend-served `terminal` id, so this provider never registered. After the fix, `targets()` lists it with the saved
  `persephone-vm` connection (ID and label only).
- **Fixed in Terminal (BT-122):** board providers were labelled `SSH Terminal (<64-char digest>)` and the page title
  ended in the digest. Labels now use the capability title, with the board name or a short id only when two providers
  share a title; a connection page is titled `Terminal — <connection label>`.
- Passed: an unbound page `bind()`s to the SSH provider and connection; the tab title is `dev@persephone-vm: ~`;
  `run` returns output with exit codes 1 and 0; `PERSEPHONE_SHELL_LOGIN` is unset in the shell; `ls --color` renders;
  `top` draws and reads through `screen()`, `run` refuses while it holds the screen, and the prompt returns after `q`;
  closing the tab ends the session.
- Not yet checked: `vim`/`htop`, resize, two sessions plus Explorer activity on one pooled client, idle disconnect,
  unknown/changed host keys, marker timeout, slow-consumer backpressure, page close during connect.

## Files changed

| Planned file | Purpose |
| --- | --- |
| `boards/ssh/board-manifest.json`, `WHATS-NEW.md` | Capability methods, compatibility and release version. |
| `boards/ssh/scripts/service.mjs`, `terminal.mjs` | Dispatch, pooled lease use and terminal lifetime/flow control. |
| `boards/ssh/scripts/terminal-integration/bash.sh`, `CLAUDE.md` | Vendored integration and synchronization instructions. |
| `boards/ssh/lang/en.json`, `README.md` | User-facing messages, trust and usage. |

**Files with no changes:** Terminal board and Kudu board; `boards/ssh/scripts/sessions.mjs` retains its existing pool implementation.

## Notes

Planning evidence was read from the SSH board source, the running Persephone 5.0.25 MCP guides, US-2308, BT-122 and EPIC-231. The connection, flow-control and dialect additions and login-profile script update belong to US-2308. The implementation is in the local tree; acceptance checks remain pending for Claude's `persephone-vm` verification.

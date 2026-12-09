# BT-125: Kudu terminal provider

## Goal

Implement `terminal@1` for saved Kudu connections to a Linux App Service using the verified WebSSH long-polling protocol. The reviewed decision authorizes the implementation below.

## Background

EPIC-231 assigns BT-125 an investigation before Claude and the user decide implementation scope. The epic requires one terminal channel format, a page bound to one provider and connection, visible agent commands, tab-lifetime sessions and bounded output. Its stated risk is whether Kudu remote shell access accepts the current sign-in. The contract is in `C:/projects/persephone/assets/guides/boards/services-and-capabilities.md`, "Terminal channel"; the sibling implementation and plan are `boards/ssh/scripts/terminal.mjs`, `service.mjs` and `doc/tasks/BT-123-ssh-terminal-provider/README.md`.

Evidence boundary: board and Terminal behavior below is verified from the named local sources. **All Azure, Kudu, CLI and protocol assertions below are recollections, unverified — the user checks against a real App Service.** No network, Azure service, CLI tunnel or protocol was tested. "Documented" below means believed to be documented, not that documentation was inspected. A successful VFS test does not prove terminal access.

## Findings

### Existing Kudu board (verified in source)

- `boards/kudu/scripts/auth.mjs` `runAz` launches `az account get-access-token --output json`, optionally `--tenant`; it specifies no resource or scope. `getToken` caches per tenant and refreshes five minutes before expiry, and `invalidateToken` clears it. This establishes the actual CLI arguments, not the token audience or whether a terminal endpoint accepts it.
- `boards/kudu/scripts/http.mjs` `authHeader`, `requestUrl` and `requestVfs` send Bearer or Basic authorization to the saved SCM origin. `connections.mjs` `allowBearerHost` restricts bearer to HTTPS, default port and specific public, government, China and ASE SCM hostname patterns; publishing credentials can use other validated HTTP(S) origins. `requestVfs` rejects redirects, retries one CLI 401 after refresh, and limits requests to four active per connection. `testDraft` tests a VFS folder, not a shell. Do not send tokens to a new tunnel or redirected host without an explicit equivalent policy.
- `boards/kudu/board-manifest.json` grants `service: true`, with `execute: false` and `network: false`. Nevertheless the module service runs Node: `auth.mjs` `runAz` spawns the CLI and `http.mjs` `requestVfs` uses Node `fetch`; `service.mjs` `saved`, `treeList`, content operations and registrations expose VFS file/tree operations, while `onRequest` only accepts `test`. Its service has no current terminal registration or WebSocket implementation. The manifest's network setting alone does not establish whether a new service-side socket requires a different grant; verify the host's actual permission enforcement before changing it. `service.mjs` `currentWritable` gates Explorer writes, not general remote command execution: a terminal would be independently powerful even on a read-only connection and needs an explicit product/trust decision.
- `boards/kudu/app.js` `save` creates `crypto.randomUUID()` for a new connection and keeps the ID on edit; deletion and re-creation yield a new ID. It stores name, SCM URL, auth method, tenant, publishing user, start folder and writable flag via `connections.mjs` `persistConnections`; passwords live separately in `persephone.var` under `secretName(id)`. `loadConnections` validates the whole JSON array, UUID v4 IDs and case-insensitive uniqueness, returning `[]` for empty storage and throwing on malformed data. `loadSavedConnection` resolves IDs case-insensitively and retrieves the password; missing/invalid records fail. `paths.mjs` `encodeHref`/`parseHref` use the ID and home-relative path rather than host/credentials. Records contain neither OS nor subscription, resource group or app resource ID.
- There is **no `connections()` today**. A proposed call, following SSH `terminal.mjs` `connectionList`, would map `loadConnections()` to `{ connections: [{ id, label: name }] }`, with an empty array for empty storage and an actionable failure for malformed/unavailable storage, never expose host, user, password or token. IDs remain stable across edits, not delete/re-create. Names are user-controlled: document that labels must not contain credentials; do not assume the name validator enforces that contract. Re-resolve the saved ID at open time and handle deletion/change. `shells()` and OS detection need design because saved rows do not distinguish platforms.

### Linux App Service: potential real PTY

**Unverified — the user checks against a real App Service:** The SCM `/webssh/host` experience is commonly associated with connecting into a Linux app container via SSH, potentially with a real remote PTY; `/webssh` is a browser experience, not evidence that its internal endpoint is a stable public API. Its exact WebSocket URL, upgrade authentication, text/binary frame envelope, initialization and resize messages are unknown here. It would be wrong to send raw `input` frames or invent a resize schema until the deployed client/server is inspected. Confirm whether the browser obtains cookies, an intermediary token, or accepts the board's Bearer/Basic header, and whether resize reaches the container PTY. A real PTY is a prerequisite for claiming vim/htop and responsive resize; merely opening the page or a socket is insufficient.

**Unverified — the user checks against a real App Service:** `az webapp create-remote-connection` may create a local TCP tunnel to a Linux app's SSH service, after which an SSH client negotiates SSH and requests a PTY and window changes. The tunnel is a transport, not a terminal and not itself a WebSocket terminal protocol; inspect the current CLI implementation and actual tunnel handshake. It may require an Azure subscription, resource group and app name, appropriate management-plane authorization, CLI extensions and container SSH configuration/credentials. The existing record holds only an SCM URL and optional tenant; neither its CLI token nor publishing credentials establish that these additional requirements are met. Confirm whether the command applies to the target plan/container and whether Linux built-in and custom images differ. Discover any required resource/audience/scope instead of assuming the CLI's default token is suitable. Do not assume the SSH board's host-key policy can be bypassed for a forwarded endpoint.

A WebSocket client with explicit authenticated upgrade headers and controllable backpressure may need a vendored, licensed dependency; check the actual service runtime first. The repo root `CLAUDE.md` requires self-contained boards without `node_modules`. An SSH-over-tunnel route likewise needs an SSH client (the SSH board has a sibling implementation but cannot assume another board's installed files are available), plus tunnel process and host-key lifecycle. Whether any new network permission is required is unresolved; the current Node service already performs HTTP and launches `az`, and its manifest grants neither `network` nor `execute`. Preserve host allowlisting, TLS, redirect refusal and secret-safe diagnostics for every new transport.

**User / agent:** a verified PTY with input, resize, UTF-8 stream and cleanup could support interactive shells and TUIs. Agent `run` could work with verified OSC integration, or the Terminal board's `posix` fallback if the actual shell echoes input and produces the expected sentinel boundaries. This is conditional, not established by current credentials or VFS access.

### Windows App Service: command API and console

**Unverified — the user checks against a real App Service:** Kudu's `/api/command` is believed to be a documented HTTP POST accepting a command and optional directory, returning a completed JSON result with output, error and exit-code fields (often `Output`, `Error`, `ExitCode`). Check exact field casing, encoding, authentication, limits and behavior in the deployed version. It is a one-shot process: no streaming, ongoing stdin, persistent shell state or PTY. HTTP success and command exit status are different; nonzero exit codes and stderr must be preserved, not treated as a transport failure. It is useful for independent automation but cannot by itself honor a persistent interactive `terminal@1` channel or represent a shell session: do not wrap each entered line and claim equivalence.

**Unverified — the user checks against a real App Service:** The Windows Kudu debug console is believed to use a persistent WebSocket to a cmd or PowerShell process connected through pipes, without a PTY. Its endpoint, framing, session setup, echo, shell selection, resize behavior, output ordering and whether close kills the process are not verified as public, stable or documented. Capture the actual client/server protocol and authenticate both methods before designing an adapter; do not infer a frame format or exit status from `/api/command`. A pipe does not provide terminal dimensions or TUI semantics. A WebSocket close code is not a shell exit code; if no process status is delivered, send `exitCode: null`, `signal: null` after draining output. Only report a numeric exit code when the protocol actually supplies one.

A line-mode adapter is **conditional**, not yet proven conformant: `opened.shellIntegration: false` and `dialect: "cmd"` or `"powershell"` must reflect the actual selected shell; input, ordered streamed output, pause/resume with bounded backpressure, lifecycle and open-option semantics still apply. Resize may be validated and ignored only if the contract and consumer can accept the absence of a PTY; resolve this with the contract owner rather than silently advertising PTY support. Correctly reject options that cannot be honored rather than pretending `cwd`, `env`, shell/args or dimensions were applied. Do not claim TUIs work.

**User / agent:** if the socket is usable, a user may enter successive commands in the same shell and see output, subject to its pipe/echo limitations. `boards/terminal/agent-model.js` `runCommand` uses a dialect-specific visible sentinel when integration is false, then finds an echoed command and a second sentinel in rendered scrollback, with a following line; this must be tested with the actual console. PowerShell fallback derives a best-effort status; the current cmd fallback explicitly returns `exitCode: null`. Sentinels and output are forgeable; no integration means idle prompt detection is unavailable, and state-changing, input-consuming or non-returning commands can defeat capture. An unverified socket is not evidence that `run` works. The standalone command API's exit code does not make it a Terminal-board `run` session.

## Verified 2026-12-09 (Claude, against a real Linux App Service)

Checked against a development **Linux** App Service (built-in .NET 9 image, one instance) with read-only commands
only, using the same Azure CLI token the board uses today (`az account get-access-token`, no resource argument). Probe
scripts were throwaway Node scripts using plain `fetch`. This section supersedes the "Unverified" Linux notes above.

- **Auth:** `GET {scm}/webssh/host` returns 200 with `Authorization: Bearer <cli token>`; no cookie or extra login.
  The page is the open-source **WebSSH2** client over **socket.io v4** (engine.io protocol 4, `EIO=4`), path
  `/webssh/socket.io/`. Kudu sets only `ARRAffinity` / `ARRAffinitySameSite` cookies (instance affinity).
  Publishing (Basic) credentials were **not** tested.
- **WebSocket transport does not work from Node:** a direct `transport=websocket` connect and the standard
  polling-then-upgrade flow both failed with Node's built-in `WebSocket` and with the `ws` package (the upgrade takes
  ~10 s, then client frames get no answer or the socket closes with 1005). Do not depend on WebSocket.
- **Long-polling works end to end** (`transport=polling`, plain HTTPS `fetch`):
  1. `GET …/webssh/socket.io/?EIO=4&transport=polling` → `0{"sid":…,"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}`.
  2. `POST …&sid=<sid>` body `40` (namespace connect), `Content-Type: text/plain;charset=UTF-8`.
  3. Long-poll `GET …&sid=<sid>`; the body holds packets separated by `\x1e`. Server sends `40{"sid":…}`, then
     socket.io events `42[name, ...args]`: `menu`, `allowreauth`, `setTerminalOpts`, `title`, `headerBackground`,
     `footer`, `status` (`"SSH CONNECTION ESTABLISHED"`), `statusBackground`, `allowreplay`, and output as
     `42["data", "<text>"]` (already-decoded UTF-8 text).
  4. Client events: `42["geometry", cols, rows]` once after connect, `42["resize", {"cols":…, "rows":…}]`,
     `42["data", "<input>"]`. Engine ping: server packet `2` → client POSTs `3`.
  5. Close: POST `41` and `1` (joined by `\x1e`).
  6. Session end from the server side arrives as `42["ssherror", "SSH STREAM CLOSE: …"]`, `"SSH CONN END BY HOST"`,
     `"SSH CONN CLOSE"`; then polls fail. No exit code is delivered.
- **It is a real PTY:** `tty` → `/dev/pts/0`; `stty size` follows `geometry` (30×100) and a later `resize`
  (40×132); Ctrl+C (`\x03`) interrupts `sleep` (`$?` = 130); bracketed paste (`\e[?2004h`) is on; UTF-8 (`é✓`)
  round-trips; `exit` ends the session. The shell is bash as `root` in the app container (SSH to the container's
  port 2222 through Kudu); `TERM` is `xterm-color`. A login banner (ASCII art) prints first.
- **Latency:** keystroke echo round trip 140–615 ms (median ~240 ms) over polling. Usable, slower than local.
- **Sessions and cleanup:** two sessions run at once, each its own `bash` + `sshd`. Closing with `41`+`1` ends the
  remote shell within seconds; a session abandoned without a close packet is ended by the server after the ping
  timeout (gone within 55 s). Keep each session's `ARRAffinity` cookie so all its requests reach the same instance.
- **Windows App Service:** not checked (no Windows app available). The WebSSH route is Linux-only.

## Decision (Claude, 2026-12-09; the user asked to build the provider)

- **Scope: Linux App Service through Kudu WebSSH over engine.io long-polling.** A real PTY, so TUIs, resize and
  Ctrl+C work. Plain `fetch` through the board's existing `http.mjs` auth path (Bearer allowlist, Basic, redirect
  refusal); no WebSocket dependency, nothing new to vendor.
- **Windows App Service is out of scope** for this provider. Opening a terminal on a connection whose SCM site has no
  WebSSH (e.g. `/webssh/host` returns 404) fails with a clear message ("Terminal needs a Linux App Service").
  Line mode over the Windows console stays a possible later task.
- **Both auth modes go through the same header path.** CLI bearer is verified; publishing credentials are
  implemented the same way and checked by the user if they use them.
- **No exit code:** the provider reports `exitCode: null` on session end (as the contract allows when the transport
  has none).
- **Terminal access does not follow the connection's writable flag.** The flag gates Explorer writes; a terminal is a
  root shell either way. The terminal is a separate, explicit action ("Open Terminal" on a connection), and the page
  caution for agents already says they are on a live server.

## Scope options (investigation-time, superseded by the decision above)

Sizes are rough engineering estimates after access to representative services; they exclude external approvals and may grow if protocols or authentication are incompatible.

1. **Discovery spike only (1-3 days):** user checks Linux WebSSH and tunnel and Windows command/console with both saved auth modes, captures sanitized protocol and tests PTY, echo, resize, lifecycle and status. No provider promised. Lowest commitment; no immediate terminal feature.
2. **Windows line mode after spike (3-6 days plus spike):** implement a provider only if the console is reachable and the contract gaps close; deliver persistent command interaction and conditional agent `run`, no TUI. This depends on an unverified console protocol and still needs connection discovery, permissions, flow control and real-service testing. `/api/command` remains separate, not a substitute.
3. **Linux PTY plus Windows line mode (2-4 weeks plus spike):** add whichever Linux WebSSH or SSH tunnel actually works, then Windows if independently validated. Delivers the broadest experience but adds transport/dependency, authentication, security, lifecycle and cross-platform test risk. Split delivery if either route fails validation.

## Recommendation (investigation-time, superseded)

Choose option 1 now; after the user checks real services, Claude and the user decide whether option 2 or a Linux-first slice of option 3 is feasible. Prioritize a real Linux PTY when existing sign-in and secure transport are proven, and treat Windows as a separate line-mode capability. Do not promise either platform or add a provider until protocol, authentication and `terminal@1` compliance are demonstrated. The epic explicitly reserves scope selection for Claude and the user.

## Implementation plan

The verified section and decision fix the scope; the earlier alternatives and questions are historical. Use HTTP long-polling only, plain Node `fetch`, and no WebSocket library.

- [x] **Service and discovery:** Add `boards/kudu/scripts/terminal.mjs`, owning session state, and register it synchronously from `boards/kudu/scripts/service.mjs` with `persephone.capabilities.handle("terminal", "shells", ...)`, `handle("terminal", "connections", ...)`, and `persephone.service.onChannel(...)`, following `boards/ssh/scripts/terminal.mjs` `registerTerminalProvider` / `openTerminal`. Accept only `info.interface` `terminal@1` and `openMessage.type === "open"`. `shells()` returns `{ shells: [{ id: "default", label: "shell" }], defaultId: "default" }`. `connections()` uses `loadConnections()` and returns only `{ connections: [{ id, label: name }] }`; preserve opaque IDs and never include host or credentials. Empty storage gives an empty list; malformed/unavailable storage gives a safe actionable error. Names are user-supplied: README must tell users not to put credentials in labels.
- [x] **Options and identity:** Validate known keys, a nonempty saved connection ID, integer dimensions 1-65535, boolean `shellIntegration`, and message shapes as SSH does. The existing WebSSH shell is already running: accept omitted or `"default"` shell, `cwd: ""`, `env: {}` and `args: []` as absent; reject non-default shells and non-empty cwd, env or args with `invalid-open`. Validate types even for empty options. This is narrower than the generic contract's absolute-shell, cwd and env semantics; the current SSH provider also rejects arbitrary shells/args but supports cwd and TERM/COLORTERM. `boards/terminal/terminal-tab.js` `openTab` defaults cwd to an empty string and `openChannel` omits it when empty; it sends no env or args. A non-empty agent cwd receives the clear rejection. Resolve the ID using `loadSavedConnection` on every open, not a cached row; deleted/malformed records and missing credentials fail safely. Snapshot the record and credential identity and re-read before completing asynchronous startup; if edited/deleted during open, close the new session and report a retryable changed/deleted connection. Each subsequent open uses current settings; existing sessions retain their own snapshot. Do not gate terminal access on `writable`.
- [x] **Authenticated HTTP:** Extract the common authenticated request core in `boards/kudu/scripts/http.mjs` from `requestVfs`: preserve canonical SCM origin validation, `allowBearerHost`, `authHeader`, cached token/refresh and one CLI 401 retry, Basic auth, manual redirect refusal, safe errors, abort and shutdown. Keep `requestVfs` and its VFS encoding/queue semantics unchanged. Add a narrowly scoped WebSSH request function that constructs only `/webssh/host` and `/webssh/socket.io/` on that same origin with URL-encoded `EIO`, `transport`, and `sid`; never accept a server-supplied destination. It must support caller headers (including Cookie), repeatable string `bodyFactory` for retried POSTs, `acceptStatuses`, response headers and body, and abort signal; its sessions need their own bounded concurrency so long polls cannot exhaust the existing four VFS slots or starve POSTs. Fetch resolves on headers, so explicitly bound and consume/cancel each response body and keep abort coverage until consumption completes. Never log URL query, sid, cookies, auth, terminal input or output.
- [x] **Availability:** At open, authenticated `GET /webssh/host` first, accepting 404 to map to translated `errors.terminalLinuxOnly` ("Terminal needs a Linux App Service."); cancel/consume its body. Other status/auth/transport failures retain their distinct safe actionable mapping, rather than labeling every failure Windows. An absent WebSSH endpoint is not OS detection proof. Feed any affinity cookies from this response into the same session jar.
- [x] **Polling session:** Each channel has its own sid, cookie jar, abort controller, timers, queue and session lifecycle. Capture individual `Set-Cookie` headers with `headers.getSetCookie()`; store cookie name/value pairs scoped to the validated SCM origin, especially `ARRAffinity` and `ARRAffinitySameSite`, update on every response and send `Cookie` on subsequent requests. Never share jars between sessions. GET the verified polling URL and parse/validate the engine `0` JSON (`sid`, ping interval/timeout, maxPayload); POST `40` as `text/plain;charset=UTF-8`. Split each poll body on `\x1e`, preserve packet order, wait for namespace `40`, then send `42["geometry",cols,rows]` once before later `42["resize",{"cols":...,"rows":...}]`; enqueue input as `42["data",text]`, and respond to engine `2` with `3`. Ignore recognized non-data status/UI events, handle malformed protocol safely, and pass `42["data",text]` through as already-decoded UTF-8 strings. Bound handshake, response and queue sizes using the advertised `maxPayload` and a local cap; enforce a bounded startup deadline and cancellation.
- [x] **One POST at a time:** Serialize *all* POSTs per sid through one queue, including connect, geometry, input, resize, pong and close; coalesce adjacent input into packet batches separated by `\x1e`, preserving ordering and respecting encoded `maxPayload`. Bound queued input (SSH uses 1 MiB), close on overflow with `channel-backpressure`; never retry a failed POST except the HTTP core's single 401 retry, and never run two POSTs concurrently. Ping/pong must remain serviceable while output is paused, but a server ping is only visible in a received poll: a prolonged full channel/consumer pause can therefore exceed the server ping timeout and end the session; do not issue a new GET merely to bypass backpressure.
  Each session has at most one outstanding long-poll GET and at most one outstanding POST, independently of other sessions; neither uses the VFS four-slot limiter. Give each long-poll GET a timeout slightly above the negotiated ping interval plus ping timeout (50 seconds for the verified 25 s + 20 s values), including body consumption, and abort a hung request. On resume after a pause, issue the next permitted poll if needed to discover a server timeout; if it fails, drain buffered output and deliver the single null exit once the channel is writable.
- [x] **Flow and exit:** Match `boards/ssh/scripts/terminal.mjs`: validate input/resize/pause/resume; serialize channel sends, use `channel.writable` and `whenWritable()`, and batch output around 4 KiB / 8 ms without splitting Unicode code points or exceeding the 1 MiB serialized message limit (`src/shared/capability-limits.ts`; the window is 256 messages). Stop issuing the next poll while consumer-paused, channel window is full, or queued output cannot drain; one already-in-flight response may still arrive, so cap both the response and buffered output at 1 MiB, closing with `channel-backpressure` on overflow. Resume only when both consumer and channel permit it; keep input/resize POSTs independent of output pause. For `ssherror` end events or a failed poll after opening, stop polling, process all data from that response in order, drain queued output, then send exactly one `{ type: "exit", exitCode: null, signal: null }` and close. Before `opened`, report a safe `spawn-failed` error then close; malformed consumer messages use `invalid-message` then close. A closed consumer need not receive an exit.
- [x] **Bash integration:** Copy `boards/ssh/scripts/terminal-integration/bash.sh` to `boards/kudu/scripts/terminal-integration/bash.sh`, with a source/keep-in-sync note. SSH passes its setup as an exec request; WebSSH must type into an already interactive shell. If integration is requested, collect the banner and first prompt: after the first `data` event wait for 300 ms without output, with a hard cap of 4 s after namespace connect, before sending setup. Buffer this pre-setup output (bounded to 1 MiB) for delivery as soon as `opened` is sent. If no data arrives by the cap, send setup then. Send exactly one input packet, ending in `\r`, containing `TERM=xterm-256color COLORTERM=truecolor exec bash --rcfile <(printf '%s' '<quoted script>') -i`; safely shell-quote the script. Do not use `stty`, echo filtering or `PERSEPHONE_SHELL_LOGIN=1`: the login shell already ran its profiles, and the script's normal branch sources `.bashrc`.
  From the moment setup is sent, suppress output in a separate buffer bounded to 1 MiB until OSC 133 A, recognizing a marker split across packets. On A, discard only the suppressed text before A; send `opened` with `{ shellId: "default", label: "bash", dialect: "posix", shellIntegration: true }`, flush the pre-setup banner and prompt, send `\r\x1b[2K` to clear the original prompt line, then forward the stream starting with A. On a five-second timeout measured from sending setup, send `opened` with integration false, flush pre-setup output first and release all suppressed output unchanged; do not restart the shell. Bound both buffers and fail with `channel-backpressure` on overflow. `boards/terminal/terminal-tab.js` stores the `opened` message and resolves `openedPromise`, while `agent-model.js` reads `tab.opened.shellIntegration` to choose markers or the `posix` sentinel fallback. Its output handler does not explicitly reject early output, but the contract requires `opened` first; buffer rather than publish an undecided flag or early output. If integration is not requested, send no setup line at all and report `shellIntegration: false`, `dialect: "posix"`; TERM remains `xterm-color`. Confirm the integrated TERM survives rcfile startup. Hooks are cooperative and can later be overridden.
- [x] **Cleanup:** Register close listeners before asynchronous setup and guard every continuation; cancellation after a late handshake must still close that sid. Channel/tab/page close, startup failure after sid creation, and service shutdown queue `41\x1e1` exactly once, with a bounded best-effort wait; abort the outstanding GET, drain/stop POST queue in order, then clear timers, listeners and credentials. Await closing all terminal sessions in `service.mjs` `onShutdown` *before* `shutdownHttp()` aborts requests and clears auth. Forced process termination or a failed network may prevent the packet; the server's verified ping timeout then cleans up. Do not let closing one session affect another or Explorer requests. Service revocation/channel close must use the same idempotent path.
- [x] **Manifest and UI:** In `boards/kudu/board-manifest.json` mirror SSH's `terminal` v1 declaration: `open` channel and `shells`/`connections` calls, each `agent: false`, with SSH's 60000/10000/60000 ms timeouts. The Terminal board's `terminal.session` open capability supplies agent access separately. In `boards/kudu/app.js` `menuItems`, add `actions.openTerminal` for each saved row regardless of writable; use SSH's exact `persephone.capabilities.invoke("terminal.session", { connection: c.id }, { version: 1 })` mechanism, handle `reply.result.error` and `no-handler` using translated notices. It opens a fresh Terminal page bound by the connection ID (`boards/terminal/binding.js`).
- [x] **Permissions and release:** Keep `service: true`, `network: false`, `execute: false`: `C:/projects/persephone/src/shared/capability-contract.ts` requires a service path and service permission for non-open capability methods; `src/main/module-service-supervisor.ts` checks the service grant, and `src/shared/i18n/en/board.ts` states the service process can access network regardless of other board permissions. Existing `http.mjs` uses Node fetch in that service. Keep `minBridgeVersion: "1.68.0"`; SSH's terminal provider requires `minAppVersion: "5.0.25"`, so raise Kudu from 5.0.24 to 5.0.25 for the same platform capability. Bump Kudu `1.0.0` to `1.1.0` and add matching top heading and one concise line to `boards/kudu/WHATS-NEW.md`.
- [x] **Documentation and strings:** In `boards/kudu/README.md`, describe the context-menu action, Linux-only WebSSH, login banner, slower polling, separate terminal power despite Explorer read-only, session lifetime, missing process exit status, Basic auth's unverified live status and no credentials in connection labels. Update `boards/kudu/CLAUDE.md` for the module, protocol, cookie isolation, auth reuse, bounded flow and integration copy. Add English keys in `boards/kudu/lang/en.json`: `actions.openTerminal`, `errors.openTerminal` (with `{detail}`), `errors.terminalMissing`, `errors.terminalLinuxOnly`, `errors.terminalStorage`, `errors.terminalMalformed`, `errors.terminalDeleted`, `errors.terminalChanged`, `errors.terminalOpen`. Use service locale with English fallback as SSH does. Other packs are translated by the user/completion step.

Before -> after, key wiring (illustrative; preserve existing handlers):

```js
// service.mjs: before
persephone.service.onShutdown(async () => { /* existing HTTP shutdown */ });
// after
registerTerminalProvider();
persephone.service.onShutdown(async () => {
    await closeTerminals();
    // then existing shutdownHttp() and remaining cleanup
});
```

```js
// app.js: before
{ id: "kudu-open", label: t("actions.open"), onClick: () => openTree(c) }
// after: add a separate context-menu item
{ id: "kudu-terminal", label: t("actions.openTerminal"), onClick: () => openTerminal(c) }
// openTerminal invokes terminal.session with { connection: c.id }, version 1.
```

## Concerns / open questions

The scope, protocol, writable policy and no-exit-code decision are settled above. The generic contract's advertised arbitrary shell/cwd/env behavior exceeds what this WebSSH implementation can guarantee; reject unsupported options explicitly and resolve that compatibility limitation before claiming full contract conformance. Basic auth and setup behavior on other Linux images are not live-verified; test when available. An accepted limitation is that a consumer pause or full window lasting roughly 45 seconds (the verified 25-second ping interval plus 20-second timeout) may end the remote session because no new GET is issued to bypass backpressure. If the session dies while paused, detect the failure when polling can resume, drain buffered output and send the single null exit when the channel is writable. Close is best effort if the network or process is lost. Never record service names, hostnames, addresses, secrets, terminal content or customer data in task evidence.

## Acceptance criteria

Investigation delivery:

- [x] Trace current auth, saved IDs, service reach and proposed discovery to named source functions; distinguish current behavior from proposed behavior.
- [x] Compare Linux PTY routes and Windows command/console routes, agent and user outcomes, contract gaps and options; identify external facts as unverified. No implementation or live-service claim.
- [x] Record the decision and real-service checks for the subsequent implementation discussion.

Provider acceptance:

- [ ] Saved connections discover as IDs and labels only; deleted, changed, malformed and unavailable storage fails safely. Opening without WebSSH gives the translated Linux-only message; other auth and transport errors remain distinct. Both auth paths reuse the existing policy; Basic live coverage is recorded if available.
- [ ] Linux sessions honor geometry, resize, input, UTF-8 and independent lifecycle, including read-only Explorer connections. Output is bounded, ordered, paused/resumed and drained before exactly one null-status exit; invalid options/messages and overflow fail correctly. No secrets or terminal content appear in diagnostics.
- [ ] Integration reports true only after A; the banner and first prompt are delivered before the cleared prompt and A, setup echo is suppressed, integrated `TERM` is corrected and OSC D yields agent `run` status. Timeout releases suppressed text unchanged, reports false and permits `posix` fallback; `opened` always precedes output. Without integration no setup is typed.
- [ ] Manifest, permissions, version, changelog, English messages and documentation match the plan; optional unsupported open options are explicitly rejected and their contract limitation is resolved before claiming full conformance.

## Verification

Claude runs the live checks in Persephone against **a Linux App Service** using **read-only commands only**; Codex cannot run Persephone. Do not inspect environment variables, logs, data or config files, and do not record identifying service details or command output.

- [x] Open from the connection context menu and provider discovery, including with writable off. Check `tty`, `stty size`, resize and `stty size` again; verify Ctrl+C interrupts `sleep`, and UTF-8 echo renders correctly.
- [ ] Open two tabs, close one and confirm the other remains usable (done, see log); close page and service during open, pause and active sessions. Check a missing WebSSH route's translated failure where available.
- [ ] Use the Terminal agent's `run` for `uname -sr` and `whoami` (done, see log); verify integration/prompt markers and fallback, output ordering and null process exit. Exercise slow consumer pause/resume and bounded backlog with generated text only.
- [ ] Check saved connection deletion/change and malformed storage, supported authentication paths when available, no redirected credential delivery and no secret disclosure. Verify the manifest and changelog versions agree.

### Verification log — 2026-12-09 (Claude; Persephone 5.0.25 dev; a Linux App Service; Azure CLI sign-in; read-only connection; read-only commands)

- **Found and fixed:** every long-poll after the handshake was rejected by `http.mjs` `webSshUrl` ("terminal request
  options are invalid"): `terminal.mjs` `request()` built the polling query from `extra.query` only, and `poll()`
  passes none, so `EIO`/`transport` were missing. `request()` now always sends `EIO=4&transport=polling` (plus `sid`).
  It surfaced only as the generic "Could not establish the terminal connection" because `invalid-request` has no
  mapped message, and the Terminal page then closed itself (its open intent failed).
- **Testing note:** after the manifest gained the `terminal` capability, the running service failed to start
  ("Capability call method is not declared") until the Kudu board page was reloaded, which refreshed the manifest.
- Open Terminal from the connection's context menu opens "Terminal - <connection name>"; the tab shows the App Service
  banner, then the integrated prompt; no setup text is visible. `opened` arrived ~3.4 s after open with
  `shellIntegration: true`, `dialect: "posix"`.
- Agent `run("uname -sr; whoami; tty; stty size; echo $TERM")` returned the right output with `exitCode: 0`; `TERM` is
  `xterm-256color`; the size matched the page (62x172). `run("false")` returned `exitCode: 1`.
- `sleep 30` + Ctrl+C gave `^C` and a fresh prompt. UTF-8 `é✓` renders. Resize: with the page shown side by side,
  `stty size` became 62x68.
- Two tabs: `ps -eo comm | grep -cx bash` went 4 -> 5 with the second tab and back to 4 after closing it; the first
  tab kept working.
- Not checked: publishing (Basic) credentials, a Windows App Service (no WebSSH), slow-consumer backpressure, storage
  failure paths, close during startup.

## Files changed

| Planned file | Purpose |
| --- | --- |
| `boards/kudu/scripts/terminal.mjs` | Polling protocol, channel flow, integration and session lifecycle. |
| `boards/kudu/scripts/http.mjs`, `boards/kudu/scripts/service.mjs` | Shared authenticated HTTP core; registration and shutdown ordering. |
| `boards/kudu/scripts/terminal-integration/bash.sh`, `boards/kudu/CLAUDE.md` | Self-contained bash hook and maintenance notes. |
| `boards/kudu/app.js`, `boards/kudu/lang/en.json` | Context-menu action and English messages. |
| `boards/kudu/board-manifest.json`, `boards/kudu/WHATS-NEW.md`, `boards/kudu/README.md` | Capability, release version and user documentation. |
| `doc/tasks/BT-125-kudu-terminal-provider/README.md`, `doc/active-work.md` | Plan and dashboard wording. |

**Files with no planned changes:** `boards/kudu/scripts/auth.mjs`, `boards/kudu/scripts/connections.mjs`, `boards/ssh/`, `boards/terminal/`, other language packs and Persephone platform sources. No WebSocket dependency is added.

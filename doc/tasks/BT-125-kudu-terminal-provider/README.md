# BT-125: Kudu terminal provider investigation

## Goal

Determine whether the Kudu board can offer `terminal@1` for Linux and Windows App Service using its existing connections, and propose a scope for a later implementation. This is an investigation only; no provider has been implemented or tested against Azure.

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

## Scope options

Sizes are rough engineering estimates after access to representative services; they exclude external approvals and may grow if protocols or authentication are incompatible.

1. **Discovery spike only (1-3 days):** user checks Linux WebSSH and tunnel and Windows command/console with both saved auth modes, captures sanitized protocol and tests PTY, echo, resize, lifecycle and status. No provider promised. Lowest commitment; no immediate terminal feature.
2. **Windows line mode after spike (3-6 days plus spike):** implement a provider only if the console is reachable and the contract gaps close; deliver persistent command interaction and conditional agent `run`, no TUI. This depends on an unverified console protocol and still needs connection discovery, permissions, flow control and real-service testing. `/api/command` remains separate, not a substitute.
3. **Linux PTY plus Windows line mode (2-4 weeks plus spike):** add whichever Linux WebSSH or SSH tunnel actually works, then Windows if independently validated. Delivers the broadest experience but adds transport/dependency, authentication, security, lifecycle and cross-platform test risk. Split delivery if either route fails validation.

## Recommendation

Choose option 1 now; after the user checks real services, Claude and the user decide whether option 2 or a Linux-first slice of option 3 is feasible. Prioritize a real Linux PTY when existing sign-in and secure transport are proven, and treat Windows as a separate line-mode capability. Do not promise either platform or add a provider until protocol, authentication and `terminal@1` compliance are demonstrated. The epic explicitly reserves scope selection for Claude and the user.

## Concerns / open questions

- **Unverified — the user checks against a real App Service:** Which Linux plan, image and SSH configuration are available? Does SCM WebSSH accept the current bearer audience or publishing Basic credentials, directly or only via browser cookies? What are the precise frames and resize messages? Is the interface supported?
- **Unverified — the user checks against a real App Service:** Does the CLI tunnel require resource identifiers, an extension, management-plane roles, a different token resource, or separate SSH credentials? How are server identity, token renewal and cleanup handled? Which networks/private endpoints and disabled publishing credentials affect access?
- **Unverified — the user checks against a real App Service:** What is the Windows console endpoint and wire format, which auth modes and shell choices work, does it echo commands, emit prompt/output/status, propagate Ctrl+C, and kill processes on socket close? Test cmd and PowerShell separately, including nonzero and stderr. Is its API stable and supported?
- How should the interface disclose that commands can change files even when the existing Explorer connection is read-only? How are OS, supported shells and authentication failures discovered without leaking credentials? What happens on edit, deletion, shutdown or trust revocation during a session?
- Can a line-mode provider meet the normative resize, cwd, env and shell requirements, or must the platform contract explicitly define reduced capabilities? Can its socket actually be paused without unbounded buffering? How will user-facing labels avoid user-entered secrets? Which host permission applies to service-side WebSockets?

## Acceptance criteria

Investigation delivery:

- [x] Trace current auth, saved IDs, service reach and proposed discovery to named source functions; distinguish current behavior from proposed behavior.
- [x] Compare Linux PTY routes and Windows command/console routes, agent and user outcomes, contract gaps and options; identify external facts as unverified. No implementation or live-service claim.
- [x] Record the decision and real-service checks for the subsequent implementation discussion.

Before any provider is accepted:

- [ ] User checks representative Linux and Windows App Services, both available auth modes, documented support, actual frames, token audience/roles, echo, resize, output, failure/status and session cleanup; record sanitized evidence and unavailable combinations.
- [ ] Claude and user choose scope; resolve line-mode contract, read-only semantics and permissions. Validate saved-connection discovery and no credential disclosure, including deleted/malformed storage and changed records.
- [ ] For every shipped route verify open/options, input, ordered UTF-8, bounded pause/resume, errors and exactly one drained exit, close/revocation and independent sessions against `terminal@1`. Verify TUI and resize only for a genuine Linux PTY; verify visible Terminal-board `run` success and nonzero behavior separately for each supported shell, including cmd's null status limitation.

## Files changed

| File | Purpose |
| --- | --- |
| `doc/tasks/BT-125-kudu-terminal-provider/README.md` | Investigation and proposed scope. |
| `doc/active-work.md` | Move BT-125 to Active and link this document. |

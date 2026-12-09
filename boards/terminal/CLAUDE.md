# Terminal board notes

## Purpose

Terminal is a self-contained Persephone board consuming the `terminal@1` capability. Each page binds once, when it opens, to a provider and optional connection: the target of the `terminal.session` request that opened it, otherwise the local provider. There is no provider picker. Its terminal tabs own distinct channels and xterm instances. Restoring a page recreates saved tabs as ended, then re-attaches those whose provider still holds the session (terminal@1 resume); restarting an ended tab always requires an explicit user action.

## Key files

- `board-manifest.json`: identity, minimum app/bridge versions, capability grant, and settings.
- `index.html`, `style.css`, `app.js`: page shell and application composition.
- `board-context.js`, `binding.js`, `terminal-tab.js`, `tab-list.js`, `settings.js`, `toolbar.js`, `shell-menu.js`, `theme.js`, `page-state.js`: focused application modules.
- `agent-model.js`: AiVision session model, target discovery, agent input and rendered-output capture.
- `lib/`: committed browser bundles, xterm CSS, licenses and version inventory.
- `scripts/build-xterm.mjs`: reproducible browser build from locked packages.
- `lang/en.json`: English board UI and errors.
- `README.md`: use, permissions, keyboard shortcuts, lifecycle and rebuild instructions.

## Build

From this directory, run `npm run build` using the pinned dependencies already in `node_modules`. Do not load packages from runtime `node_modules`; the frame uses local `lib/` assets only. Do not add CDN resources or unit-test harnesses as part of this board task.

## Capability contract

Discover with `persephone.capabilities.providers("terminal")`, filter exact version 1, and pin opens using `persephone.getCapability("terminal", { version: 1, provider })`. The selected `handlerKey` is saved for identity checking because the proxy selector accepts `provider`; ambiguity must be surfaced rather than resolved by switching. Call `connections()` only when the provider declares it, and pass its opaque selected connection ID only for that bound remote provider. Local opens omit `connection`.

An `open()` channel receives ordered `opened`, `output`, `exit`, and `error` messages. Send `input`, `resize`, `pause`, and `resume` with channel backpressure handling. Closing is the kill request. Keep `opened.shellIntegration` and dialect for later consumers; terminal text is not trusted command output.

## Lifecycle and state

`pageState` stores only binding identity, shell IDs, per-tab provider session IDs, titles, tab order, selection and bounded panel width. Board storage (`persephone.storage`) keeps `fontSize` and `panelWidth`, the last width the user set, which a page without its own saved width opens with (default: collapsed, 40 px). Never persist credentials, environment, output or live channel references. Binding a new page opens the first default-shell process; `app.js` binds local only when the page has no saved binding and no opening request (`persephone.intent.get()`, set with the bridge port before the first capability call resolves). On reload, rebuild terminal surfaces and call `open()` only when the user chooses New terminal or Restart.

Resume: `binding.js` detects it from the provider's declared methods (`sessions` call, resumable `attach` channel; `bindingSupportsResume()`), and a tab saves `opened.sessionId` only then. `teardownAll` (pagehide) closes only tabs without a session id: a vanished channel is a detach and the provider keeps the session; `closeTab` still closes (the kill). `session-resume.js` runs at the end of `startApp`: one `sessions()` call, `attach({ sessionId, cols, rows })` for each saved id the provider lists (`opened.resumed` resets xterm, then the screen arrives as output), `state.sessionGone` for unlisted ids, and orphan sessions (listed, no tab) are attached then closed. `state.resumeGate` makes `openTab` wait meanwhile so a new tab is not an orphan. A `channel-detached` close (another view took the session over) prints `state.takenOver`, keeps the id and does not save page state. OSC 133 markers are not restored, so agent `run` reports no prompt until the next one. Dispose channel listeners and xterm addons once, and guard callbacks with each tab generation.

Persephone owns the page title through `setPageTitle()`. The board has no header or footer of its own: `toolbar.js` declares the page toolbar each frame start (Restart only while the visible tab has ended, re-declared with `set()` because controls cannot be hidden; the search icon; the font-size menu, an inline-SVG "f" icon whose items mark the current size with a check because menu items have no checked state) and puts the binding label in `toolbar.setText()`; `report()` shows notices as one `persephone.statusBar` text item. The font-size choice saves its shared board-wide choice in `persephone.storage` and applies to every tab. Theme updates come from `getTheme()` / `onThemeChange()` and live CSS variables.

The remaining live terminal validation, including local shell behavior, CSP/WebGL fallback, clipboard gestures, high-volume pause/resume and clean-checkout execution, belongs to Persephone's app verification and BT-124; do not claim it passed based on the vendoring build.

## Agent access

`terminal.session@1` is an agent-visible open capability and always opens a fresh page. Its model is
published after the main view initializes. Target selection for an opening request must
discover grant-filtered v1 registrations, pin by provider, report ambiguous provider keys, and never
select by label. The model exposes the visible xterm only; do not publish channel or raw terminal
objects. Agent command capture is cooperative because users can type concurrently and terminal output
can forge OSC/sentinel boundaries. Preserve those cautions in future changes. Run/waitFor timers allow
up to 600 seconds; the AiVision member call timeout is statically 605 seconds.

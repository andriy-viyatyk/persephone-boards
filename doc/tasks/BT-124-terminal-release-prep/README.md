# BT-124: Terminal epic — verification and release prep

## Status

**Status:** Active
**Priority:** High
**Epic:** [EPIC-231](C:/projects/persephone/doc/epics/EPIC-231.md)

## Goal

Close the core of EPIC-231: run the exit checks, and make the Terminal board (new) and the SSH board (1.1.0) ready to
publish, with consistent docs, changelogs, a screenshot without personal data and full translations.

## Background

- Neither board version is released. Terminal is a new board: its `WHATS-NEW.md` has `1.0.0` and `1.0.1` headings, both
  unreleased. SSH's top heading is `1.1.0` (the terminal provider).
- The SSH board ships 18 packs in `boards/ssh/lang/` (`en` plus 17). BT-123 added English messages there that the
  other 17 packs lack. The Terminal board ships only `lang/en.json` (121 lines).
- `boards/terminal/scripts/hello.js` is a scaffold leftover; the other two scripts (`build-xterm.mjs`,
  `xterm-entry.js`) build `lib/terminal-vendors.js`.
- Verification already done is recorded in BT-122, BT-123 and BT-126 (Windows local, SSH to `persephone-vm`, agent
  model). Persephone fixes found while verifying are recorded in US-2308.

## Implementation plan

### Docs and translations (Codex)

- [x] Terminal is a first release: merge its `WHATS-NEW.md` into one `## 1.0.0` entry ("First release: …", terse
      lines), and set `board-manifest.json` `version` to `1.0.0`.
- [x] Delete `boards/terminal/scripts/hello.js`; confirm nothing references it (`package.json`, manifest, README).
- [x] Review `boards/terminal/README.md` and `boards/ssh/README.md` against the code as it is now: provider picker and
      labels (title, then board name or short id only when two providers share a title), page title
      `Terminal — <connection>`, toolbar font size, keyboard shortcuts, restore behavior (restored tabs stay ended
      with Restart), agent access (`terminal.session@1`, `targets()` / `bind()` / `newTab()`, tab `run` / `screen` /
      `type` / `keys` / `waitFor`), SSH terminal trust and what a shell can change. Fix what disagrees; keep it short.
- [x] Add a `screenshot.png` reference to the Terminal manifest (Claude supplies the image; see below).
- [x] Translate the Terminal board's `lang/en.json` into the 17 languages the SSH board ships (`be de es et fr hu it
      ja ko lt lv pl pt-BR ro sk uk zh-CN`), and add the BT-123 English messages missing from the 17 SSH packs.
      Keep keys, placeholders (`{name}`) and key order identical to `en.json`; keep product and protocol names
      (Persephone, SSH, PowerShell, bash, xterm, OSC) untranslated. Translate yourself; no machine-translation
      service or network.

### Exit checks and screenshot (Claude)

- [x] SSH to `persephone-vm`: `vim` and `htop` render and respond; resize; two tabs, close one, the other survives.
- [x] Agent exit: a test agent with only the `call` tool answers "check the disk space and the five largest log
      folders on persephone-vm" through an SSH Terminal page, every command visible in the tab.
- [x] `boards/terminal/screenshot.png` from an SSH page to `persephone-vm` (no user name, paths or hostnames other
      than the VM's).
- [ ] The user checks the user exit criteria themselves (Windows `claude` / `codex` sessions, Persephone running on
      the VM).

## Concerns

- Running the VM and dev Persephone together is tight on memory; do the VM checks in one short window, then stop the VM.

## Verification log

**2026-12-08, Persephone 5.0.25 dev, SSH to persephone-vm, Claude.**

- `htop` rendered with its F-key row clipped: the fit addon subtracts the `.xterm` element's padding, not the host's,
  so a padded host got one row too many. **Fixed** in `style.css` (padding moved to `.xterm`); 44 rows now fit and
  `htop` redraws after the resize, confirming remote resize.
- `vim`: open, insert, Escape, `:wq` — the file holds the typed line. Two tabs: closing one ended its background
  `sleep` (hangup), the other tab kept running.
- `screen()` / `scrollback()` padded every line of a full-screen program to the terminal width. **Fixed:** each line
  is trimmed after wrapped rows are joined.
- **Agent exit, first run: failed.** The test agent started on the SSH page, found no command control there, and
  `helpSearch("run command on ssh connection")` ranked `proc.execute` / `script.execute` first; it ran `ssh` from
  Windows through `child_process` — invisible to the user and outside the SSH board's host-key trust. The capability
  read only "Open a Terminal session". **Fixed:** the capability title and `open` summary/help say it runs shell
  commands locally or on a saved SSH connection; it now ranks first for that query.
- **Agent exit, second run: passed.** helpSearch found `terminal.session`; the agent opened, bound to
  persephone-vm, and ran `df`, `du` and `find` in a visible tab. Its friction: `open({ connection: "persephone-vm" })`
  returned an unbound page without a hint. **Fixed:** a connection ID or visible label alone now selects its provider
  (in `open` and `bind`, one shared resolver), and an unbound result carries a `next` hint. Checked live: label-only
  open runs `hostname` on the VM; `{}` returns the hint; an unknown connection returns `invalid-target` and leaves no
  page.
- Screenshot: 1120×700 from an SSH page running `htop` on the VM.
- Seen once: the first `open` right after editing the manifest failed with `no-handler`; a retry worked (capability
  index rebuild after a manifest change). Not pursued.

## Follow-up: Open Terminal in the SSH board (done, user request)

The first test agent went to the SSH page first and found no way to run a command there. The SSH board's connection
context menu now has **Open Terminal** (disabled until the host key is trusted). It calls
`persephone.capabilities.invoke("terminal.session", { connection: id }, { version: 1 })`, which needs no new permission or
`uses` grant (board-page `capabilities.invoke` is gated on trust only). The Terminal board opens a fresh page, finds the
SSH provider from the connection ID and starts a tab. A Terminal `{ error }` result or a `no-handler` rejection (Terminal
board not installed) shows in the SSH page's notice. **Open** was renamed **Open Explorer** at the user's request.
Three new keys and the relabel are in all 18 packs.

Verified 2026-12-08: the menu shows Open Explorer / Open Terminal; Open Terminal on persephone-vm opened
"Terminal — persephone-vm" bound to SSH Terminal, and `hostname` ran on the VM. Not checked: the `no-handler` message
(needs the Terminal board disabled).

## Follow-up: no provider picker (done, user request)

The Terminal board no longer shows a provider picker. A page's target is fixed when it opens: the target of the
`terminal.session` request that opened it (the SSH board's **Open Terminal**, or an agent), otherwise local. `app.js`
binds local only when the page has no saved binding and no opening request (`persephone.intent.get()`, which the
bridge sets with the port before the board's first capability call resolves). `terminal.session` with `{}` now opens
a local shell instead of an unbound page; the agent model's `bind()` is gone (`targets()` stays, to find connection
IDs). Removed the picker markup, CSS and 15 messages; reworded `error.notBound` and `agent.help.root`, added
`error.localUnavailable`, in all 18 packs. The SSH board's "Refresh the Terminal picker" sentences were dropped.

Verified 2026-12-08: the board opened by hand (its own window) bound Local and opened one shell; `open({})` gave
"Terminal — Local" and ran `echo`; `open({ connection: "persephone-vm" })` bound SSH Terminal with one tab (no stray
local tab) and `hostname` ran on the VM.

## Follow-up: Persephone toolbar and footer (done, user request)

The board's own header and footer are gone. The binding label (`Local`, or `<connection> · <provider>`) is in the
page toolbar's text slot; **Restart** (only while the visible tab has ended) and Find (search icon) are page-toolbar
controls beside the font size, now an "f" icon menu with the current size checked (new `toolbar.js`). The header's **New terminal** button and shell menu were dropped
(the left panel has the same `+` / `▾`), and so were the footer's shortcut hint and the panel's "Drag to reorder" hint. Notices and errors (`report()`) are a
`persephone.statusBar` text item. Removed `footer.shortcuts`, `action.newTab` and `panel.hint` from all 18 packs.

Verified 2026-12-08: `open({})` showed `Local` in the toolbar with the search icon and font size, no in-board header or
footer; the search icon opened the find bar; after `exit`, Restart appeared, restarted the shell (`echo` ran) and
disappeared.

## Acceptance criteria

- [x] Manifest versions equal the top `WHATS-NEW.md` heading in both boards; Terminal is `1.0.0`.
- [x] Every pack in both boards has exactly the keys of its `en.json`; JSON parses. (Also translated the 58–63 SSH values per pack that 1.0.0 shipped in English.)
- [x] READMEs agree with the code; `hello.js` is gone.
- [x] Exit checks above pass or are recorded with what failed.

## Files changed

| File | Purpose |
| --- | --- |
| `boards/terminal/WHATS-NEW.md`, `board-manifest.json` | First-release version and screenshot. |
| `boards/terminal/README.md`, `boards/ssh/README.md` | Docs match the code. |
| `boards/terminal/lang/*.json`, `boards/ssh/lang/*.json` | Translations. |
| `boards/terminal/scripts/hello.js` | Removed. |
| `boards/terminal/screenshot.png` | Catalog screenshot (Claude). |

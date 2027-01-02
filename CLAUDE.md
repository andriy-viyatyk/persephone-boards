# persephone-boards — repo guide

This repo is the **catalog source** for [Persephone](https://github.com/andriy-viyatyk/persephone)'s
Published Boards installer. Persephone versions with git board sources read `catalog.json` and
the `‹id›-v‹version›` tags; older ones fetch `boards-manifest.json` from `main` and install the
ZIP asset of a per-board GitHub **Release**. Both are kept: `boards-manifest.json` is also the
board list the site (`andriy-viyatyk.github.io`) builds from.

For the user-facing overview (what this repo is, layout, licensing), see [README.md](README.md).
This file is the working reference for making changes here.

## Branches

- **`main`** — *published*. What the app sees. Only ever updated by the publish automation
  (the workflow commits the machine-written manifests back to it). **Do not commit board
  changes directly to `main`.**
- **`develop`** — *working branch*. All board edits, new boards, and version bumps land here
  first, then merge to `main` to publish.

## Layout

```
boards/                     one folder per board (folder name = board id)
  drawio-viewer/            e.g. the DrawIO Viewer board
    board-manifest.json     board identity + version — the SOURCE OF TRUTH for publishing
    CLAUDE.md               board-specific author notes (optional)
    ...board files...
    versions-manifest.json  full version history (machine-written by the publish script)
boards-manifest.json        catalog: the LATEST version of every board (machine-written)
catalog.json                git catalog: { id, path } per board folder (machine-written); git
                            board sources in Persephone read it plus the release tags
how-to/                     board-building recipes (esp. Persephone integration cases); repo
                            docs only, never shipped in a board ZIP. See how-to/README.md
scripts/publish-board.mjs   zip + release + manifest updater (CI and local fallback)
scripts/connection-boards.mjs   compares, or with --copy copies, the page that ftp, kudu and ssh share
.github/workflows/publish-boards.yml   runs the publish script on a push to main, a pushed
                            ‹id›-v‹version› tag, or a manual run; then starts the site deploy
.github/workflows/build-whisper-runtime.yml   manually builds and releases the separately versioned Whisper runtime; manual only
doc/                        task tracking (repo docs only, never shipped in a board ZIP)
  active-work.md            dashboard — Active / Planned board tasks
  tasks/                    one folder per task with a README.md; completed.md, backlog.md
    _template/README.md     task-document template
```

## Releasing a board version (the important part)

A board's own `boards/<id>/board-manifest.json` **`version`** is the single source of truth.
There is no separate "build" step to trigger — publishing is driven entirely by that version
string versus the existing release tags.

To cut a new release:

1. On **`develop`**, make the board changes under `boards/<id>/`.
2. **Record the change in `boards/<id>/WHATS-NEW.md`** — one terse line under a heading for the
   next version you'll release, e.g. `## 1.0.2` (create the file if it's missing). See [Rules](#rules).
3. **Bump `version`** in `boards/<id>/board-manifest.json` (semver) to match that `WHATS-NEW.md`
   heading. This is what tells the automation there is something new to release.
4. Commit and push `develop`.
5. **Verify version consistency:** `board-manifest.json` `version` == the top `WHATS-NEW.md`
   heading, and no `‹id›-v‹version›` release tag exists yet (see [Rules](#rules)).
6. **Merge `develop` → `main`** (this is the publish trigger).

On push to `main`, the **Publish Boards** GitHub Action (`.github/workflows/publish-boards.yml`)
runs `scripts/publish-board.mjs`. A release is a tag `‹id›-v‹version›` (semver) for a board folder
on `main`, and the script publishes every release that has **no GitHub release** yet:

- a board whose `version` on `main` has no tag: the release is created at `main`'s HEAD (`gh`
  creates the tag) — the usual develop → main path;
- a tag that exists without a release — **Persephone pushed it** (a board released from
  Persephone's Publish and Release): the release is created on the existing tag
  (`gh release create --verify-tag`) from the files of the **tagged commit**, not `main`'s tip.

For each release it:

- checks that `boards/<id>/board-manifest.json` at the release commit has that version (a tag that
  does not match is reported and skipped),
- zips the board folder contents at that commit (excluding `ui.log`, `versions-manifest.json`,
  `.git`, `node_modules`, `screenshot.png`),
- creates the GitHub Release with the ZIP asset (a pre-release version such as `1.2.0-beta.1` is
  marked as a pre-release and gets no manifest entry: Persephone versions that read
  `boards-manifest.json` have no pre-release opt-in),
- rewrites that board's entry in `boards-manifest.json` — only when the version is not older than
  the entry there, so the entry is always the board's newest release,
- adds the version to `boards/<id>/versions-manifest.json` on `main` (full history, semver order),
- commits the manifest changes back to `main` (if `main` moved during the run, it rebases the
  commit once and pushes again).

A tag released this way can be ahead of, or behind, the board's `version` on `main`: `main`'s
folder is not touched, only its manifests.

Every `boards-manifest.json` entry carries **`size`**: the bytes of the board folder at the release
commit without the files the ZIP leaves out (the unpacked size of the ZIP). It is the board's size
once the ZIPs go; entries written before `size` existed get it from their release tag. Nothing
reads it yet — the site will, once `archive` goes.

Every run also rewrites `catalog.json` (`{ schemaVersion: 1, boards: [{ id, path }] }`, one entry
per board folder with a readable `board-manifest.json`). If nothing was released but a manifest
changed (a board folder added or removed, a missing `size` filled in), it commits that alone
("Update catalog.json", "Update boards-manifest.json").

**When the workflow runs:** a push to `main`; a pushed tag matching `*-v*` (the workflow checks out
`main` in that run too, so the manifest commit goes to `main`); a manual run (Actions → Publish
Boards → Run workflow). Every run scans all boards and tags, so whichever run comes first does the
work and the others publish nothing; the `publish-boards` concurrency group runs them one at a time.
GitHub starts **no** run for a push of more than three tags at once, or for a tag on a commit made
before the workflow listened to tags — the next run (or a manual one) releases those.

Commits made by the workflow's `GITHUB_TOKEN` do **not** retrigger the workflow, so there is no
publish loop.

**Site deploy:** a run that released something (not only pre-releases) starts the site's
`deploy.yml` (`andriy-viyatyk/andriy-viyatyk.github.io`), so the release shows on the site within
minutes, not at its daily build. It needs the `SITE_DEPLOY_TOKEN` secret; without it the step
leaves a notice and the site picks the release up at its daily build. To set it up:

1. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** →
   Generate new token. Resource owner: `andriy-viyatyk`. Repository access: **Only select
   repositories** → `andriy-viyatyk.github.io`. Permissions → Repository permissions →
   **Actions: Read and write** (Metadata: Read-only is added automatically). Nothing else.
2. `persephone-boards` → Settings → Secrets and variables → Actions → New repository secret:
   name **`SITE_DEPLOY_TOKEN`**, value the token.
3. When the token expires the step leaves a warning (the publish itself still succeeds): generate a
   new one and update the secret.

> **A version is released exactly once.** If `‹id›-v‹version›` already has a GitHub release, the
> board is skipped — re-merging does nothing. To ship a change you MUST bump `version`.
>
> **Check before merging:** `node scripts/publish-board.mjs --dry-run` lists what the next run
> would release and commit, and changes nothing (needs `gh` for the release list).

### Manual / local publish (fallback)

`node scripts/publish-board.mjs` does the same thing locally, on a clean, up-to-date `main`.
Requires the [`gh` CLI](https://cli.github.com/) authenticated with `repo` + `workflow` scopes,
and `git` and `tar` on PATH. It reads tags from `origin`, never local-only ones. The GitHub Action
is the normal path; this is only a fallback.

## Rules

- **Never hand-edit `boards-manifest.json`, `catalog.json` or any `versions-manifest.json`.** They are
  machine-written by the publish script. Hand edits will be overwritten and can desync the
  `sha256`/`size` the app verifies on download.
- **Never commit board changes to `main` directly** — go through `develop` and let the merge
  publish them.
- **Always bump `version`** for any change you want users to receive; an unbumped change never
  ships.
- **Every board must have a `WHATS-NEW.md`** — a short human changelog, one line per change
  (e.g. `- Added zooming and panning.`). Create it if missing, and create one for every new
  board. Record pending changes under a heading for the next version you'll release (e.g.
  `## 1.0.2`), and bump `board-manifest.json` `version` to match at release — no placeholder to
  rename. See `boards/drawio-viewer/WHATS-NEW.md` for the format. It **ships inside the release
  ZIP** (not in the publish script's exclude list), so the app can show it on a board's
  properties screen — do not exclude it.
- **Check version consistency before releasing.** Before merging `develop → main`, the top
  version heading in `boards/<id>/WHATS-NEW.md` MUST match `version` in
  `boards/<id>/board-manifest.json`, and that version MUST NOT already have a `‹id›-v‹version›`
  release tag. (A tag Persephone pushed with no GitHub release yet is still released by the next
  run — from its own commit, not from your merge.) A mismatch desyncs the shipped changelog from the released version; a stale
  version silently ships nothing. If they disagree, fix them before publishing.
- **Every board should carry a `screenshot.png`** and declare it as
  `"screenshot": "screenshot.png"` in `board-manifest.json`. Persephone shows it on the board's
  card in the **Search boards** tab and on the Board Info page. Capture the app's content area
  **below the page-tab strip** — so the board's own sidebar panel, editor-switch chips and
  status footer are included — with the board showing real content, then scale to **1120×700
  (16:10)**. Keep it under ~300 KB. Two hard rules: the value must be a **bare file name** (the
  app rejects any path separator, `..` or scheme, since it is resolved against this repo's raw
  URL under `boards/<id>/`), and the image must contain **no personal data** — no user-profile
  paths, no customer content — because it is served publicly from this repo. Unlike
  `WHATS-NEW.md`, `screenshot.png` is **excluded** from the release ZIP: it is catalog
  decoration the board never reads, and the app loads it from the raw URL.
- **Record what persephone-ui-kit was missing.** When a board with the kit needs a workaround, such as a class that extends
  a component, `!important`, or a helper that another board has too, write it into `dev/feedback.md` of the repository
  `persephone-ui-kit`, or add the board to the entry that is there. The user reviews them together.
- Board content is what lands in the ZIP — keep dev-only junk out (the excludes above cover the
  usual cases).
- Vendored third-party components carry their own license files inside the board folder
  (e.g. `boards/drawio-viewer/lib/LICENSE`, `VERSION.txt`).
- **A board must be self-contained — never depend on `node_modules`.** It is both `.gitignore`d
  and in the publish script's `EXCLUDE` set, so anything resolved through it works on your
  machine, never reaches the repo, and never reaches the release ZIP — a combination that hides
  the breakage from every local test. Vendor dependencies as ordinary committed files, and when a
  vendored bundle imports a companion package by **bare specifier**, rewrite that specifier to a
  relative path and record the change (see `boards/wake-word/THIRD-PARTY-NOTICES.md`). Before
  releasing a board with a vendored runtime, load its entry point from a clean checkout
  **outside** any `node_modules` tree and exercise it once.

## Task tracking

Board work is tracked in [`doc/`](doc/) (mirrors Persephone's own scheme, scaled down):

- **[`doc/active-work.md`](doc/active-work.md)** — the dashboard. **Active** = in progress,
  **Planned** = queued. Each entry links to a task document.
- **[`doc/tasks/BT-XXX-short-name/README.md`](doc/tasks/)** — one folder per task. Copy
  [`doc/tasks/_template/README.md`](doc/tasks/_template/README.md) to start one.
- **[`doc/tasks/completed.md`](doc/tasks/completed.md)** — one-line evidence per finished task
  (survives after the task folder is deleted).
- **[`doc/tasks/backlog.md`](doc/tasks/backlog.md)** — ideas not yet planned.

Task IDs are `BT-XXX` (Board Task) — repo-local and sequential, independent of Persephone's
`US-XXX`. Lifecycle: create under **Planned** → move to **Active** when work starts → mark `[x]`,
log to `completed.md`, and remove from the dashboard when done. These docs are repo-only — they
live outside `boards/<id>/`, so they never land in a board's release ZIP.

## Authoring a board

**The running Persephone app (its MCP server) is a REQUIRED tool for board work — it is the
documentation source, the scaffolder, and the test harness.** The generic board authoring
reference — the `persephone.*` bridge, the `--p-*` theme contract, CSP rules, the reload/test
loop, custom-editor wiring — lives in the Persephone app, not in this repo.

**If the Persephone MCP is not available** (its tools are missing or fail to respond): **STOP
and ask the user** to start Persephone or reconnect its MCP. Do not proceed without it — do not
author a board "blind" from repo examples alone.

### One tool, many paths

The Persephone MCP advertises **exactly one tool: `call`**. It takes a `path` into the app's live
object model, plus optional `args` (a JSON array, for a method), `value` (to assign a property),
and `maxLength`. There are no `create_board` / `open_board` / `board_refresh` / `browser_*` /
`read_guide` / `get_app_info` tools any more — every one of those is now a path under `call`.

Two discovery paths matter more than any table below, because they are always current:

- `call` with **no path** → the overview of every top-level area.
- `<path>.$help` → long-form help for that node; `<path>.$describe` → the same descriptor as JSON
  (`kind`, `summary`, `members[]`, `children[]`, …). Use these instead of guessing member names.

Required workflow for a new board:

1. **Read the docs FIRST.** Read the boards guide at path **`guides.agents.boards`** before
   designing anything. Do NOT design a board by only reverse-engineering existing boards in this
   repo — that gives a partial picture of the board surface and repeatedly leads to
   overcomplicated designs for problems the documented `persephone.*` bridge already solves
   simply (file access, custom-editor association, theming, backend scripts, shared state,
   dialogs, …).
2. **Scaffold with `boards.createBoard`** — `args: ["<board-id>", "<this repo>/boards"]`. Never
   hand-create a board folder from scratch: the scaffold is a working starter with correct
   `board-manifest.json`, `board-base.css`, shim wiring and a copy of the app's board authoring
   reference as `boards/<id>/CLAUDE.md` — and a board created this way is auto-trusted, so the
   whole create → open → develop loop runs without user prompts. **The first argument becomes the
   folder name**, so pass the board id (`aivision-explorer`), not the display name; set the
   human-readable `name` in `board-manifest.json` afterwards.
3. **Set `minAppVersion` to the running Persephone version.** For a NEW board, read path
   **`version`** and put that in `board-manifest.json` — it is the version the board is actually
   built and tested against. When *updating an existing* board, leave `minAppVersion` alone —
   bump it only when the change starts using a Persephone feature that shipped in a newer version
   (then set it to the version that introduced that feature).
4. **Develop and test through `call`:**
   - `boards.openBoard` with `args: ["<board root>"]` opens it.
   - `pages` lists open pages with their ids; `pages["<id>"].editor` is the board page's facade.
     Read `pages["<id>"].editor.$help` for the full surface — it carries `boardRoot`,
     `renderState` (trusted / untrusted / not-found), `getManifest()`, `statusText`, `busy`,
     `frameReady`, `secondaryViews`, `tabs` / `switchTab(tabId)`, and `app` once the board
     publishes an AiVision model.
   - `pages["<id>"].editor.reload()` with `args: []` replaces the old `board_refresh`; it reports
     whether the main frame became ready.
   - `window.screen.*` replaces the `browser_*` family for a board. A board iframe's accessibility
     tree is **merged into the app window's**, so `window.screen.snapshot()` shows the board's own
     content with `[ref=eNN]` handles, and `click`, `hover`, `type`, `select`, `pressKey`,
     `evaluate`, `waitFor` and `screenshot` all act on it. Pass a ref explicitly as
     `{ ref: "e12" }`; a plain string is always a CSS selector.
   - Verify UI changes visually with `window.screen.screenshot()`, and read the board's `ui.log`
     for errors before declaring it working.

   Two traps worth knowing. An iframe with fewer than three accessibility nodes is omitted from
   the snapshot entirely, so a *missing* board in the tree usually means it rendered nearly
   nothing — not that the snapshot failed. And only the **active** page's content appears, so
   activate the board's page with `pages.showPage("<id>")` before trusting anything you read.

Existing boards and the `how-to/` recipes are the *secondary* reference — good for repo
conventions and solved integration cases, never a substitute for step 1. A board's own
`boards/<id>/CLAUDE.md` (see `boards/drawio-viewer/CLAUDE.md`) documents only what's specific
to that board.

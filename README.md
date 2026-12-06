# persephone-boards

Published **boards** (custom editors / viewers) for
[Persephone](https://github.com/andriy-viyatyk/persephone) — installable from inside the app
via its Published Boards catalog.

**Browse the catalog online:** [andriy-viyatyk.github.io/boards](https://andriy-viyatyk.github.io/boards/) — every published board with its screenshot or demo, version and install notes.

## What this repo is

This repository is the **catalog source** for Persephone's board installer. Persephone versions
with git board sources read `catalog.json` and the `‹id›-v‹version›` release tags; older versions
fetch `boards-manifest.json` from the `main` branch and install the ZIP asset of a per-board
GitHub **Release**. `boards-manifest.json` is also the board list the site builds from.

- `main` — **published**. What the app sees. Only ever updated by the publish automation.
- `develop` — **working branch**. New boards and changes land here first; merged to `main`
  when ready.

## Layout

```
boards/                     one folder per board (folder name = board id)
  drawio-viewer/            e.g. the DrawIO Viewer board
    board-manifest.json     board identity + version (the source of truth for publishing)
    WHATS-NEW.md            short human changelog — one line per change (tracked per board)
    screenshot.png          1120x700 catalog image shown on the board's card in the app
                            (declared as "screenshot" in the manifest; NOT shipped in the ZIP —
                            the app loads it from this repo's raw URL)
    ...board files...
    versions-manifest.json  full version history (written by the publish script)
boards-manifest.json        catalog: the LATEST version of every board (machine-written)
catalog.json                git catalog: { id, path } per board folder (machine-written)
how-to/                     board-building recipes (esp. Persephone integration cases); repo
                            docs only — never shipped in a board ZIP
scripts/
  publish-board.mjs         zip + release + manifest updater (CI and local fallback)
.github/workflows/
  publish-boards.yml        runs the publish script on a push to main, a pushed ‹id›-v‹version›
                            tag, or a manual run; then starts the site deploy
  build-whisper-runtime.yml manually builds and releases the separately versioned Whisper runtime; manual only
```

## Publishing a board

The board's own `board-manifest.json` `version` is the **single source of truth**. To publish:

1. Edit the board under `boards/<id>/` on `develop`.
2. Bump `version` in `boards/<id>/board-manifest.json`.
3. Merge `develop` → `main`.

### Track changes in each board's `WHATS-NEW.md`

Every board must carry a **`WHATS-NEW.md`** — a short, human-readable changelog (one line per
change). Create it if it's missing, and create one for every **new** board. Record each change
as you make it, under a heading for the **next version** you'll release — e.g. `## 1.0.2` (the
version you'll set in `board-manifest.json`). Deciding the number up front means nothing needs
renaming at release. Keep entries terse — e.g. `- Added zooming and panning.` See
`boards/drawio-viewer/WHATS-NEW.md` for the format.

`WHATS-NEW.md` **ships inside the release ZIP** (it is not excluded by the publish script), so
Persephone can display a board's changelog on its properties screen.

The GitHub Action then publishes every `‹id›-v‹version›` release that has no GitHub release yet:
a board whose `version` on `main` has no tag (released at `main`'s HEAD), and a tag that
Persephone pushed when releasing a board from the app (released from the tagged commit's files).
For each it zips the board's contents, creates the Release with the ZIP asset, rewrites the board's
entry in `boards-manifest.json` (only when it is the newest version; the entry also carries
`size`, the board folder's unpacked size), adds the version to
`boards/<id>/versions-manifest.json`, and commits the manifest changes back to `main`. Every run
also rewrites `catalog.json`, the board list that Persephone's git board sources read together
with the tags. A run that released something starts the site's deploy when the
`SITE_DEPLOY_TOKEN` secret is set (see [CLAUDE.md](CLAUDE.md)). (Commits made with the default
`GITHUB_TOKEN` do not retrigger the workflow.)

The workflow runs on a push to `main`, on a pushed tag matching `*-v*`, and on demand (Actions →
Publish Boards → Run workflow). `node scripts/publish-board.mjs --dry-run` shows what the next run
would do without changing anything.

The catalog manifests are **machine-written — never hand-edit them.**

### Manual / local publish (fallback)

`node scripts/publish-board.mjs` does the same thing locally, on a clean, up-to-date `main`.
Requires the [`gh` CLI](https://cli.github.com/) authenticated with `repo` + `workflow` scopes,
and `git` and `tar` on PATH. Intended as a fallback; the GitHub Action is the normal path.

## License / attribution

Vendored third-party components carry their own license files inside the board folder
(e.g. `boards/drawio-viewer/lib/LICENSE`, `VERSION.txt`).

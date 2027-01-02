# Audio Player board notes

## Purpose

`audio-player` plays sources, browses user-owned music catalogs, and offers smart playlists. It claims common audio file extensions, `*.music.link.json`, `.m3u`, and `.pls`, streams through Persephone's content bridge, and keeps one player page per window. The Audio Player AiVision model exposes catalog gaps, merge-safe metadata edits, authorized folder import, and playback controls.

## Key files

- `board-manifest.json` — stream-host singleton association, audio masks, bridge and permissions.
- `index.html`, `style.css`, `app.js` — the page; `app.js` has preferences, toolbar, queue events and what the buttons do.
- `src/` — the page as modules, made with persephone-ui-kit (below).
- `lib/ui-kit/` — a copy of the kit's core and advanced components. Never change a file in it; `VERSION.txt` has the address of its documentation.
- `player.js`, `source-queue.js` — two fixed media decks, playback and independent source/catalog queues.
- `catalog.js`, `catalog-store.js`, `catalog-dialogs.js`, `catalog-search.js` — Link Editor data, merge-safe persistence, file dialogs, and searching; `catalog-search.js` also finds the folder tree.
- `ai-vision.js` — main-frame-only `pages[pageId].editor.app` model for track indexing, bounded gap queries, bulk update/undo, category paths, folder scans, and playback/queue actions.
- `folder-import.js`, `metadata.js`, `lib/board-range-tokenizer.js` — recursive folder import and bounded Range-based tag parsing.
- `scripts/build-metadata-bundle.mjs`, `package.json`, `lib/VERSION.txt` — pinned, dev-only browser parser build; the board loads only its generated `lib/music-metadata.js` output.
- `visualizer.js`, `beat-detector.js`, `equalizer.js`, `crossfade.js`, `gapless.js`, `effects/` — shared Web Audio graph, beat detection, EQ and transition controls, canvas lifecycle, and visualizer effects.
- `lang/` — 18 aligned language packs. Keys `kit.…` replace texts of the kit (`src/i18n.js`).

## The page

The scripts beside `app.js` are the player without a page: classic scripts that put one object each on `window` and are loaded
first. Everything that is seen, except the canvas, belongs to the modules in `src/`:

| File | Role |
|---|---|
| `catalog-view.js` | What is shown of the catalog: chosen list, playing list, controls of the playing track, what the menu of a track does. |
| `catalog-tree.js` | The tree at the left. Its items come from the catalog each time it is drawn; an item with an `entry` is a list of tracks, the others only open. |
| `track-list.js` | The list over the visualizer, and `TwoLineList`, which the playlist preview uses too. |
| `drop.js` | A track dropped on the tree: category and artist are replaced, a tag is added, and a folder gets the file itself: copied, the catalog pointed at the copy, the original put in the Recycle Bin. It never overwrites, and takes the copy back when the catalog can't be saved. |
| `track-dialog.js`, `catalog-dialog.js`, `playlist-import.js`, `effects-popover.js` | The dialogs, and the popover behind the last button of the transport. |
| `transport.js`, `rating.js`, `elements.js`, `i18n.js` | The controls at the bottom, the stars, small helpers, texts. |

- **The user wants these as they are:** the transport at the bottom, the buttons for the effects, and the see-through list over the
  picture. They are the board's own, in `style.css`, and don't become buttons or panels of the kit. Only the rows of the list are
  the kit's (`List`), for long catalogs, the keyboard and dragging.
- The stage has the ground of the page (`--pk-page`) and not that of a panel: the effects and the chips were made for it.
- A click on an entry of the tree shows its list, also when the entry is selected already, because the list may be closed. That is
  why `CatalogTree` overrides `pick`.
- The kit moves every `title` into its own tooltip while the mouse is on the element, so tests look for `data-name` or `aria-label`.

## Source and queue behavior

- Use `persephone.source.initialSourceContext` and the context delivered with each `source.onOpen`
  event. That context was captured from the page that opened the file; the singleton player's own
  panels do not describe the click origin.
- Persist original hrefs and queue cursors in `persephone.pageState`. Do not persist temporary
  `board://` URLs. Device preferences belong in `persephone.storage`.
- The manifest requests `fileSystem: "full"`, granted once when the user trusts the board, so every
  local track is playable and the board has no per-path access UI. The last three "Add from folder"
  paths are kept in `prefs.recentFolders` and listed in the catalog dialog with a rescan button. (Under `"full"`,
  `rememberFolder`/`rememberFile` resolve `true` without a prompt.)
- The catalog is ordinary Link Editor JSON. `catalog-store.js` checks `persephone.getFileAccess(path)`
  on open and refresh; a read-only catalog then means the file itself is read-only on disk. Use the
  store for every mutation so each write rereads and merges the latest file. External edits are
  refreshed while visible and on focus.
- One screen, no Source/Catalog tabs: `#catalog-toggle` (top-left of the visualizer, hover-revealed)
  shows the `#catalog-nav` panel (`prefs.catalogPanel`, its width `prefs.catalogPanelWidth`, the open branches `prefs.catalogExpanded`); a panel entry or any toolbar search change
  opens `#catalog-overlay`, the track list over 96% of the visualizer, closed by its × button. The
  view never changes the playing queue; starting playback from a list does.
  The panel's own `#catalog-nav-filter` box is the search of the tree; it is separate from the toolbar track search and never changes the list.
  `#catalog-playing` at the bottom of the panel names the playing catalog queue (`queue.queues.catalog`
  in catalog mode) and reopens it on click, as does a double click on the bare visualizer. Rendering a list only refreshes that queue when it is the
  same list (`kind` + `sourcePath`); a row click is what makes the viewed list the playing queue.
  The playing list is also saved as `prefs.playingList` (`kind`, `sourcePath`, `label`, `href`) and
  rebuilt from the catalog by a new page that has no page-state queue (`restorePlaying`).
- Page chrome lives in Persephone, not the board: the toolbar holds the catalog button
  (`placement: "start"`, labelled with the catalog file name or "No catalog"; it opens
  `src/catalog-dialog.js` with catalog stats and Open/New), the search input and the Import menu; the
  footer holds the track count and the bulk-edit Undo. Folder import without a catalog opens the
  same dialog with `needed`.
- The bridge has no file compare-and-swap, so two simultaneous writers can still race between the
  final read and write. The next refresh reports an observed external change and reloads that file.
- `state.audioPlayer` is collection content only. Preferences are in `persephone.storage`; the
  source and catalog queue snapshots/cursors are separate entries in `persephone.pageState`, which also keeps the
  path of a catalog that the page was opened with (`catalog-path`): the same one again leaves the playing list alone.
- Folder imports use paged recursive `listFolder()` and skip files whose normalized path is already
  in the catalog, so importing the same folder again adds only new files. The pinned metadata
  parser bundle is built with `npm install && npm run build:metadata`; if it is absent, playback
  and catalog editing still work while tag import waits for that local build.
- The initial stream-host source is read with `persephone.host.streamUrl()`; sibling and later
  sources use `persephone.content.open(href)`.
- Each new source open replaces the active source queue with that open's snapshot and starts its
  selected item. Keep the audio element alive across track changes.
- Chromium does not decode WMA. Keep its row and show the unsupported-format message.

## Full and light pages

- A source URL that is an audio file starts in light mode. Catalog JSON and M3U/PLS sources, and a page with no source URL, start in full mode. `singleInstanceMasks` routes catalog and playlist opens to the full singleton; audio-file opens use their own page with the source context captured by Persephone. A light page does not subscribe to later `source.onOpen()` events; Explorer audio opens rebuild it through platform routing.
- Light mode keeps the visualizer with its effect picker and audio-effects popover, transport, track title, and current-track catalog add/edit button when a catalog is loaded. It hides catalog browsing and dialogs and toolbar catalog/search/import controls. The page tab keeps the opened filename; only the in-board title follows playback.
- Light mode reads shared player preferences and the remembered catalog, and writes only the `visualizer` and `equalizer` keys of `audio-player` (merged onto the stored value); it never writes `audio-queues` page state. Its volume, mute, shuffle, and repeat changes are local. It starts from its initial source context instead of restoring saved queues or lists. Catalog edits, tag fills, and play counts still use the merge-safe catalog store.
- Light-mode Next, Previous, track-end advance, repeat-all wrap, and media-session previous/next navigate with `persephone.source.navigate(item.href)` using the selected item from the initial source context. Persephone rebuilds a light page for that item. Repeat-track replays in place; shuffle picks a random item other than the current track with no bag. If `source.navigate()` is missing or rejects, the player falls back to in-page playback and logs that fallback once. After a navigation call, the page ignores further transport and ended events to prevent duplicate navigation. Full mode continues changing tracks in place.
- Light mode does not preload a next deck or apply crossfade/gapless transitions. The effects popover may display those settings as disabled; their stored values remain unchanged and continue to apply in full mode. Equalizer controls still work. Light-page preference writes are limited to `visualizer` and `equalizer`.
- Both modes synchronize an open catalog through `persephone.watch()`. Changes and rescans refresh the document; a missing or removed file is watched through its parent folder until it reappears. Revoked or failed watches stop without retrying. Watch subscriptions are disposed when the catalog path changes and when the page closes.

## Visualizer

Keep the original effect palettes and canvas geometry. Theme changes affect board chrome and the
original effects' light/dark palette selection, not their colors. A saved choice that no button has (Instruments, a 3D ocean, was removed in 2.0.0) becomes Bars. `none` clears the canvas and shows
track metadata. The visualizer owns the page's single AudioContext and fixed graph: each deck source
→ deck gain → ten EQ filters → master gain → analyser → destination. The analyser follows the
combined post-EQ/master signal. Each media element gets one source node for its lifetime. EQ defaults
to bypassed Flat (ten zero dB bands); crossfade defaults to 0 seconds; gapless defaults on. Device
effect settings live in `persephone.storage`. Crossfade overlaps at most two tracks and makes the
incoming item active when its fade begins; preloading alone does not count a play. Skip, queue/mode
change, seek, and pause cancel pending work. Gapless can preload with crossfade off. Unsupported or
stalled next sources report a status and fall back to ordinary end/next handling. Decoder support
follows Chromium; WMA remains unsupported. The visualizer suspends RAF while outside the viewport
or while the page is hidden. It reads `persephone.page.visible` (defaulting to true when absent)
and, when available, subscribes through `persephone.page.onVisibilityChange()`; hiding cancels RAF
and clears the canvas, while showing remeasures and restarts drawing when the effect is selected
and the visualizer is intersecting. Without `onVisibilityChange`, it keeps the existing
intersection-only behavior. Page visibility does not pause playback, suspend the AudioContext, or
change the analyser graph. The visualizer disposes its visibility subscription, observers, RAF,
effects, nodes, and shared audio context on page teardown.

In light mode, each track change navigates to a fresh page, so no next deck is preloaded and
crossfade/gapless settings have no effect. Those controls are disabled in the effects popover;
their stored values remain unchanged and continue to apply in full mode.

The canonical bridge reference is `persephone://guides/boards`; agent-facing author guidance is
`C:/projects/persephone/assets/guides/agents/boards/build-a-board.md`.

## Playlists and import

- Play counts increment after a successful playback activation for a catalog track. Pause/resume and seeks do not create new activations. Statistics use the catalog store's additive play operation.
- Smart playlists are derived from catalog links: Top Rated (rating above zero), Most Played, Recently Added, and Recently Played. Sorting ties use title then stable link id.
- User preferences stay in `persephone.storage`; queue snapshots and cursors stay in `persephone.pageState`.
- Import accepts `.m3u` and `.pls`, resolves relative entries against the playlist folder, and deduplicates catalog links by normalized href. The board does not claim `.m3u8`, which belongs to Video Player. An imported playlist path is not retained after the import.

## AiVision model

The trusted board publishes one model from the main frame at `pages[pageId].editor.app`. Start with
`pages[pageId].editor.app.$help` or `$describe`. The model does not require `appScripting`.
This model is exposed only on full player pages. Opening a plain audio file directly creates a
light page, which does not publish `editor.app`; catalog, playlist, and no-source full pages do.

- `tracks` is an indexable collection of plain Link Editor metadata. Each track id is its stable
  Link Editor `id`; `href` is the original path or URL, never a temporary `board://` stream URL.
- `missingCategory()`, `missingArtist()`, and `missingYear()` return bounded, cursor-paged
  results. `listTracks(options)` also filters by text, category, tag, artist, and year. The page size defaults to 50 and cannot exceed 100.
- `updateTracks(ids, patch)` validates every id and field before writing, merges through
  `catalog-store.js`, and creates one single-step undo. The visible Undo action is cleared if an
  external edit changes a field covered by the undo preimage.
- Category paths use `/`; rename and move update every descendant track path in one merged write.
- `addTracksFromFolder(path)` scans a folder without opening a picker.
- `play`, `pause`, `next`, `previous`, `setMode`, and `setQueue` operate on the current player and report the
  resulting mode, cursor, and track.

Sample calls:

```js
missingArtist({ limit: 50 })
listTracks({ text: "First Light", limit: 20 })
updateTracks(["track-01"], { artist: "Aster Vale", year: 2024 })
undoLastBulkEdit()
```

# What's New — Audio Player

## 2.0.0

- New look, the same as in Persephone 5.0.28: the catalog panel, all dialogs, the audio effects and the menus are rebuilt with persephone-ui-kit. The player controls, the visualizer buttons and the see-through track list stay as they were.
- The catalog panel is one tree. Several sections can be open at once, categories open level by level, and the panel filter shows matches in every section. Its width can be dragged, and what is open is remembered.
- The track list stays fast with thousands of tracks and works with the keyboard: arrows, letters, Enter.
- The menu of a track also edits and rates it.
- While tracks are added from a folder only the catalog panel is covered, so the music can still be stopped. The import shows how far it is.
- Category and tag fields find names by any part of them.
- Opening the catalog that is already open, or reloading its page, no longer changes the list that is playing.
- Play starts the first track of a list when none was played yet.
- Removed: the "Instruments" visualizer, the 3D ocean. Who had it chosen gets Bars.
- Fixed: after a change without a gap, the length of the previous track was still shown.

## 1.0.8

- The catalog panel has a new Folder section at the top: a tree of the folders your tracks are in, starting from the folder they all share (or one root per drive or top folder when they are spread out). Folders with subfolders have an expand toggle; the roots start open and the folders below them closed. Click a folder to list its tracks and those in the folders below it; the panel filter keeps the parent folders of a match visible.
- The Year section is gone; Decade still groups tracks by release year.
- The track list shows the playing track on a tinted background, and its header has a button that scrolls the list to that track. The playing track is marked even before you press Play after the page reopens.
- While the track list is open, the player controls above and below it stay visible without hovering, and the track's tag list is hidden.
- Drag a track from the list onto a panel entry: a category or artist replaces the track's own, a tag is added to it, and a folder receives the file itself: it is moved there and its catalog entry follows it, with the original going to the Recycle Bin. A move never overwrites a file of the same name, and a playing track starts again from its new folder where it left off. Resting on a closed section or folder opens it.
- Catalog panel section names are bold.

## 1.0.7

- Pressing Next or Previous while a track is still starting now plays the chosen track; the player no longer stays paused on the previous one.

## 1.0.6

- Added mounted agent documentation with full-mode result examples.
- Model Next and Previous follow the active queue, and model help explains full-page availability.

## 1.0.5

- Instruments visualizer: a moon now hangs low over the horizon and lays a shimmering path of light across the waves. Lightning strikes the sea far out near the horizon or jumps between the colored lights in the sky, and the underwater lights sit deeper in the distance.

## 1.0.4

- Instruments visualizer: five colored lights now glow deep in the ocean, one for each instrument group (kick, cymbals, bass, vocals, other), brightening with its volume and shimmering through the waves.

## 1.0.3

- Instruments visualizer is now a 3D scene: a night ocean whose big swells heave with the kick drum, under drifting clouds lit from behind by twelve colored note lights that reflect in the water, with occasional lightning on the beat.

## 1.0.2

- New "Instruments" visualizer: waves for drums, bass and vocals, with note clouds that rain into them and occasional lightning on the beat.
- Circular visualizer: the middle and outer rings now swell on each kick drum, even under loud vocals.

## 1.0.1

- Fixed: with gapless playback on, a track that started automatically after the previous one ended played twice, and Next had to be pressed twice to move on.

## 1.0.0

- First release. A music player for Persephone with Bars and Circular visualizers, volume, shuffle and repeat.
- Opening a track from the Explorer or Link Editor plays it in place, and Next/Previous follow the folder, category or tag it came from. Playlists and catalog files open in one full player.
- A music catalog in Link Editor format: categories, tags, artist, album, year and rating; a browse panel with smart playlists; "Add tracks from folder"; M3U/PLS import.
- Rate a track and toggle its tags without opening a dialog; right-click a track to remove it from the catalog or move its file to the Recycle Bin.
- Ten-band equalizer, crossfade and gapless playback.
- Agents can query and edit the catalog and control playback through AiVision.
- Interface languages: English, Ukrainian, Polish, Lithuanian, Latvian, Estonian, Belarusian, Romanian, Slovak, Hungarian, German, French, Spanish, Italian, Portuguese (Brazil), Chinese (Simplified), Japanese, Korean.

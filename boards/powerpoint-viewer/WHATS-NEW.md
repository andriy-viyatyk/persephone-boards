# What's New — PowerPoint Viewer

One line per change, newest first. Keep it short. Record pending changes under a heading for
the **next version** you'll release (the version `board-manifest.json` will be bumped to).

## 2.0.0

- New look, the same as in Persephone 5.0.28, rebuilt with persephone-ui-kit.
- A list with small pictures of all slides at the left. Slides that are hidden in the slide show are marked.
- Speaker notes are shown below the slide.
- Find in the slides with Ctrl+F.
- Zoom: a whole slide, the whole width, or a size in percent, also with Ctrl and the mouse wheel.
- Slides look much more like in PowerPoint: the fonts of the deck, sizes of body text, bullets and numbers, sub- and superscript, links, texts that are turned, filled placeholders, turned and round pictures, diagrams.
- Charts have the colours, labels, titles and legends of the deck. New are scatter, bubble and radar charts, and bars with lines over them.
- Fixed: shapes such as boxes, arrows and circles were missing.
- Fixed: text without a colour of its own took the colour of Persephone's theme, and was hardly readable on white.
- Fixed: slides were in the order in which they were made, and not in the order of the deck.
- Fixed: one damaged slide no longer hides the ones after it.
- A picture or diagram that can't be shown is a grey box that says so.
- For AI assistants: numbered items keep their number, hidden slides are marked, joined cells of a table stay in their columns, charts say their kind, and a phrase is found where a part of it is bold.

## 1.2.1

- Added model result examples and explicit 1-based slide references.
- Report PowerPoint parse failures in the viewer, console, and AiVision model.

## 1.2.0

- Interface languages: Ukrainian, Polish, Lithuanian, Latvian, Estonian, Belarusian, Romanian, Slovak, Hungarian, German, French, Spanish, Italian, Portuguese (Brazil), Chinese (Simplified), Japanese, Korean.
- Interface text moved to a language pack (`lang/en.json`) so the board can be translated; requires Persephone with board bridge 1.36.0.

## 1.1.1

- Added explicit permissions, sanitized document rendering, and returned AiVision exports.

## 1.1.0

- An AI assistant can now read the open deck directly from the board — slides as Markdown in
  visual reading order, speaker notes, chart data, tables, outline, search and embedded pictures.
- Speaker notes and chart series/values are now available even though they are not drawn on the
  slides.
- Ask the assistant to show you a phrase: it scrolls to that slide and highlights it briefly.
- Decks can now be opened from inside a `.zip` or from an `http(s)` URL, not just from disk.
- Added board guides, shown on the board's Info page.

## 1.0.2

- Added a catalog screenshot, shown on the board's card in Persephone's Search boards tab.

## 1.0.1

- Toolbar chrome now follows Persephone's own theme chrome color (Persephone 4.0.16+; unchanged look on older versions), with softer hover highlights.

## 1.0.0
- Read-only viewer for PowerPoint decks (`.pptx`) — every slide rendered to HTML.
- Slides stack in a scrollable view, scaled to fit the board width, with a slide counter and
  prev/next buttons (and arrow / PageUp-Down keys).
- Renders slide text, images, and basic shapes; embedded charts via the bundled renderer.
- Resilient loading — a slide with an unresolvable template picture no longer drops the slide.
- Fully offline — one self-contained bundled renderer (pptx-preview), no network access.

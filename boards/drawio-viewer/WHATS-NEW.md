# What's New — DrawIO Viewer

One line per change, newest first. Keep it short. Record pending changes under a heading for
the **next version** you'll release (the version `board-manifest.json` will be bumped to) — so
the number is decided up front and nothing needs renaming at release time.

## 2.0.0

- New look, the same as Persephone's: the page tabs are below the diagram, and the page is a white sheet on the ground of your theme.
- Fixed: shapes with properties of their own, and the arrows to them, were missing when the file wasn't compressed.
- Back from the text editor you are on the same page of the file. When the file changes while you look at it, zoom and place stay too.
- Zoom with buttons, and with 1 for 100%; Ctrl+C copies the page. A file with many pages has a menu with all of them.
- A page has its own background colour, %page% and %pagenumber% are filled in, animated arrows move, and a very large page can still be copied as PNG.
- A damaged page no longer hides the others, and a file with only an <mxGraphModel> opens too.
- For assistants: labels on arrows are read as part of the arrow, containers in containers are listed, and getView() says isFitted instead of fitZoom.

## 1.2.2
- Added examples for the model's reading, export and navigation results.

## 1.2.1

- Fixed: Open in Drawing Editor opened the image as text instead of a drawing.

## 1.2.0

- Interface languages: Ukrainian, Polish, Lithuanian, Latvian, Estonian, Belarusian, Romanian, Slovak, Hungarian, German, French, Spanish, Italian, Portuguese (Brazil), Chinese (Simplified), Japanese, Korean.
- Interface text moved to a language pack (`lang/en.json`) so the board can be translated; requires Persephone with board bridge 1.36.0.

## 1.1.2

- Fixed blank diagrams: the post-render SVG cleanup no longer strips shape geometry and labels.

## 1.1.1

- Added explicit permissions, safe static rendering, and returned AiVision exports. The static fallback does not retain GraphViewer layer controls or clickable diagram links.

## 1.1.0

- An AI assistant can now read the diagram: shapes, containers and connections, decompressed from the file and including your unsaved edits.
- It can render a page to an image and read the picture — the only way to read a diagram that has no labels.
- It can point at what it is talking about: switch pages, zoom to a shape and ring it on screen, or ring one of the board's own buttons.
- Added board guides, shown on the board's Info page and to assistants.

## 1.0.4

- Added a catalog screenshot, shown on the board's card in Persephone's Search boards tab.

## 1.0.3

- Toolbar chrome now follows Persephone's own theme chrome color (Persephone 4.0.16+; unchanged look on older versions), with softer hover highlights.

## 1.0.2
- Added a Save menu — export the current page as SVG (vector) or PNG (2×) to a file.
- Added zooming and panning.
- Diagram canvas is now always white (renders diagrams faithfully, independent of app theme).
- Added "Open in Drawing Editor" — opens the diagram as an editable Excalidraw drawing.

# DrawIO Viewer — board notes

A read-only viewer for diagrams.net / draw.io files (`*.drawio`), fully offline. It is a **content-host custom editor**: Persephone owns the file
(pipe, encoding, encryption, unsaved changes), and the board reads the content through `persephone.host`. The host is shared with the text editor:
edit the XML there, switch back, and the diagram has the changes. Ctrl+S saves without any code here. The board never calls `setContent()`.

The general reference for boards is in Persephone: `guides["boards"]`. This file has only what is special here.

## How it works

1. `src/viewer.js` `load()` takes the content with `host.getContent()`, and again with each `host.onContentChange()`. `getFilePath()` is only for the
   name in the toolbar and for the names of saved files. Opened without a file, `getContent()` rejects, and the page says what to do.
2. `src/diagram.js` splits the file into pages and decompresses them (`Graph.decompress` of draw.io). One page that can't be read doesn't hide the others.
3. `src/drawing.js` makes an SVG of one page with `Graph.getSvg()`, the export of draw.io itself. It takes about 20 ms, and a second for 2,000 shapes.
4. The SVG is the picture of an `ImageViewport` of the kit. What is seen, copied and saved is the same picture.

## Key files

| File | Role |
|---|---|
| `index.html` / `style.css` | One panel: toolbar, diagram or message, tabs. The `<script>` sets the addresses for draw.io's library before it loads. |
| `app.js` | Translates the page, then starts the modules. |
| `src/viewer.js` | What is open, the page on the screen, tabs, messages, the ring around a shape, keys. |
| `src/diagram.js` | The XML: pages, and on demand (`readCells`) shapes and arrows. No page elements. |
| `src/drawing.js` | A page as SVG and PNG, and where each cell was drawn. |
| `src/actions.js` | Copy, save, open in the Drawing editor. |
| `src/agent-model.js` | The model for agents at `pages[id].editor.app`. Nothing else depends on it. |
| `src/i18n.js` | Texts. Keys `kit.…` in `lang/` replace texts of the kit. |
| `lib/viewer-static.min.js` | draw.io's viewer, v30.3.8, Apache-2.0, 4 MB with all its stencils and its own DOMPurify. |
| `lib/ui-kit/` | A copy of the kit: core and advanced. Never change a file in it; `VERSION.txt` has the address of its documentation. |
| `guides/` | For users (`index.md`) and agents (`agent.md`), in the ZIP. |

## Why it is as it is

- **Not `GraphViewer`.** Up to 1.2.2 the board used draw.io's live viewer. It needs a container with a width, draws each element only once, never says when
  it has failed, and its toolbar needs files from the internet. `createOffscreenGraph()`, `Editor.setGraphXml()` and `getSvg()` need none of this. The
  graph has to be in the page while it is built, because texts are measured, and is removed at once.
- **A picture, not an SVG in the page.** Nothing in it can run or load anything, and the kit does zoom and keys. It has to be a `data:` address: with a
  `blob:` address an SVG with HTML labels makes the canvas unreadable, and there would be no PNG.
- **The drawing isn't cleaned before.** draw.io cleans every label with DOMPurify itself. Up to 1.2.2 the board cleaned the XML too, and removed each
  `<object>`, which in draw.io is a shape with properties. `removeActive()` is for the saved file, which may be opened somewhere else: no links, no addresses.
- **Always light.** A diagram is made for white paper. draw.io writes `light-dark()` colours, so `getSvg()` gets the theme `"light"`, and the ground is
  the colour of the page in the file, or white.
- **`places`** has the position of each cell in the picture, moved as `getSvg()` moves everything. A hidden or collapsed cell isn't in it.
- **The frame is made anew when the user comes back from the text editor.** So the page that is shown is kept in `persephone.pageState`, by its id or name.
  While the board stays open, zoom and place stay too, also over a moment in which the XML is broken.
- **`show()` never throws,** because the XML may come in the middle of a change.
- **The ring** lies in the overlay of the viewport, in pixels of the picture; its line is divided by `--pk-zoom`, so it doesn't grow.
- **Notifications are below the toolbar** (`style.css`): an error stays, and it would cover the buttons.
- **A PNG** is twice as large as the page, or as large as a canvas can be: 16,384 pixels at each side.
- **The agent model reads the content of the host,** not the file: with changes that aren't saved, and also from an archive or a URL. Missing values are
  left out (`compact`), because `undefined` reaches an agent as `null`. A label on an arrow is a shape in the file (`edgeLabel`); here it is a part of the arrow.

## What doesn't work

Formulas (`math="1"`) stay as text, because MathJax isn't in the library. Pictures that are only an address, also the icons of Azure and others that draw.io
keeps on its server, are empty. Links in the diagram can't be clicked.

## Test

Open `_test/drawio-aivision-test.drawio` (three pages: compressed with a container, an HTML label and an `<object>`; plain; without any text) and
`_test/sample-flowchart.drawio`. Look at: tabs, zoom, copy, both files to save, the Drawing editor; switch to the text editor, change a label, switch back; break
the XML and repair it; an empty file; the board opened from the boards list, without a file; 400 px wide; a light and a dark theme. For the model: `getStats()`, `describe("all")`,
`focusShape("Event queue")` and a screenshot, an ambiguous text (`"Notify customer"`), `savePageImage(3)`. `ui.log` stays empty.

UI tests: Persephone, `integration-test/tests/published-boards/documents/drawio-viewer.test.mjs`.

## A newer draw.io

Take `viewer-static.min.js` from `https://raw.githubusercontent.com/jgraph/drawio/<tag>/src/main/webapp/js/viewer-static.min.js`, and change `lib/VERSION.txt`. The board uses
`Graph.createOffscreenGraph`, `Graph.decompress`, `Graph.prototype.getSvg`, `Editor.prototype.setGraphXml` and `mxUtils`: check that they are still on `window`. Then test a
label with `<img src=x onerror=…>`, and look into `ui.log` for addresses that the policy has blocked.

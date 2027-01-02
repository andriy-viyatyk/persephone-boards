# PowerPoint Viewer — board notes

## Purpose

Read-only, offline viewer for PowerPoint decks, `.pptx`. A simple custom editor without any permission: Persephone gives it the path, it reads the bytes, and
never changes the file. The old `.ppt` is another format, which nothing in JavaScript reads.

## Files

| File | Role |
|---|---|
| `index.html` / `style.css` | The page, and the look of slides and of their pictures in the list. |
| `app.js` | Translates the page, then starts `src/viewer.js`. |
| `src/viewer.js` | Opens the file; Reload in Persephone's toolbar; what is remembered. |
| `src/page.js` | Toolbar, list, notes, keys, messages. |
| `src/slides.js` | The slides below each other: zoom, scrolling, which one is the current one. |
| `src/thumbnails.js` | The kit's list with a copy of each slide as its picture. |
| `src/deck.js` | Reads a deck with the library, repairs what it has read, and reads notes, order and properties itself. |
| `src/hooks.js` | `window.pptxHooks`, which the changed library calls: styles, fonts, bullets, turned texts, pictures. |
| `src/chart.js` | A chart as numbers for an agent, and as options for ECharts. |
| `src/agent-model.js` | What an agent can read and do, at `pages[id].editor.app`. `guides/agent.md` describes it. |
| `src/xml.js`, `src/elements.js`, `src/i18n.js` | The library's XML objects; texts. Keys `kit.…` in `lang/` replace texts of the kit. |
| `lib/pptx-preview.umd.js` | The library, changed by `scripts/pptx-preview.mjs` of the repository. Never by hand: `lib/VERSION.txt`. |
| `lib/ui-kit/` | A copy of the kit's core and advanced components. Never change a file in it. |

## The library and its changes

pptx-preview reads the XML and makes elements from it. It gets much wrong, so there are three places for a repair; take the last one that is possible:

1. **`scripts/pptx-preview.mjs`**: replaces texts in the library. It fails when one isn't found. Small faults are repaired there, and more often only a call of a hook is put in.
2. **`src/hooks.js`**: called while the library reads (`readRun`, `readParagraph`, …) and while it draws (`finishRun`, `finishParagraph`, `finishPicture`, …).
3. **`repair()` in `src/deck.js`**: changes what was read before anything is drawn. `finishSlide()` changes the drawn slide.

- **A property that the XML doesn't have must stay out of `props`.** They are put over those of layout and master, and `undefined` would hide what these say.
- **The style of a text** comes from: the default of the deck, `titleStyle` / `bodyStyle` / `otherStyle` of the master, the placeholder of the master, that of the
  layout, its own. Fills, lines and the shape of a placeholder come the same way (`inheritLook`).
- **A placeholder is found by its number in the layout, and by its type in the master.** There the same number is something else: 2 is the date.
- **The order of the slides** is in `presentation.xml`. The numbers in `slideN.xml` say only when each was made. The same for notes: only the slide says which file has its notes.
- **A slide is white paper** in every theme: text without a colour is black.
- **Texts are texts.** The library sets `textContent`; there is no HTML of a deck in the page, so nothing has to be cleaned. An earlier version cleaned the finished slides, and that removed
  every shape.
- **What can't be drawn** gets `data-failed`, a grey box with a sentence: EMF and WMF, a diagram without its drawing (PowerPoint 2007), rare kinds of charts. An empty place would be a lie.
- **The table style** that PowerPoint takes by itself isn't described in decks that other programs make. `mediumStyle()` has it.
- Not drawn: animations, shadows, 3D, patterns, pictures as a background of the theme, text in columns.

## The page

- **All slides are drawn at once.** 300 of them take 25 ms, and the find bar and the agent need them in the page. Their pictures in the list are copies, made when the list
  draws the row; ids of gradients in them get another name, because the first one in the page counts.
- **Zoom is CSS `zoom`** on all slides together, so the scroll height is right. `place` in `src/slides.js` is where the view begins, in pixels of the slide: it is kept while the
  window changes, also when there is no room to scroll so far. 100 % is the size that PowerPoint shows as 100 %.
- **The current slide** is the one of which most is seen. While the page scrolls by itself (`isGoing`) it is the one it goes to.
- **Arrow up and down** go to another slide only when a whole slide is seen; otherwise they scroll.
- **Remembered** for all decks: width of the list, height of the notes, whether they are shown, the zoom. For the tab: the slide, which Persephone forgets when the tab shows another
  editor in between, as for every simple editor.
- `editorPriority` is 200: a `.pptx` is a ZIP, and with 100 Persephone's own archive viewer wins.

## The agent's model

It reads the slides from the page, so it sees what is drawn. **Shapes are sorted by their place**: in the deck they lie in the order in which they were made, and the line at the bottom
may be the first. Shapes of which the upper edges differ by up to 12 pixels stand beside each other. Text in groups and diagrams is read too. Notes and chart values come from the deck.

## Check

- Decks made with python-pptx: notes on slides 2 and 4 only, slides in another order than their files, a hidden slide, shapes made from the bottom up, numbered lists, two contents, a group,
  turned text and pictures, joined cells, each kind of chart, a picture that is none, a damaged slide, 300 slides, 4:3 and upright.
- **Decks by PowerPoint itself** are in `C:\Program Files\Microsoft Office\root\Templates\1033\*.potx`: copy them as `.pptx`. They show the most faults.
- `_test/sample.pptx`, `_test/decks.zip!sample.pptx`. Persephone's UI tests: `published-boards/documents/powerpoint-viewer`.

For the bridge, CSP and permissions see Persephone's `persephone://guides/boards`.

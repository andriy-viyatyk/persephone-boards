# Excel Viewer — board notes

A Persephone **simple custom-editor board**: a read-only viewer for Excel spreadsheets
(`.xlsx` and legacy `.xls`). Its page is made from **persephone-ui-kit**, and each worksheet is shown in the
kit's data grid, fully **offline** (no CDN / no network). Persephone hands the board the file **path**; the board reads
the bytes itself, parses them with **SheetJS**, and renders — there is no write path.

> New here? The generic Persephone board authoring reference (the `persephone.*` bridge, the
> `--p-*` theme contract, CSP rules, reload/test flow) is available any time via the
> **`read_guide("boards")`** MCP tool and the bundled Demo board. This file documents only
> what's specific to *this* board.

## Purpose

Persephone opens this board as the editor for `*.xlsx` / `*.xls` files. The manifest
(`board-manifest.json`) associates it: `fileMasks: ["*.xlsx", "*.xls"]`, `editorName: "Excel"`
(the editor-switch label), `editorKind: "simple"` (the board gets a file **path**, not a content
host — it reads the bytes itself), and **`editorPriority: 200`** — see the gotcha below on why
this must be **> 100** for `.xlsx`. Opened plainly (no file) it shows an empty-state message.

## How it works

1. `app.js` `load()` calls `persephone.getFilePath()`. Without a path the sheet panel says what to open.
   Otherwise it reads the file with `persephone.readFile(path, { encoding: "binary" })` and gives the bytes to
   `new Workbook(bytes)` (`workbook.js`), which parses them with `XLSX.read(bytes, READ_OPTIONS)`. On a file ≥ `LAZY_MIN_BYTES`
   (4 MB) only the first sheet is parsed; the others when they are first needed. See **Load performance** below: every one of
   those choices is a measured one, and two of them are easy to "clean up" back into a 5× slower board.
2. `SheetTabs` (`sheet-tabs.js`) shows `names` as tabs in the bottom bar, when there is more than one. They scroll in one line;
   when they don't fit, a button in front of them opens a menu with all sheets (with a search for more than 20).
3. `sheetToGrid(ws)` turns one worksheet into `{ columns, rows }`, **Excel-style**:
   - One grid column per spreadsheet column of the used range, named with its **letter**; `key` is `"c" + colIndex`.
   - Each cell contributes **two** row properties: the value under the column's key (`c3`) and Excel's **text** under `d3`.
     See "Raw + formatted" below: this is the central design decision.
   - `__row` is the 1-based Excel row number, shown in a status column at the left and used as the row key.
   - Row 1 is **NOT** treated as a header: arbitrary sheets may have no header row.
   - A column that is mostly numbers gets `dataType: "number"`, one that is mostly dates `filterType: "date"`, so that its
     filter offers a range. A text in such a column is mostly its title.
4. `showSheet` **disposes of the grid and makes a new one** per sheet (a clean lifecycle beats `setColumns`/`setRows`, and the
   sort, filters and selection belonged to the sheet before). Empty sheet → a message, no grid.
5. `Summary` (`summary.js`) is the text at the bottom right: the rows that are shown, or count, sum and average of the selected
   cells. It is worked out 80 ms after the last change, so that dragging a selection stays fast.
6. **Read-only, no content host.** There's no `onContentChange` (that's a content-host feature); the file is read again only with
   the **Reload** button or when the board is reloaded. An error is shown in the sheet panel; there is no notification besides,
   because it would say the same.
7. SheetJS blocks the page while it parses. From 1 MB on, and for a sheet that is parsed late, `whileCovered` covers the sheet
   panel first and waits until that is painted.

## Load performance

Measured on a real 20.5 MB workbook: **124,150 rows × 27 columns**, 3.35 M cells, two sheets.
It opened in ~10.9 s before this pass and ~6.0 s after. The breakdown is worth keeping, because
it is not where anyone guesses:

| Stage | Before | After | What changed |
|---|---:|---:|---|
| `persephone.readFile` and decoding its base64 text | ~1490 ms | ~160 ms | since then `encoding: "binary"`, without base64 |
| `XLSX.read` | 7767 ms | 5400 ms | `dense: true`, `cellFormula: false`, first sheet only |
| `sheetToGrid` (3.35 M cells → row objects) | 1560 ms | 321 ms | reads `ws["!data"][r][c]` instead of building 3.35 M `encode_cell` address strings |
| **Total** | **~10.9 s** | **~6.0 s** | |

Sheet switching went from ~2.0 s to ~0.4 s (rebuild only; an already-parsed sheet is kept).

Rules that follow from this — both are things a tidy-up would undo:

- **Do NOT drop `dense: true`,** and do not "restore" `ws[XLSX.utils.encode_cell(...)]` lookups
  in `sheetToGrid`. Dense sheets put cells in `ws["!data"][r][c]` and have **no address keys at
  all**, so the sparse path is not just slower, it reads `undefined`.
- **`cellDates: true` and `cellText` (default on) are load-bearing** — the first is what makes
  dates sort by instant, the second produces `cell.w`, the formatted text this board displays.
  Turning `cellText` off is another ~700 ms and leaves nothing to render. `cellFormula: false` is
  safe only because nothing here reads `cell.f`.

Per-sheet parsing is a size-dependent trade: each `XLSX.read` re-pays a fixed unzip +
shared-string cost that scales with the **file** (~1.0 s here, ~10 ms on a small workbook), so
deferring wins on a big file — you rarely open every sheet — and loses on a small one, where it
would add a hitch to a switch that is otherwise free. Hence the 4 MB threshold. Below it the
workbook is parsed whole and the bytes are released; above it `Workbook` keeps them so that another
sheet can be parsed on demand.

Verified equivalent, not just faster: 478,872 cells sampled across the whole 124 k-row sheet
compared raw value and formatted text against the old sparse parse — **0 mismatches** — and a
sort of a 124,150-row date column produced 0 inversions in both directions.

**What is left, if this ever needs to be faster.** The remaining ~5.4 s is SheetJS parsing, and
nothing in this board can shrink it. Two real options, neither taken here:
*(a)* parse in a **Worker** (the board CSP allows `worker-src 'self'`) — this does not make the
parse faster and posting 124 k built row objects back costs its own structured clone, but it
would keep the UI responsive and allow a progress indicator;
*(b)* **progressive first paint** — `sheetRows: 500` parses in ~1.6 s, so the first screen could
appear ~4 s sooner, with the full parse swapped in behind it (which needs (a) to not freeze).

## Raw + formatted — why every cell is stored twice

A viewer must *look* like Excel (so `$19.50`, `5/30/26`, cached formula results) but *sort* like
Excel (so 100 > 12, and a date orders by instant). Those want different values, so the board keeps
both and tells the grid which consumer reads which:

- `row["c3"]` = **raw** `cell.v` — a number, a `Date`, a boolean, a string. A `Date` is moved to the **local** time zone
  (`asLocalTime`): SheetJS gives the day of the cell in UTC, and the date filter of the grid asks for the local day, which is
  the day before west of Greenwich. The agent model reads raw dates from the workbook, unmoved.
- `row["d3"]` = **formatted** `cell.w` (falling back to `String(cell.v)`).
- The column's `formatValue: (column, row) => row["d3"]` is the plain-text projection.

The grid then does the rest, for free ("Which function is used for what" in its `cells.md`):

| Consumer | Reads | Result |
|---|---|---|
| Screen | `formatValue` | Excel's own text |
| Search box, copy, and every filter condition with values or texts | `formatValue` | you search and copy what you see |
| The filter condition "is in the range" | `row[key]` | numbers and days are compared as such |
| **Sorting** | `row[key]` (**never** `formatValue`) | raw values, compared by runtime type |

That is why there is **no custom sorter at all**. There is no `render` either: the grid escapes what `formatValue` returns (a cell with
`<b>` or `<img onerror>` shows as text), marks the words of the search in it, and shows a text that is cut off in a tooltip.

## The page

Everything is made from persephone-ui-kit in `lib/ui-kit/`; its documentation is in the repository of the kit, `lib/ui-kit/VERSION.txt`
has the address for this copy. Never change a file in that folder. `style.css` has only the layout and what the kit has no component
for, with `--pk-…` variables:

- **The sheet tabs.** The kit has tabs below each other (`TabList`) and a segmented control for up to five choices, and no tabs in
  a line. These are small quiet buttons of the kit with `role="tab"` and a line of our own below the selected one.
- **The message in place of the grid** (no file, empty sheet, error).
- **The row numbers**, which look like a part of the header. A rule for a cell needs two classes, `.pk-grid-data-cell.xl-row-number`,
  or the grid's own is stronger.
- **The cover while a file is read** appears at once: its fading in would stop together with the page.

What the user has, all of it from the kit's grid (`showSheet`):

- **Sorting** by a click on a header, by value.
- **Filters**: the funnel of a column has a checklist of its values, conditions for texts, and a range for numbers and dates; a column
  of dates opens with a calendar. Filters that are on are tags above the grid, and take no room without one.
- **Search**: rows that have all words, which are marked.
- **Columns**: the button in the toolbar hides, shows and orders them; a header can be dragged, and its edge.
- **Selection** with mouse and keyboard, **Ctrl+C**, **Ctrl+Shift+C** with the column letters, and the context menu. The row numbers are a
  status column, so the grid keeps them out of the focus, the selection and every copy. **The board binds nothing.**
- **Column widths** are found by the grid from the first 50 rows, as the cells show them, 60 to 300 px. Don't set them.

**Texts.** `i18n.js` puts the texts of the page in, and replaces those that the kit brings itself (`texts`, `dateTexts`, `advancedTexts`,
`gridTexts`) by the keys `kit.…` of `lang/`, which are named as in the kit. Only those that this board can show are there; the others stay
English and aren't seen. After an update of the kit compare the names with its `GridTexts` and the others. Where the kit makes a
text with a function, the message has the placeholder `{value}`.

## The agent surface (AiVision)

`xlsx-aivision.js` publishes a live model of the open workbook at `pages[pageId].editor.app` via
`persephone.aiVision.expose(root)`. `app.js` constructs it with a bag of **accessors** (never
values) and calls `register()` before the first `load()`. It works in VS Code too (`boards.pages["p1"].app`).

This surface is deliberately larger than the PDF / Word / PowerPoint ones. Those boards wrap
someone else's viewer and can only read; this board is our app on our own grid, so the agent gets
everything the **user** can reach — sheet tabs, the search box, sort, filters, the selected range,
the order of the columns and which are hidden — and the user watches it happen.

**Two sources of truth, answering different questions.** This is the central design decision:

| | Holds | Used for |
|---|---|---|
| The **workbook** (SheetJS) | Every sheet, every row, sheet order | All data reads. Works on any sheet — *including an unparsed one*, which `ctx.ensureSheetParsed` parses on demand — and ignores filters and sort |
| The **grid** | One sheet as displayed: sorted, filtered, searched, selected, reordered | `getView()` and every action |

`getCells(range, { view: true })` is the explicit bridge between them. Keeping reads on the
workbook is what lets an agent answer a question about sheet 3 without switching the user's tab.

**Addressing is A1 notation, always.** Column letters and 1-based Excel row numbers cross the
boundary; the grid's own vocabulary — column keys (`c3`), display row indices that move under a
sort — stays inside. `letterOfKey` / `keyOfLetter` are the only translation, and they go through
the key (authoritative, order-independent) rather than the column's `name`.

## Key files

| File | Role |
|------|------|
| `index.html` | The page: toolbar (file name, search, columns, Reload), the panel with the grid or a message, the bar with sheet tabs and summary. |
| `style.css` | Layout, and the few things listed under "The page". |
| `app.js` | Puts all together: `load()` (path → bytes → `Workbook`), `showSheet()` (the grid), messages. |
| `workbook.js` | SheetJS: `Workbook` (reading, also of single sheets), `sheetToGrid()` (worksheet → columns + rows). |
| `sheet-tabs.js` | `SheetTabs`: tabs in one line, keyboard, and the menu with all sheets. |
| `summary.js` | `Summary`: rows, or count, sum and average of the selection. |
| `i18n.js` | `t()`, `locale`, and `translatePage()` for the page and the kit. |
| `xlsx-aivision.js` | The **AiVision agent surface**, the whole of it: A1 parsing, workbook reads, grid driving, the published member list and help text. |
| `guides/index.md` | User-facing board guide (`audience: both`) — what the board opens and what an assistant can do with it. |
| `guides/agent.md` | Agent-facing reference (`audience: agent`) — the call table, the two sources, and the two traps (displayed-text filters, on-screen-rectangle selection). |
| `board-manifest.json` | Simple custom-editor association (`fileMasks`, `editorPriority: 200`, `editorName`, `editorKind: "simple"`) plus `guides: "guides"`. |
| `lang/` | One file per language, all with the same keys. |
| `lib/xlsx.full.min.js` | Vendored **SheetJS** 0.20.3, Apache-2.0 — the parser (reads `.xlsx` + `.xls`). A classic script: it puts `XLSX` on the window. |
| `lib/ui-kit/` | Vendored **persephone-ui-kit**, MIT, with its own version and license file. |
| `lib/LICENSE`, `lib/VERSION.txt` | License text + version of SheetJS. |
| `icon.svg` | Board icon (spreadsheet glyph). |
| `WHATS-NEW.md` | Short human changelog. Record changes under the next version's heading. |

## Run & test

- Open any `.xlsx` / `.xls` file in Persephone → it opens in this board by default; the "Excel" ↔
  built-in switch is in the page toolbar.
- After editing board files reload the page of the board (`pages[pageId].editor.reload()`).
- Test workbooks live at `_test/excel-viewer-test.xlsx` (sheets: **Sales** — mixed types, a
  number format, gaps, one runaway-long cell; **Big** — 20,000 rows; **Empty**) and
  `_test/excel-viewer-test.xls` (legacy, single sheet). Regenerate with SheetJS under Node:
  `XLSX.write(wb, { type: "buffer", bookType })` + `fs.writeFileSync` (the browser build's
  `writeFile` fs hookup is unreliable under Node).
- Cover: sheet switching, the legacy `.xls`, the big sheet (virtualization), the empty sheet, a
  plain open with no file (empty state), sorting a numeric **and** a date column, a funnel filter
  + the filter bar, the search box, a range select + Ctrl+C, right-click → Copy, hiding and ordering columns,
  a workbook with 25 sheets (tabs scroll, the menu with all sheets), a window of 400 px, and a light theme.
  `ui.log` should stay clean (no CSP violations, no errors). It runs in VS Code (extension “Persephone Boards”) too.
- **A click on a cell by script** needs all pointer events, because the grid listens to `pointerdown`; a header has its funnel only while the
  mouse is on it. The automation of Persephone (`click`, `drag`, `pressKey`) sends real ones, also Ctrl+C. `element.click()` doesn't work: see
  "In a test" in `look.md` of the grid. For state prefer the board's model (`editor.app`).
- The grid draws nothing while its page isn't visible (`getState().viewport.width` is 0): show the page first.

## Gotchas (the non-obvious decisions)

- **`editorPriority` MUST be > 100 for `.xlsx`.** A `.xlsx` is a ZIP-based archive, and
  Persephone's built-in **archive-view** claims archive files at **priority 100**
  (`editor-matchers.ts`). The custom-editor resolver only lets a board win when its priority is
  **strictly greater** than the best built-in (`custom-editor-registry.ts`:
  `best.priority > builtinPriority`), so `editorPriority: 100` **ties and loses** — the file opens
  as an archive. Hence `200`. (`.xls` is *not* zip-based, so it only competes with Monaco at
  priority 0 and would win at any positive priority — but keep them equal for consistency.) This
  same trap applies to any zip-based type: `.docx`, `.pptx`, `.ods`, `.epub`, etc.
- **Editing the manifest doesn't refresh the association live.** The custom-editor registry only
  re-reads manifests on a **trust change** (it subscribes to trust, not the filesystem). After
  changing `fileMasks`/`editorPriority`, re-trust the board (`unregisterBoard` + `registerBoard`,
  or restart the app) or the old manifest data sticks and the file opens with the built-in editor.
  A board that isn't trusted at all doesn't claim its file masks either — if `.xlsx` suddenly
  opens as an archive, check `trustedBoards.txt` before suspecting the code.
- **CSP forbids remote network.** Everything is **vendored locally** under `lib/` and loaded with relative paths — never a CDN URL (blocked,
  silent failure).
- **The board does NOT bind Ctrl+C, and does NOT help the grid take focus.** Both work by themselves.
- **Read-only.** No write path, no `persephone.writeFile` for the opened file. Switch to a
  built-in editor to edit; this board only reads. `editable` is left off, which is also what
  reduces the context menu of the grid to Copy / Copy as with no Paste or row/column items.
- **Merged cells** aren't spanned (the grid has uniform cells and no cell-spanning); a merge shows
  its value in the top-left cell only. Known fidelity limit.
- **Row 1 is data.** A viewer opens arbitrary sheets with no guaranteed header row, so the grid
  never promotes row 1 to a header — column headers are always the spreadsheet letters.

### Gotchas specific to the agent surface

Every one of these was **measured** on the live board, and most of them contradict what the
obvious assumption would have been.

- **Column filters match the DISPLAYED text, not the underlying value.** `applyFilter({ columnKey:
  "c3", value: [19.5] })` matches **0 rows**; `value: ["$19.50"]` matches 1. Same for dates: a
  `Date` object and its ISO string both match 0, `"1/15/26"` matches 1. The grid sorts on `row[key]`
  and filters on `formatValue`, and this board deliberately feeds those two different things (see
  "Raw + formatted" above) — so on **every formatted column** the two disagree. The natural
  assumption (filter by the value, since that is what sorting uses) is silently wrong: the grid
  just goes empty. `setFilter` therefore diffs the values it was given against
  `getColumnValues(letter)` when nothing matches, and names the ones that are not real — turning an
  empty grid into an explanation. Do not remove that check.
- **A filter of the grid is a condition**, `{ op: "in", values }`, and the user can choose others: `range`, `contains`, `blank`, … `setFilter` takes a list
  of values, as always, or such a condition, and `getView()` reports the same two forms (`values` or `condition`). A range is the exception to the rule
  above: it compares `row[key]`.
- **Hidden columns have no index.** `selectRange`, `scrollToCell` and `getSelection()` count only the visible ones, while `getColumns()` gives all. Use
  `dataColumns` (visible) or `allColumns`, and `gridColIndex` for an index. The search doesn't look into hidden columns.
- **A new order of the columns keeps sort, filters and widths — but NOT the selection**, which the grid reduces to the focused cell. `setColumnOrder` and
  `setHiddenColumns` therefore clear it. Both use `applyColumnState`, with every column in the list, and not `setColumns`: so "Reset" in the list of
  columns still goes back to the spreadsheet.
- **`getSelection().columns` may include the `__row` status column; `getSelectionText()` never does.**
  `describeSelection` filters status columns out so the two agree.
- **DO NOT hold a reference to `grid`.** `showSheet()` **disposes of it and makes a new one** on every sheet
  switch, and it is **`null`** for an empty sheet. Everything goes through `ctx.getGrid()` and
  `requireGrid()`, which is also what produces the useful "sheet X is empty, switch with
  goToSheet" error instead of a `TypeError`.
- **A grid selection is a rectangle on SCREEN, not on the sheet.** Row indices are *display*
  indices, so a filter can hide a row entirely and a sort can move rows apart. `selectRange` maps
  Excel row numbers with one pass over the rows (a lookup for each took 45 s for 100,000 rows) and refuses with the specific cause (filter / sort /
  column order / hidden column) rather than selecting a different block. Likewise `describeSelection` only reports a
  single A1 `range` when the rows and columns really are contiguous — reporting a tidy `"B2:D10"`
  for rows a sort scattered would be a lie an agent would act on.
- **`undefined` does not survive the trip to the agent as an absent field — it arrives as `null`.**
  Which reads as "the answer is nothing" rather than "this does not apply". Hence `compact()` on
  every returned object; keep using it.
- **Reads go to the workbook, not the grid, and that is deliberate.** It is what lets an agent read
  a sheet the user has never opened (`ensureSheetParsed` parses it on demand, exactly as clicking
  the tab would) without switching their tab. Only `{ view: true }` and the actions touch the grid.
- **`saveCsv` / `saveMarkdown` use a separate unbounded reader.** `readSheetCellsUnbounded` exists
  so the `MAX_CELLS` cap can never accidentally apply to the call whose entire purpose is the range
  that was too big to return. Do not merge the two functions.
- **The search box and the grid must be set together.** `ctx.setSearchText` writes the `<input>`
  value *and* calls `grid.setSearchString`. Setting only the grid leaves the box showing something
  else — the user's view would disagree with the user's controls.

### Testing the agent surface

Fixtures are the existing `_test/excel-viewer-test.xlsx` (sheets **Sales** — mixed types, a
currency format, a date column, gaps; **Big** — 20,000 rows, exercises lazy parse *and* the read
truncation; **Empty** — exercises `grid === null`) and `_test/excel-viewer-test.xls` (legacy,
single sheet).

Drive it the way an agent does — through `pages[pageId].editor.app.<member>` over the MCP, not
`evaluate` — so the member list, the CAUTION flags and the error text all get exercised:

- `getStats()` on both files. The `.xls` is a genuinely different parse path.
- `setFilter("D", [19.5])` **must** produce the "NOTHING MATCHED … not among column D's displayed
  values" note; `setFilter("D", ["$19.50"])` must match.
- `selectRange` must refuse under each of the three causes: while filtered, while sorted, and after
  a reorder. Check the message names the right one.
- `showCells("B2:D4")` then confirm the paint, not just the state:
  `document.querySelectorAll('.pk-grid-data-cell.pk-grid-in-selection').length` should equal the cell count.
  **The board page must be the ACTIVE tab for this check**, `pages.showPage(pageId)`.
- `getCells(null, { sheet: "Big" })` must report `rowCount: 4000` (20,000 cells ÷ 5 columns) and a
  truncation note, while `saveCsv(null, { sheet: "Big" })` returns all **20,001** rows.
- `getCells("A1:C3", { sheet: "Big" })` while **Sales** is active — reading an unparsed sheet must
  not switch the tab.
- `goToSheet("Empty")` then any action: must give the "sheet is empty" error, not a `TypeError`.
- After `setSearch("ada")`, the `<input>` value and `getView().search` must be equal.
- `setHiddenColumns(["B"])`, then `selectRange("A1:C2")` must name the hidden column; `setFilter("D", { op: "range", from: 5, to: null })`.
- `ui.log` stays clean.

## Reference

- Generic board API (`persephone.*`, `--p-*`, CSP, reload/test): **`read_guide("boards")`**.
- The kit and its grid: start at the address in `lib/ui-kit/VERSION.txt`.
- Recommended components + skins catalog:
  `https://raw.githubusercontent.com/andriy-viyatyk/persephone/main/boards-assets/manifest.json`

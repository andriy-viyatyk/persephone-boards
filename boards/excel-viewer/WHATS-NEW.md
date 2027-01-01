# What's New — Excel Viewer

One line per change, newest first. Keep it short. Record pending changes under a heading for
the **next version** you'll release (the version `board-manifest.json` will be bumped to).

## 2.0.0
- New look: the board is rebuilt with the components of Persephone's new design.
- The sheets are tabs at the bottom, as in Excel; when they don't fit, a menu lists all of them.
- The bar at the bottom shows the number of rows, or the count, sum and average of the selected cells.
- Filters have conditions such as **contains** or **is empty**, a range for numbers, and a calendar for dates.
- A **Columns** button hides, shows and orders columns.
- Large files show a progress sign while they are read.

## 1.3.2
- The selection outline of a grid without focus is easier to see in dark and light themes.

## 1.3.1
- Added examples for workbook reads, grid changes and exports.

## 1.3.0

- Interface languages: Ukrainian, Polish, Lithuanian, Latvian, Estonian, Belarusian, Romanian, Slovak, Hungarian, German, French, Spanish, Italian, Portuguese (Brazil), Chinese (Simplified), Japanese, Korean.
- Interface text moved to a language pack (`lang/en.json`) so the board can be translated; requires Persephone with board bridge 1.36.0.

## 1.2.2

- Added explicit permissions and returned AiVision exports.

## 1.2.2

- Added explicit permissions and changed AiVision exports to return content to the caller.

## 1.2.1

- **The grid no longer blinks while you scroll fast or drag the scrollbar.**
- Brings eleven releases of grid fixes and speed-ups at once — the viewer had been on an
  old build of the grid it renders with.

## 1.2.0

- **An AI agent can now read and drive this board directly.** Ask the assistant about the open
  workbook and it reads the cells itself — no converting the file first.
- It can do what you can do: switch sheet tabs, type in the search box, sort and filter columns,
  select a range and scroll it into view, and reorder the columns.
- It can point at things: ask "which rows have no status?" and it can select those cells so you
  see exactly what it means.
- It reads any sheet, including ones you have not opened, and can write a range out to a CSV or
  Markdown file.
- Requires Persephone 5.0.2.

## 1.1.1

- **Large workbooks open ~45% faster.** A 20.5 MB / 124k-row file went from ~10.9 s to ~6.0 s,
  and switching sheets from ~2.0 s to ~0.4 s.
- Workbooks over 4 MB now parse only the sheet you're looking at; the others are parsed the first
  time you open them.
- Reads the file as raw bytes instead of base64, so a workbook over ~400 MB can now be opened at
  all (base64 of one exceeded the browser's maximum string length). Requires Persephone 4.0.21.

## 1.1.0

- Rebuilt on the **av-grid** renderer (replacing Tabulator) — a smaller, faster grid that follows
  the app theme with no skin file.
- **Dates and numbers now sort correctly.** Sorting reads each cell's real value instead of its
  displayed text, so a date column orders by date and `100` no longer lands before `12`.
- **Column filters are now a searchable checklist** of the column's distinct values (cascading
  with the other columns' filters), with removable filter chips above the grid.
- **New: a Search box** in the toolbar — filters rows across every column at once, and highlights
  the words you searched for inside the cells.
- Ctrl+Shift+C copies the selection with the column letters as a header row.
- Right-click adds **Copy as…** — With Headers, JSON, or a formatted HTML table.

## 1.0.2

- Added a catalog screenshot, shown on the board's card in Persephone's Search boards tab.

## 1.0.1

- Toolbar and grid-header chrome now follows Persephone's own theme chrome color (Persephone 4.0.16+; unchanged look on older versions), with softer hover highlights.

## 1.0.0
- Read-only viewer for Excel spreadsheets (`.xlsx` and legacy `.xls`), one tab per worksheet.
- Excel-style grid: column-letter headers, row numbers, formatted cell values (dates, numbers,
  cached formula results).
- Column sorting (numeric-aware), per-column filtering, and spreadsheet-style range selection.
- Copy the selected cell/range as TSV — via right-click **Copy** or Ctrl/Cmd+C.
- Handles large sheets smoothly via virtualized rendering.

# SQLite Viewer — board notes

## Purpose

Read-only browser for SQLite databases: `.db`, `.sqlite`, `.sqlite3`, `.db3`. A simple custom editor: Persephone gives it the path. The tables are listed in a panel of
Persephone's sidebar, a query is written above and its result is shown in the data grid of the kit. Works offline, and with everything that SQLite can: JOINs, CTEs, FTS5,
and vector tables (`vec0`) with the sqlite-vec that is in `lib/`.

## Files

| File | Role |
|---|---|
| `index.html` / `style.css` | The page, and the look of both pages. |
| `app.js` | Translates the page, then starts `src/viewer.js`. |
| `src/viewer.js` | Opens the database, runs and stops queries; what the list of the tables and agents ask for. |
| `src/database.js` | `Database`: the process that has the file open. `Stopped` is the error of a question that was given up on purpose. |
| `scripts/db-server.mjs` | That process: `node:sqlite` on Persephone's own Node. JSON lines in both directions; the protocol is at its beginning. |
| `src/sql-box.js` | The query: a `Textarea` of the kit with colours. |
| `src/result.js` | The result in the grid, its number of rows, or a message in place of it. |
| `src/agent.js` | The model for agents, `pages[id].editor.app`. What agents read about it: `guides/agent.md`, and `HELP` and `MEMBERS` in this file. |
| `tables.html`, `tables.js`, `src/tables.js` | The list of the tables, the secondary view `tables`. |
| `src/elements.js`, `src/i18n.js` | Small helpers; texts and numbers. Keys `kit.…` in `lang/` replace texts of the kit. |
| `lib/vec0.dll` | sqlite-vec 0.1.9 for Windows, MIT: `lib/LICENSE`, `lib/VERSION.txt`. |
| `lib/ui-kit/` | A copy of the kit with its data grid. Never change a file in it; `VERSION.txt` has the address of its documentation. |

## The database

- **SQLite runs in a process of its own**, started with `persephone.executeNode()`. In the page it can't: the content policy of a board allows neither WASM nor `eval`.
- **Read-only is enforced by SQLite** (`readOnly: true`), not by looking at the query. The guides promise it, so check it again after each change: `UPDATE …` has to fail with
  “attempt to write a readonly database”.
- **Stop ends the process.** SQLite can't be told to stop from outside. `Database.ask` starts another one with the next question, also when the process has ended by itself.
- **Rows are arrays**, never objects: `SELECT a.x, b.x` has two columns “x”, and an object would keep only the second value.
- **Whole numbers that JavaScript can't hold** come as texts. Without `setReadBigInts` a single one of them is an error for the whole query.
- **At most 20,000 rows** (`MAX_ROWS`). Bytes never come to the page, only `[BLOB 1234 bytes]`.
- `count(*)` runs for each table and view when the file is opened, which takes time in very large files. A table or view that can't be read has “—” and doesn't hide the others.
- Only the first statement of a text is run: that is what `prepare` does.

## The page

- **A query that fails leaves the result before on the screen.** Its error stands below the query, where `getError` of the agent model reads it.
- **Stop, the spinner and “Running…” come only after 300 ms**, or the page would flicker with each query.
- **A new grid for each result**: sort, filters, search and selection belonged to the one before.
- **The key of a column is its place** (`c0`, `c1`), and its name is only a label, because names may be the same.
- **NULL is shown as a word**, so search and filters find it by this word, but it is copied as an empty cell. Sorting goes by the value.
- **Reload runs nothing.** It reads the tables again and leaves the result, as the agent model says too. A query always sees the present file.
- **The colours of the query** are painted with the CSS Custom Highlight API: no element is ever in the text.
- **`keepLines` in `sql-box.js`**: lines that come by script, as when an agent types, are put into `<div>`s by the browser, and the kit reads them as one line.

## The list of the tables

It is a page of its own, without the grid, and never talks to the database. Both share `persephone.state`:

| Key | Written by | |
|---|---|---|
| `db` | the board | `{ name, tables }`. `tables` is null while the file is being opened, `db` is null when none is open |
| `selected` | the board | The table whose query is on the screen; null after another query |
| `run` | the list | `{ name, seq }`: show this table. `seq` is another number each time, so that a second click is heard too |

The list may load long before the board or long after it, for example when the panel is reloaded. So `src/tables.js` starts to listen in its last lines, when everything
that `show` needs is there.

A click while a query is running stops that one. There is a search from 15 tables on.

## The model for agents

- `query(sql)` answers without touching the screen; `runQuery(sql)` shows the result to the user. Questions about data go to the database, questions about the view to the grid.
- Values are raw there: null is null. Filters take the text that is shown, `"NULL"`, or a condition such as `{ op: "range", from, to }`.
- A row is addressed by its number in the result, a column by its name, or by `"#3"` when the name isn't unique.
- A selection is a rectangle on the screen. What a filter, a sort, another order or a hidden column has torn apart is refused, with what to do about it.
- `highlightText` isn't in `grid.getState()`, so the model remembers it, and forgets it with each new result.
- A count of marked cells right after `grid.update` would be the old one: it is worked out from the rows.

## Check

`_test/screenshot-samples/sample.db` and `_test/sqlite-viewer-test.db` (NULL, empty texts, the text “NULL”, long texts, bytes, 20,000 rows, FTS5, a view); mneme's `index-v2.db` has
vector tables. Worth a look after a change: a result with 20,000 rows, Stop, a file that is no database, a table with quotes in its name, 400 px, a light theme.
Persephone's UI tests: `published-boards/file-inspectors/sqlite-viewer`.

For the bridge, CSP and permissions see Persephone's `persephone://guides/boards`.

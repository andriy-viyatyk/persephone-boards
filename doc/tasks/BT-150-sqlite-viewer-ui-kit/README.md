# BT-150: SQLite Viewer — rebuilt with persephone-ui-kit

## Goal

The pages of `sqlite-viewer`, the board and its list of tables in the sidebar, have the look of Persephone 5.0.28.

## What was done

- Both pages are modules on the kit and its data grid (commit ff21944, in `lib/ui-kit/`); what each does is in the board's `CLAUDE.md`. `board-base.css`, `i18n.js`, `sqlite-aivision.js` and the old `av-grid` are gone.
- The query in a panel above, its result in a panel below with a splitter between them; errors below the query; Stop is only there while something runs.
- New: colours in the query, a search in a long list of tables, hidden columns, more conditions in filters, the number of rows that a filter leaves, a click on another table while a query runs.
- `scripts/db-server.mjs`: opening and listing the tables are two steps, so Stop doesn't count all rows again. The process starts again by itself when it has ended.
- Repaired: two columns with the same name had the value of the second one; whole numbers beyond 2^53 were an error; tables such as `sqlitehub` were missing; untranslated texts; wrong words in Romanian, Belarusian, French, Japanese and Chinese; the guide for agents described `saveCsv` with a path that it hasn't got.

## Checks

- [x] A separate Persephone with invented databases: queries, errors, Stop, a process that ends by itself, Reload, another file while a query runs, a missing and a damaged file, an empty one, 120,000 rows, 41 tables, quotes in names, markup in cells, sqlite-vec
- [x] No process is left after Stop or after the page was closed
- [x] The list of tables after a reload of the board, and when it loads after the database is open (found by the user: it showed “loading” for ever)
- [x] The model for agents: reading, filters, order and hidden columns, selection
- [x] Dark and light, narrow, Ukrainian
- [x] Persephone UI tests `published-boards/file-inspectors/sqlite-viewer`: 8 passed, 4 of them new
- Not tried: VS Code, the real dialog for files, copying with a real keyboard

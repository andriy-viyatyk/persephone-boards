# Agent Log Viewer — author notes

Viewer for Claude Code (`~/.claude/projects/**`) and Codex CLI (`~/.codex/sessions/**`) session
logs. Task history: BT-032 in `doc/tasks/completed.md`.

## Architecture

| File | Role |
|---|---|
| `scripts/log-server.mjs` | Resident Node process (`persephone.executeNode`, JSON lines over stdin/stdout). Streams files with its own line splitter that keeps byte offsets; serves `open`, `turns`, `raw`, `scan`, `search`, `find`, `watch`. Holds the summary cache and recent sources in `cache/summaries.json`, which is git-ignored and never published. |
| `scripts/session-model.mjs` | `SessionIndex` (header stats plus a per-turn byte range), token helpers, tool call/result pairing, patch-to-diff lines. |
| `scripts/parsers/claude-code.mjs`, `codex.mjs` | Format detection, the streaming `index()` step, and `normalize()` of one turn window into display items. |
| `app.js` | What is open and how one gets there: start page, sources, the way back, keys, messages in place of the content. |
| `src/session-list.js`, `src/chart.js` | Several sessions: scan, search, filters, groups, totals, and the tokens of each day. |
| `src/session-view.js` | One session: the turns at the left, the loaded window of turns, find, live tail. |
| `src/items.js`, `src/markdown.js` | The parts of a turn as elements; prompts and answers in the kit's Markdown viewer. |
| `src/server.js`, `src/format.js`, `src/i18n.js` | The connection to the Node process; numbers, dates and prices; texts of the board and of the kit. |
| `style.css` | Layout, and what the kit has no component for, with `--pk-…` variables only. |
| `lib/ui-kit/` | A copy of persephone-ui-kit. Never change a file in it; `VERSION.txt` has the address of its documentation. |

## Accepted records

Both formats are JSONL, with one JSON object per line. Claude Code records have no `payload`
envelope and include `sessionId`, `parentUuid`, `leafUuid`, or `type: "file-history-snapshot"`.
Codex CLI records have a `payload` property and a string `type`. Unknown record types within a
recognized format become metadata or are skipped; arbitrary JSONL is not accepted as either format.

## Rules that matter

- **Never read a log whole.** A 400 MB file must stay in Node; the frame asks for `WINDOW` turns
  at a time.
- **Claude usage:** streamed blocks repeat `message.usage` under one `message.id`, so count each id
  once.
- **Codex usage:** deltas of the cumulative `token_count.total_token_usage`. A negative delta (the
  counter reset) falls back to `last_token_usage`. `input_tokens` includes the cached input, which
  is subtracted.
- **Unknown record types** become meta items or are skipped. They must never throw.
- **Cost** is off by default (the `showCost` setting). Prices in `PRICES` are estimates.

## The page

- **The grid doesn't filter or sort** (`externalFilter`, `externalSort`): `showRows()` in `session-list.js` does, with the kit's `filterRows`,
  because a grouped list has rows that are groups. A filter compares the **text** that a cell shows, so `onGetOptions` has to
  give these texts as values, not what is behind them.
- **Only a window of turns is drawn.** `load()` adds turns below or above until the view is filled, one request at a time. Every
  time the drawn turns are thrown away `drawing` gets another number: compare it after each `await`, as `opening` in `app.js`.
- The transcript has `overflow-anchor: none`, and `loadMore` keeps the place itself. With both the page would jump.
- **Find** asks the server for the turns, and marks the text with highlights of the browser (`CSS.highlights`), which leave the
  Markdown viewers alone. The kit's `FindBar` doesn't fit: it knows only what is drawn.
- **Folded parts are filled when they are opened** (`openFold`), and their text is kept for the search (`isInFold`).
- Text of a log is untrusted: Markdown only through the viewer, everything else with `textContent`. No image from the web, and no
  link to another computer.
- Keys: `j` / `k` turns, `n` / `p` matches, `e` / `E` errors, Backspace back, Ctrl+F. They are taken before the list of turns gets them.
- No `statusBar`: the counts are on the page already.

## Testing

`node _test/agent-log-viewer/generate-fixtures.mjs` writes synthetic logs under folders that match
the board's `folderMasks`. Adding `--append` adds a turn to the Claude fixture, to test the live
tail. Do not commit real session logs.

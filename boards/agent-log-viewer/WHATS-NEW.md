# What's New

## 2.0.0

- New look: the board is made with Persephone's own components and follows all its themes, light ones too.
- The session list is a grid: filters for every column, columns can be hidden, ordered and made wider, cells can be selected and copied.
- Groups by project or day open and close, and show the sums of their sessions.
- One search field: by title, project and path, or, with the button in it, in all prompts and answers.
- Sessions of a folder appear while the rest of it is still read.
- Recent sources are on the start page, and behind **Open** together with files, folders, Claude Code and Codex.
- **Errors only** reads just the turns with errors, so that they stand below each other also in a long session.
- Find opens folded parts that hold the text; code in answers is coloured and can be copied.
- After a subagent's log, the way back leads to the place where you were.
- Numbers and labels that were always English are translated.

## 1.1.1

- Documented accepted Claude Code and Codex JSONL record formats.

## 1.1.0

- Interface languages: Ukrainian, Polish, Lithuanian, Latvian, Estonian, Belarusian, Romanian, Slovak, Hungarian, German, French, Spanish, Italian, Portuguese (Brazil), Chinese (Simplified), Japanese, Korean.
- Interface text moved to a language pack (`lang/en.json`) so the board can be translated; requires Persephone with board bridge 1.36.0.

## 1.0.0

- Opens Claude Code and Codex CLI session logs (`.jsonl`) from their default folders, or any log through Open with.
- Session view: turns with Markdown prompts and answers, paired tool calls with results, diffs for edits and patches, thinking, compaction dividers, subagent drill-down, an outline, filters, find, raw records and a live tail.
- Session list for several files or a folder (including Claude Code and Codex presets): sortable and groupable, with totals, a tokens-per-day chart and a search across prompts and answers.
- Streams large logs (400 MB+) in a background Node process; folder summaries are cached.
- Estimated API cost is off by default and can be turned on in the board's settings.

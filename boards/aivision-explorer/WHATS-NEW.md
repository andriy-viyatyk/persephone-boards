## 2.0.0

- New look, the same as in Persephone 5.0.28: the board is rebuilt with persephone-ui-kit.
- At the left are the tree, the help search and the events, one click from each other. Search and events no longer hide behind two nodes of the tree.
- The help search finds while you type. A result opens with its controls, and the tree goes to it.
- Each event is a line with its time. Select one to see all of it.
- Back and forward, also with Alt+Left and Alt+Right.
- The list of members can be searched, and a click opens a member with its controls and its result.
- Methods and properties show their own help, which an agent reads with `$help`.
- The hint is again the one that an agent gets: groups of members, who wrote the text of a page, and a long list of children cut after 20.
- Nodes such as `fs` and `shell` are read at once. Only a property whose reading does something still waits for **Read**.
- **Refresh** keeps what is open and selected.
- The arguments can be left empty for a method without any, and take several lines. Enter invokes.

## 1.1.2

- The root label names the host being explored: "VS Code root" in the Persephone Boards VS Code extension, "Persephone root" in Persephone.

## 1.1.1

- Corrected manifest version and editor model guidance.

## 1.1.0

- Interface languages: Ukrainian, Polish, Lithuanian, Latvian, Estonian, Belarusian, Romanian, Slovak, Hungarian, German, French, Spanish, Italian, Portuguese (Brazil), Chinese (Simplified), Japanese, Korean.
- Interface text moved to a language pack (`lang/en.json`) so the board can be translated; requires Persephone with board bridge 1.36.0.

## 1.0.6

- Declared the board's required bridge permissions.

## 1.0.5

- Members tab: Invoke, Read and Assign now show their result in a dialog. They used to write it into the Agent tab's **Returned value** panel — a different tab, describing a different thing, where the result was not even visible from where it was asked for. The Agent tab's own **Operate on this member** panel is unchanged.

## 1.0.4

- Members tab: a read-only property no longer shows a dead Assign box, the member name is printed once, rows are separated by a rule instead of boxed, and everything under the name line is indented beneath it.
- Members are listed in name order in the tree and on the Members tab. The Hint keeps the descriptor's own order, because that is what the agent is handed.
- Selecting a leaf shows `Members [0]` instead of its parent's member list; the leaf's own controls stay on the Agent tab.

## 1.0.3

- A `$help` node no longer shows a Hint block: the resolver returns help prose alone, with no hint, so showing one was inventing something the agent never sees.

## 1.0.2

- Reworked the layout: a full-height resizable tree, and a centre column with Agent, Members and contextual Search/Events tabs.
- The Agent tab now shows what an agent is actually handed — the returned value and the hint, with the hint always shown rather than deduplicated.
- `$help` is a tree node, so the prose an agent reads is one click away at any path.
- Every path reads on selection unless its descriptor declares a caution; cautioned members read only through Read, after confirmation.
- Added a board icon, JSON syntax highlighting, and a flatter panel style.

## 1.0.1

- Unified the Explorer tree across every descriptor member, including in-place board and browser page models.

## 1.0.0

- Added the offline AiVision Explorer for descriptor browsing, help search, events, and explicit member operations.

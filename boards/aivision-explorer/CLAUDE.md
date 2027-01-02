# AiVision Explorer — author notes

Shows the live AiVision model of the host, as an agent reaches it through `call`: of Persephone, or of VS Code with the extension
“Persephone Boards”. It is a generic board without file association. Task history: BT-022, BT-023, BT-138 in `doc/tasks/completed.md`.

## Architecture

| File | Role |
|---|---|
| `app.js` | What is selected, the way back and forward, the three views at the left, start and failure. |
| `src/model.js` | The only file that calls the host. Descriptors and their cache, what is in a node (`placesIn`), what may be read at once (`readsAtOnce`), finding a path (`locate`). |
| `src/tree.js` | The tree. Its items are made from the descriptors that are known; a branch reads its own when it is opened. |
| `src/search.js`, `src/events.js`, `src/rows.js` | The help search, the events, and the list with two lines that both have. |
| `src/details.js` | The right side: value, hint or help, members, and the controls to read, assign and invoke. |
| `src/hint.js` | The hint of an agent, made from a descriptor. |
| `src/elements.js`, `src/i18n.js` | Small elements and JSON with colours; texts of the board and of the kit. |
| `style.css` | Layout, and what the kit has no component for, with `--pk-…` variables only. |
| `lib/ui-kit/` | A copy of persephone-ui-kit, only its core. Never change a file in it; `VERSION.txt` has the address of its documentation. |

## Rules that matter

- **Nothing is invoked by looking.** A path with parentheses invokes its method, and the help search returns such paths, so
  `locate` takes them away before the path goes anywhere.
- **Everything selected is read at once, except a property with a `caution`:** there the caution says that reading does something, as
  `pages[0].grouped` makes a page. In the record of a **node** the caution is about what is in it (`fs`), and reading the node is safe; the
  library ai-vision says so too. Whatever has a caution asks before it is read, assigned or invoked, each time.
- **Never add `.$describe` to a leaf.** Its member record, from the descriptor of its parent, says all about it. A live child may have
  no descriptor either (`boards[0]`): the host answers with an error, and the child becomes a leaf with a value.
- **The hint is a copy of `buildHint` in the library** (`ai-vision/dist/core/hint.js`), because the bridge of a board returns values without
  hints. When the library changes it, change `src/hint.js`. To compare: `hints: "always"` in a `call` of an agent. Two differences are
  known: a node can list more or fewer children than 20, which its descriptor doesn't say (`guides.agents`, `boards`), and the
  paths below `page` have the id of the page there. A leaf, a method and a `$help` have no hint for an agent, and so none here.
- **Order:** the tree and the members are sorted by name, for a person who looks for one. The hint keeps the order of the host, which puts the
  important ones first. Live children keep it everywhere.
- **The root has no value here:** an agent reads it without a path, and the bridge wants one.
- **After each `await`** compare `shown` (details), `searching`, `feed` or `locating`: the user may have gone on.
- **Events:** `events.wait` only says that there is something; what it is comes from `events.since`, so none is missed. It starts when
  the view is opened first. A host without `events` or `helpSearch`, such as VS Code, doesn't get that view.
- All values are shown with `textContent`. They may come from a web page.

## Testing

Open the board, and use `data-name`: a row in the tree has its path there (`root` for the root), and so has a result of the search and a
member. Only rows in view are in the page. To try things safely: `events.recent` to invoke, `page.grouped` for a caution that one cancels.
Persephone's UI test is `integration-test/tests/published-boards/agents/aivision-explorer.test.mjs`.

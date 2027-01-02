// A page of saved connections. The boards ftp, kudu and ssh have the same one: only src/kind.js, which says what a connection is there,
// its texts in lang/ and its service in scripts/ differ. After a change to any other file of the page copy it to the other two:
// node scripts/connection-boards.mjs --copy, from the root of the repository.
//
//   src/kind.js      what a connection has, which columns and fields, what can be trusted
//   src/list.js      the grid, the menu, and what one does with a connection
//   src/editor.js    the dialog for one connection: fields, test, trust
//   src/store.js     records and passwords in Persephone's variables
//   src/errors.js    what the codes of an error mean; src/elements.js small things; src/i18n.js texts
//
// CLAUDE.md says why things are as they are.

import { fillIcons, startClearButtons, startTooltips } from "./lib/ui-kit/core.js";
import { translatePage } from "./src/i18n.js";

translatePage();
fillIcons();
startTooltips();
startClearButtons();

// After that, because it makes components of the kit, which take their texts at once.
const { start } = await import("./src/list.js");
start();

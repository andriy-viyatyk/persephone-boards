// The list of the tables, a panel in Persephone's sidebar. src/viewer.js gives it the tables, and runs the query of the one that is clicked.

import { fillIcons, startClearButtons, startTooltips } from "./lib/ui-kit/core.js";
import { translatePage } from "./src/i18n.js";

translatePage();
fillIcons();
startTooltips();
startClearButtons();

// After that, because it makes a component of the kit, which takes its texts at once.
await import("./src/tables.js");

// SQLite Viewer: shows what is in a SQLite database, and the result of any query. It never changes the file.
//
//   src/viewer.js    opens the database, runs queries; what the list of tables and agents ask for
//   src/database.js  the process that has the file open, scripts/db-server.mjs
//   src/sql-box.js   the query, with its colours
//   src/result.js    the result in a grid, or a message in its place
//   src/agent.js     the model for agents
//   src/elements.js, src/i18n.js
// tables.html with tables.js is the list of the tables, a panel in Persephone's sidebar.
//
// CLAUDE.md says why things are as they are.

import { advancedTexts } from "./lib/ui-kit/advanced.js";
import { gridTexts } from "./lib/ui-kit/av-grid.js";
import { dateDefaults, dateTexts } from "./lib/ui-kit/dates.js";
import { locale, translatePage } from "./src/i18n.js";

dateDefaults.locale = locale;
translatePage({ advanced: advancedTexts, date: dateTexts, grid: gridTexts });

// After that, because it makes components of the kit, which take their texts at once.
const { startViewer } = await import("./src/viewer.js");
await startViewer();

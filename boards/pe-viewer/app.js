// PE Viewer: shows what is in a Windows program or library, without running it.
//
//   src/viewer.js      opens the file of the page; messages, and the button in Persephone's toolbar
//   src/page.js        the program at the left with its parts, and the selected part
//   src/overview.js, src/headers.js, src/signature.js, src/details.js   parts that are names with their values
//   src/sections.js, src/imports.js, src/exports.js                     parts that are a table or a tree
//   src/hashes.js, src/format.js, src/elements.js, src/i18n.js
// pe-parser.js reads the bytes. index.html loads it, and what it needs, before this file.
//
// CLAUDE.md says why things are as they are.

import { translatePage } from "./src/i18n.js";

translatePage();

// After that, because it makes components of the kit, which take their texts at once.
const { startViewer } = await import("./src/viewer.js");
await startViewer();

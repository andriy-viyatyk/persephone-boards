// Shortcut Viewer: shows what a Windows shortcut (.lnk) leads to, and everything else that it has in it.
//
//   src/viewer.js     opens the file of the page, and again with Reload
//   src/page.js       what is seen: the shortcut, or a message in place of it
//   src/sections.js   what was read, as names with their values
//   src/names.js      the words for what the file has as numbers: kind of target, keys, window, network
//   src/elements.js, src/format.js, src/i18n.js
// lnk-parser.js reads the bytes. index.html loads it before this file.
//
// CLAUDE.md says why things are as they are.

import { translatePage } from "./src/i18n.js";

translatePage();

// After that, because it makes components of the kit, which take their texts at once.
const { startViewer } = await import("./src/viewer.js");
await startViewer();

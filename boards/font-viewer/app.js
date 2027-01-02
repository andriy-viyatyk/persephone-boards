// Font Viewer: shows what is in a font file, without changing it.
//
//   src/font.js       reads the file: names, glyphs, and which characters they are for
//   src/viewer.js     opens the file; the two views, and the messages in place of them
//   src/preview.js    a text in the font, and what is known about the font
//   src/glyphs.js     all glyphs by their blocks of Unicode, and the details of one
//   src/elements.js, src/i18n.js
//
// CLAUDE.md says why things are as they are.

import { translatePage } from "./src/i18n.js";

translatePage();

// After that, because it makes components of the kit, which take their texts at once.
const { startViewer } = await import("./src/viewer.js");
await startViewer();

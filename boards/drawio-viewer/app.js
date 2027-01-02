// DrawIO Viewer: shows a .drawio file, without changing it.
//
//   src/diagram.js      reads the file: its pages, and the shapes and arrows on them
//   src/drawing.js      makes a picture of a page, with draw.io's own library
//   src/viewer.js       the page on the screen, with persephone-ui-kit
//   src/actions.js      copy, save, open in the Drawing editor
//   src/agent-model.js  what an agent can read and do
//   src/i18n.js
//
// CLAUDE.md says why things are as they are.

import { translatePage } from "./src/i18n.js";

translatePage();

// After that, because they make components of the kit, which take their texts at once.
const { load } = await import("./src/viewer.js");
await import("./src/actions.js");
await import("./src/agent-model.js");
await load();

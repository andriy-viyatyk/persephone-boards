// PowerPoint Viewer: shows the slides of a .pptx, without changing it.
//
//   src/viewer.js      opens the file of the page; the button in Persephone's toolbar
//   src/page.js        toolbar, list, notes, keys, messages
//   src/slides.js      the slides below each other, zoom, which one is looked at
//   src/thumbnails.js  the list with small pictures of them
//   src/deck.js        reads the deck: slides, titles, notes, properties
//   src/hooks.js       what pptx-preview, which draws the slides, leaves out or gets wrong
//   src/chart.js       charts
//   src/agent-model.js what an agent can read and do
//   src/xml.js, src/elements.js, src/i18n.js
//
// CLAUDE.md says why things are as they are.

import { translatePage } from "./src/i18n.js";

translatePage();

// After that, because they make components of the kit, which take their texts at once.
const { startViewer } = await import("./src/viewer.js");
await import("./src/agent-model.js");
await startViewer();

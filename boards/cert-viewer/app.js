// Certificate Viewer: shows what is in a file with certificates, or in the certificate of a website.
//
//   src/viewer.js        where it comes from: a file, a request, or what the page has kept; toolbar and status bar
//   src/request.js       checks a request to show the certificate of a website
//   src/contents.js      what was read, as the things that the page lists
//   src/page.js          the list, the details and the messages, with persephone-ui-kit
//   src/certificate.js   what is seen of one certificate or request
//   src/password.js, src/elements.js, src/i18n.js
// cert-parser.js reads the bytes. index.html loads it, and the library it needs, before this file.
//
// CLAUDE.md says why things are as they are.

import { translatePage } from "./src/i18n.js";

translatePage();

// After that, because it makes components of the kit, which take their texts at once.
const { startViewer } = await import("./src/viewer.js");
await startViewer();

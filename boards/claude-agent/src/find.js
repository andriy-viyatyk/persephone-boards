// Finds a text in the open chat: with Ctrl+F, the button in the header, or after a search in all chats.
import { FindBar } from "../lib/ui-kit/advanced.js";
import { $ } from "./dom.js";

// A fault of the kit 0.1.0: one rule for the icons of tabs, which this board doesn't have, makes the browser go through
// the whole page each time an element is added: 50 ms in a chat of 200 answers, for every few words that arrive. Without
// it that takes 5 ms. To be deleted when the kit has repaired its `.pk-tab-icon:has(…)`.
for (const sheet of document.styleSheets) {
  const index = sheet.href?.endsWith("/advanced.css")
    ? [...sheet.cssRules].findIndex((rule) => rule.selectorText?.startsWith(".pk-tab-icon:has("))
    : -1;
  if (index >= 0) sheet.deleteRule(index);
}

const transcript = $("#transcript");
const bar = new FindBar({ target: transcript, shortcuts: document });
transcript.after(bar.mount());
$("#find").addEventListener("click", () => bar.open());

export const findInChat = (text) => bar.open(text);

// Agent Chat: a chat page for the agents of the board's service. This file starts the page; its parts are in src/.
import { fillIcons, startClearButtons, startTooltips, texts } from "./lib/ui-kit/core.js";
import { advancedTexts } from "./lib/ui-kit/advanced.js";
import { markdownTexts } from "./lib/ui-kit/markdown-viewer.js";

// The texts of the kit in the language of the page. They have to be there before the first component is made, and the
// parts of the page make theirs when they are loaded, so those are imported after this.
const kitTexts = (...names) => Object.fromEntries(names.map((name) => [name, t(`kit.${name}`)]));
Object.assign(texts, kitTexts("clear", "more", "moreNotifications", "noItems", "nothingFound", "resize", "search"), {
  cancel: t("cancel"),
  close: t("close"),
  loading: t("loading"),
});
Object.assign(advancedTexts, kitTexts("find", "foundOf", "nextMatch", "previousMatch"));
Object.assign(markdownTexts, kitTexts("backToText", "copied", "failed", "notCopied"), { copy: t("message.copy") });

applyI18n();
fillIcons();
startTooltips();
startClearButtons();
await import("./src/start.js");

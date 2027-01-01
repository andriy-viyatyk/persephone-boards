// Slash commands. Typing "/" lists the session's commands (skills, custom and built-in ones). Most run by sending them as
// a message, exactly as the terminal does. The terminal draws its own screens for a few of them, which the SDK does not
// have, so the board handles those itself.
import { List, Popover } from "../lib/ui-kit/core.js";
import { element } from "./dom.js";
import { composerBox, promptText, setPrompt, submit } from "./composer.js";
import { openEffortChoices, openModelChoices } from "./engine.js";
import { showContextPanel, showMcpPanel } from "./panels.js";
import { prefs, prefsRestored } from "./prefs.js";
import { control } from "./service.js";
import { renameSession } from "./session-menus.js";
import { clearSession } from "./sessions.js";
import { capabilities, current, sessionFor, state } from "./store.js";

function renameShownSession() {
  const { id, provider, cwd, title } = current;
  if (id) void renameSession(sessionFor(id, provider) || { id, provider, cwd, title });
}
/** `needs`: the capability of the engine. `anyArgs`: handled here also with arguments. */
const BOARD_COMMANDS = {
  mcp: { run: showMcpPanel, needs: "mcpPanel", anyArgs: true },
  model: { run: openModelChoices, needs: "modelSelection" },
  effort: { run: openEffortChoices, needs: "effortSelection" },
  context: { run: showContextPanel, needs: "contextUsage" },
  clear: { run: clearSession, needs: "sessionStore", anyArgs: true },
  rename: { run: renameShownSession, needs: "sessionStore" },
};
const isAvailable = (name) => Object.hasOwn(BOARD_COMMANDS, name) && Boolean(capabilities()[BOARD_COMMANDS[name].needs]);

/** What the board does itself for a typed command, or null when it goes to the session. */
export function boardCommandFor(text) {
  const [, name, args] = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text) || [];
  if (!name || !isAvailable(name)) return null;
  const command = BOARD_COMMANDS[name];
  return args?.trim() && !command.anyArgs ? null : command.run;
}

// The list is kept from the last live session, so the menu also works before the board connects.
void prefsRestored.then(() => {
  state.commands = prefs.read("commands", state.commands);
});
export async function refreshCommands(view) {
  if (!capabilities(view).slashCommands) return;
  try {
    const { commands } = await control(view, "commands");
    state.commands = commands || [];
    prefs.write("commands", state.commands);
  } catch {
    /* keep the list */
  }
}
function findCommands(query) {
  const byName = new Map(state.commands.map((command) => [command.name, command]));
  for (const name of Object.keys(BOARD_COMMANDS)) {
    if (isAvailable(name)) byName.set(name, { ...byName.get(name), name, description: t(`cmd.${name}`), isOfBoard: true });
  }
  const all = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  const begins = (command) => command.name.toLowerCase().startsWith(query);
  return [...all.filter(begins), ...all.filter((command) => !begins(command) && command.name.toLowerCase().includes(query))];
}

// ── The menu above the message box. The kit's Suggestions are only for an <input>; the focus stays in the message box here
// too, so the keys are handled by this page and the selected item is the one they have reached.
const MAX_ROWS = 10;
class CommandList extends List {
  /** What the command does stands behind its name. */
  showItem(row, item) {
    super.showItem(row, item);
    row.querySelector(".command-description")?.remove();
    row.querySelector(".pk-list-label").after(element("span", "command-description", item.command.description || ""));
  }
}
let list = null;
let found = [];
let index = 0;
const popover = new Popover({
  label: t("commands.title"),
  placement: "top-start",
  matchWidth: true,
  takesFocus: false,
  content: () => {
    const root = element("div", "commands");
    // The caret stays in the message box, and with it the menu.
    root.addEventListener("mousedown", (event) => event.preventDefault());
    list = new CommandList({ label: t("commands.title"), maxRows: MAX_ROWS, onChange: (value) => pick(value) });
    root.append(list.mount());
    return {
      root,
      mount: () => {
        root.style.width = `${composerBox.clientWidth}px`;
      },
      dispose: () => {
        list.dispose();
        list = null;
      },
    };
  },
});
export const hideCommandMenu = () => popover.close();
export function updateCommandMenu() {
  const match = /^\/(\S*)$/.exec(promptText());
  found = match && capabilities().slashCommands && !current?.selectedAgentId ? findCommands(match[1].toLowerCase()) : [];
  if (!found.length) {
    popover.close();
    return;
  }
  index = 0;
  if (!popover.isOpen) popover.open(composerBox);
  list.update({
    value: found[0].name,
    items: found.map((command) => ({
      value: command.name,
      label: `/${command.name}${command.argumentHint && !command.isOfBoard ? ` ${command.argumentHint}` : ""}`,
      command,
      tooltip: command.description,
      trailing: command.isOfBoard ? () => element("span", "pk-tag", t("board")) : undefined,
    })),
  });
}
function goTo(next) {
  index = (next + found.length) % found.length;
  list.update({ value: found[index].name });
  list.scrollTo(found[index].name);
}
/** Runs a command that needs no arguments; of one that takes some, and with Tab of every one, only the name is written. */
function pick(name, { onlyWrite = false } = {}) {
  const command = found.find((item) => item.name === name);
  if (!command) return;
  const takesArguments = command.argumentHint && !command.isOfBoard;
  setPrompt(onlyWrite || takesArguments ? `/${command.name} ` : `/${command.name}`);
  if (!onlyWrite && !takesArguments) void submit();
}
/** Returns whether the key was for the menu. */
export function commandMenuKey(event) {
  if (!popover.isOpen || event.isComposing) return false;
  const hasModifier = event.ctrlKey || event.metaKey || event.shiftKey;
  const actions = {
    ArrowDown: () => goTo(index + 1),
    ArrowUp: () => goTo(index - 1),
    Tab: () => pick(found[index].name, { onlyWrite: true }),
    Enter: hasModifier ? undefined : () => pick(found[index].name),
    Escape: hideCommandMenu,
  };
  const action = actions[event.key];
  if (!action) return false;
  action();
  event.preventDefault();
  event.stopPropagation();
  return true;
}

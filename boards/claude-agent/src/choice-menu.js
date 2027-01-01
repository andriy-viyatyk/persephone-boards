// A list of choices above a button, such as the models: each with a second line that explains it, the present one
// selected, and a note below all of them. The kit's Menu has neither the second line nor the note.
import { List, Popover } from "../lib/ui-kit/core.js";
import { element } from "./dom.js";
import { showError } from "./status.js";

const ROW_HEIGHT = 44; // for two lines
const MAX_ROWS = 8;
const MAX_ROWS_PLAIN = 12;
const WIDTH = 460;
const WIDTH_PLAIN = 200;

class ChoiceList extends List {
  /** Rows are used again for other items, so the second line is written each time. */
  showItem(row, item) {
    super.showItem(row, item);
    row.querySelector(".choice-description")?.remove();
    if (item.description) row.querySelector(".pk-list-label").after(element("span", "choice-description", item.description));
    row.classList.toggle("choice", Boolean(item.description));
  }
}

/**
 * Gives a button its choices; returns the popover. `load` is asked each time it opens, and may take its time. It returns
 * `choices`: { value, label, description, icon, disabled, run }, the present `value`, and a `note`; or undefined when
 * there is nothing to choose. Picking the present one does nothing.
 */
export function attachChoices(button, label, load) {
  let list, present;
  const root = element("div", "choices");
  const note = element("p", "choices-note");

  function show(answer) {
    if (!answer?.choices.length) {
      popover.close();
      return;
    }
    present = answer.value ?? null;
    const hasDescriptions = answer.choices.some((choice) => choice.description);
    root.style.width = `min(${hasDescriptions || answer.note ? WIDTH : WIDTH_PLAIN}px, 90vw)`;
    note.textContent = answer.note || "";
    note.hidden = !answer.note;
    list.update({
      loading: false,
      value: present,
      items: answer.choices.map((choice) => ({ tooltip: choice.description, ...choice })),
      maxRows: hasDescriptions ? MAX_ROWS : MAX_ROWS_PLAIN,
      rowHeight: hasDescriptions ? ROW_HEIGHT : undefined,
    });
  }
  function pick(choice) {
    popover.close();
    if (choice.value !== present) void Promise.resolve(choice.run()).catch((error) => showError(error.message));
  }

  const popover = new Popover({
    button,
    label,
    placement: "top-start",
    content: () => {
      list = new ChoiceList({ label, loading: true, selectable: false, onOpenItem: pick }); // one click takes it
      note.hidden = true;
      root.style.width = `${WIDTH_PLAIN}px`;
      return { root, mount: () => root.replaceChildren(list.mount(), note), dispose: () => list.dispose() };
    },
    onOpen: () => {
      const opened = list;
      Promise.resolve(load()).then(
        (answer) => {
          if (popover.isOpen && list === opened) {
            show(answer);
            list.focus();
          }
        },
        (error) => {
          popover.close();
          showError(error.message);
        },
      );
    },
  });
  return popover;
}

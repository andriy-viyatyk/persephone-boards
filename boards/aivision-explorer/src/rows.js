// A list whose rows have a second, lighter line.

import { List } from "../lib/ui-kit/core.js";

export class TwoLineList extends List {
    constructor(props) {
        super({ rowHeight: 46, scrollbar: "always", ...props });
    }

    showItem(row, item) {
        super.showItem(row, item);
        row.classList.add("av-two-lines");
        row.dataset.line = item.line; // drawn by style.css
    }
}

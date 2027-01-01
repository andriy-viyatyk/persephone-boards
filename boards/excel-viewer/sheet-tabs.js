// The sheets of the workbook as tabs in one line. When they don't fit, the line scrolls, and a menu has all of them.
// The kit has tabs below each other only (TabList), and a segmented control for up to five choices.

import { t } from "./i18n.js";
import { Menu } from "./lib/ui-kit/core.js";

export class SheetTabs {
    /**
     * @param {HTMLElement} strip the element with role="tablist"
     * @param {HTMLElement} menuButton shown while the tabs don't fit
     * @param {(name: string) => void} onChange the user has chosen another sheet
     */
    constructor(strip, menuButton, onChange) {
        this.strip = strip;
        this.menuButton = menuButton;
        this.onChange = onChange;
        this.names = [];
        this.value = null;

        new Menu({
            button: menuButton,
            placement: "top-start",
            search: t("kit.search"), // shown for more than 20
            items: () => this.names.map((name) => ({ label: name, selected: name === this.value, onClick: () => this.choose(name) })),
        });
        strip.addEventListener("click", (event) => {
            const tab = event.target.closest("[role=tab]");
            if (tab) this.choose(this.names[this.tabs.indexOf(tab)]);
        });
        strip.addEventListener("keydown", (event) => this.handleKey(event));
        // A mouse wheel turns up and down, and the line only goes sideways.
        strip.addEventListener("wheel", (event) => {
            if (event.deltaX || event.ctrlKey || strip.scrollWidth <= strip.clientWidth) return;
            event.preventDefault();
            strip.scrollLeft += event.deltaY;
        }, { passive: false });
        new ResizeObserver(() => this.showMenuButton()).observe(strip.parentElement);
    }

    get tabs() {
        return [...this.strip.children];
    }

    /** One sheet needs no tab. */
    show(names, value) {
        if (names !== this.names) {
            this.names = names;
            this.strip.replaceChildren(...(names.length > 1 ? names.map(createTab) : []));
        }
        this.value = value;
        this.tabs.forEach((tab, i) => {
            const isSelected = names[i] === value;
            tab.setAttribute("aria-selected", isSelected);
            tab.tabIndex = isSelected ? 0 : -1;
        });
        this.showMenuButton();
        this.tabs[names.indexOf(value)]?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    choose(name) {
        if (name !== this.value) this.onChange(name);
    }

    handleKey(event) {
        const at = this.names.indexOf(this.value);
        const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: this.names.length - 1 }[event.key];
        if (to === undefined || event.ctrlKey || event.altKey || event.metaKey) return;
        event.preventDefault();
        if (this.names[to] === undefined) return;
        this.choose(this.names[to]);
        this.tabs[to].focus();
    }

    showMenuButton() {
        // Measured as if the button weren't there, or it would come and go at one width.
        const room = this.strip.clientWidth + this.menuButton.offsetWidth;
        this.menuButton.hidden = this.strip.scrollWidth <= room;
    }
}

function createTab(name) {
    const tab = document.createElement("button");
    tab.className = "pk-button xl-tab";
    tab.dataset.variant = "quiet";
    tab.dataset.name = `sheet-${name}`;
    tab.setAttribute("role", "tab");
    const label = document.createElement("span");
    label.textContent = name;
    tab.append(label);
    return tab;
}

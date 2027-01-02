// Small things that several parts of the page need.

import { icon } from "../lib/ui-kit/core.js";

export const byId = (id) => document.getElementById(id);

export function element(tag, className = "", text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export function iconButton(name, title, onClick) {
    const button = element("button", "pk-icon-button");
    button.type = "button";
    button.title = title;
    button.setAttribute("aria-label", title);
    button.append(icon(name));
    button.addEventListener("click", onClick);
    return button;
}

/** A component of the kit with its label above it. */
export function field(label, makeControl) {
    const root = element("div", "pk-field");
    const name = element("span", "pk-field-label", label);
    const control = makeControl(name);
    root.append(name, control.root ? control.mount() : control);
    return { root, control };
}

export const hrefKey = (href) => window.AudioCatalog.normalizedHref(href);
export const fileName = (path) => String(path || "").split(/[\\/]/).pop();
export const titleOf = (track) => track.title || fileName(track.href);

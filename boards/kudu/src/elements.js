// Small things that several parts of the page need. What a server or a user has written is only ever set as text.

export const byId = (id) => document.getElementById(id);

export function element(tag, className = "", ...content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...content);
    return node;
}

/**
 * The width of a column that has only these texts in its cells, in the language of the user. The grid measures too, but only the rows
 * that are there at that moment. `more`: for what stands before the text.
 */
export function widthFor(texts, more = 0) {
    const context = document.createElement("canvas").getContext("2d");
    context.font = getComputedStyle(document.body).font;
    return Math.min(200, Math.ceil(Math.max(...texts.map((text) => context.measureText(text).width))) + more + 20);
}

// What the library and the board read from the XML of a deck.
//
// The library makes objects from it: { "a:p": { attrs, "a:r": [ … ] } }. One child is an object, several are an array, and texts still have
// their entities.

/** What lies at `path`, such as get(shape, "p:txBody", "a:p"). */
export const get = (node, ...path) => path.reduce((at, name) => at?.[name], node);

export const attribute = (node, name) => node?.attrs?.[name];

/** One, several or none: always an array. */
export const all = (node) => (node === undefined ? [] : Array.isArray(node) ? node : [node]);

const decoder = document.createElement("textarea"); // in it HTML is only a text

/** “R&amp;D” as “R&D”. */
export function decode(text) {
    if (typeof text !== "string") return "";
    if (!text.includes("&")) return text;
    decoder.innerHTML = text.replace(/^\n/, "\n\n"); // it swallows the first line break
    return decoder.value;
}

// ---- Files that the library doesn't read ----

export const parseXml = (text) => new DOMParser().parseFromString(text, "application/xml");

/** By the name without its prefix, which every program may choose. */
export const named = (node, name) => [...node.getElementsByTagName("*")].filter((element) => element.localName === name);

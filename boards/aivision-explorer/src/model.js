// The live model of the host, as an agent reaches it: one call at a time, each with a path. Nothing here draws anything.

const persephone = window.persephone;

/** The path of the root. An agent gets there without a path; the bridge needs one, so its value can't be read, only its descriptor. */
export const ROOT = "";

/** What `<path>.$describe` has returned, until the next refresh. */
const descriptors = new Map();
/** Paths of children that have only a value and no descriptor. */
const plainValues = new Set();

// ---- calls ----

const call = async (path, options) => persephone.call(path, ...(options ? [options] : []));

export const read = (path) => call(path);
export const invoke = (path, args) => call(path, { args });
export const assign = (path, value) => call(path, { value });
export const searchHelp = (query, limit) => call("helpSearch", { args: [query, limit] });
export const recentEvents = () => call("events.recent", { args: [] });
export const waitForEvent = () => call("events.wait", { args: [] });
export const eventsSince = (seq) => call("events.since", { args: [seq] });

export const errorText = (error) => error?.message || String(error);
/** The board may not read the model: the user has to allow it. */
export const isRefused = (error) => /untrusted|not trusted|trust (?:this )?board|board.*trust|trust gate|permission.*board|appScripting/i.test(errorText(error));

// ---- descriptors ----

export const knownDescriptor = (path) => descriptors.get(path);
export const isPlainValue = (path) => plainValues.has(path);

/** The descriptor of a node. Null for a child without one, which an agent gets as its value alone. */
export async function describe(path, { fresh = false } = {}) {
    if (!fresh && descriptors.has(path)) return descriptors.get(path);
    if (!fresh && plainValues.has(path)) return null;
    let descriptor;
    try {
        descriptor = await call(path ? path + ".$describe" : "$describe");
    } catch (error) {
        if (!/no AiVision descriptor/i.test(errorText(error))) throw error;
    }
    descriptors.delete(path);
    plainValues.delete(path);
    if (descriptor && typeof descriptor === "object" && typeof descriptor.kind === "string") descriptors.set(path, descriptor);
    else plainValues.add(path);
    return descriptors.get(path) ?? null;
}

/** Reads the descriptors of these nodes again and forgets all others. A node that is gone is forgotten too. */
export async function refreshDescriptors(paths) {
    const fresh = new Map([[ROOT, await call("$describe")]]);
    await Promise.all(
        paths.filter((path) => path !== ROOT && descriptors.has(path)).map((path) => call(path + ".$describe").then((descriptor) => fresh.set(path, descriptor), () => {})),
    );
    descriptors.clear();
    plainValues.clear();
    for (const [path, descriptor] of fresh) descriptors.set(path, descriptor);
}

/** The name of the host, for the root: the extension “Persephone Boards” has a model of VS Code. */
export const hostName = () => (descriptors.get(ROOT)?.kind === "VsCode" ? "VS Code" : "Persephone");
export const rootHas = (name) => Boolean(descriptors.get(ROOT)?.members?.some((member) => member.name === name));

// ---- what is in a node ----

/**
 * One thing in the model: { path, parentPath, label, kind: "node" | "property" | "method" | "help" | "unknown", summary, … }.
 * A member has its record as `member`, which says all that is known about a property or a method.
 */
export const rootPlace = () => ({ path: ROOT, label: "", kind: "node", summary: descriptors.get(ROOT)?.summary });

/** Names in the order of a dictionary, and [2] before [10]. */
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
export const sortedMembers = (descriptor) => [...(descriptor?.members ?? [])].sort((a, b) => byName(a.name, b.name));

export const memberPath = (parentPath, name) =>
    /^[A-Za-z_$][\w$]*$/.test(name) ? (parentPath ? `${parentPath}.${name}` : name) : `${parentPath}[${JSON.stringify(name)}]`;

/**
 * Its help, its live children in the order of the host, because [0], [1] … are often among them, and its members by name.
 * A child and a member may have the same path: then it is the child.
 */
export function placesIn(descriptor, parentPath) {
    const places = new Map();
    const add = (place) => places.has(place.path) || places.set(place.path, { ...place, parentPath });
    add({ path: parentPath ? parentPath + ".$help" : "$help", label: "$help", kind: "help" });
    for (const child of descriptor.children ?? []) {
        add({ path: child.path, label: child.segment.replace(/^\./, ""), kind: plainValues.has(child.path) ? "property" : "node", summary: child.summary, restricted: child.restricted });
    }
    for (const member of sortedMembers(descriptor)) add(placeOfMember(member, parentPath));
    return [...places.values()];
}

export function placeOfMember(member, parentPath) {
    const { name, summary, restricted, node, kind } = member;
    return { path: memberPath(parentPath, name), parentPath, label: name, kind: node ? "node" : kind === "method" ? "method" : "property", summary, restricted, member };
}

/**
 * Reading a path neither assigns nor invokes anything, so everything that is selected is read at once. The exception is a
 * property with a caution, which says that reading it does something: `pages[0].grouped` makes a page. In the record of a node the
 * caution is about what is in it, and reading the node is safe.
 */
export const readsAtOnce = (place) => ["node", "help"].includes(place.kind) || (place.kind === "property" && !place.member?.caution);
export const canRead = (place) => place.path !== ROOT && ["node", "help", "property", "unknown"].includes(place.kind);

/**
 * Finds a path of the help search in the model, and the nodes on the way to it: { place, nodes }. Such a path may have the
 * parentheses of a call, which would invoke the method, so they are taken away before anything else. What isn't found is a place
 * of the kind “unknown”.
 */
export async function locate(rawPath) {
    const path = rawPath.trim().replace(/\([^)]*\)/g, "");
    const withoutHelp = path.replace(/\.?\$(help|describe)$/, "");
    if (withoutHelp === ROOT && path !== "$help") return { place: rootPlace(), nodes: [] };
    return (await walkTo(path)) ?? (await walkTo(withoutHelp)) ?? { place: { path: withoutHelp, label: withoutHelp, kind: "unknown" }, nodes: [] };
}

async function walkTo(path) {
    const nodes = [];
    let at = ROOT;
    for (;;) {
        const descriptor = await describe(at).catch(() => null);
        if (!descriptor) return undefined;
        nodes.push(at);
        const places = placesIn(descriptor, at);
        const place = places.find((one) => one.path === path);
        if (place) return { place, nodes };
        const next = places.filter((one) => one.kind === "node" && path.startsWith(one.path) && /^[.[]/.test(path.slice(one.path.length))).sort((a, b) => b.path.length - a.path.length)[0];
        if (!next) return undefined;
        at = next.path;
    }
}

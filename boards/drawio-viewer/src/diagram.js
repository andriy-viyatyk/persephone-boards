// Reads the XML of a .drawio file: its pages, and the shapes and arrows on them.
//
// On the disk a page is often compressed (encodeURIComponent, deflate, base64). draw.io's library, which is loaded already, has the decoder.

const isObject = (node) => node?.nodeName === "object" || node?.nodeName === "UserObject";

/** An error with a `code`, for which the page has its own words. */
function unreadable(code, message) {
    return Object.assign(new Error(message), { code });
}

function parse(xml) {
    const root = new DOMParser().parseFromString(xml, "application/xml");
    return root.querySelector("parsererror") ? undefined : root;
}

/** The pages of a file: `{ number, name, id, xml, isCompressed, problem }`. A page with a `problem` can't be read; the others can. */
export function readDiagram(xml) {
    const file = parse(xml);
    if (!file) throw unreadable("xml", "The file is not valid XML.");
    const nodes = [...file.getElementsByTagName("diagram")];
    // Only one page, without a file around it, which draw.io opens too.
    if (!nodes.length && file.documentElement.nodeName === "mxGraphModel") nodes.push(file.documentElement);
    if (!nodes.length) throw unreadable("noDiagram", "The file contains no <diagram> page.");
    return nodes.map((node, i) => ({
        number: i + 1,
        name: (node.getAttribute("name") || "").trim() || `Page ${i + 1}`,
        id: node.getAttribute("id") || "",
        ...readBody(node),
    }));
}

function readBody(node) {
    const plain = node.nodeName === "mxGraphModel" ? node : node.getElementsByTagName("mxGraphModel")[0];
    if (plain) return { xml: new XMLSerializer().serializeToString(plain), isCompressed: false };
    const body = node.textContent.trim();
    if (!body) return { xml: "<mxGraphModel><root><mxCell id=\"0\"/><mxCell id=\"1\" parent=\"0\"/></root></mxGraphModel>", isCompressed: false };
    try {
        const xml = window.Graph.decompress(body);
        return { xml, isCompressed: true, problem: parse(xml)?.documentElement.nodeName === "mxGraphModel" ? undefined : "What is in it is no diagram." };
    } catch {
        return { xml: "", isCompressed: true, problem: "It can't be decompressed." };
    }
}

// ---- What is on a page ----

/** Puts `shapes`, `edges` and `byId` on a page, once. Shapes are in the order in which one reads them. */
export function readCells(page) {
    if (page.shapes) return page;
    Object.assign(page, { shapes: [], edges: [], byId: new Map() });
    if (page.problem) return page;
    const cells = [...parse(page.xml).getElementsByTagName("mxCell")].map(readCell);
    const byCellId = new Map(cells.map((cell) => [cell.id, cell]));
    // Besides its own text an arrow may have labels that can be moved. Each is a small shape that lies in it.
    for (const cell of cells) {
        const edge = cell.isShape && byCellId.get(cell.parent);
        if (!edge?.isEdge) continue;
        cell.isLabel = true;
        edge.text = [edge.text, cell.text].filter(Boolean).join("\n");
    }
    for (const cell of cells) {
        const { id, text, style, data } = cell;
        if (cell.isLabel) continue;
        if (cell.isShape) {
            const shape = { id, text, kind: shapeKind(style), style, data, geometry: placeOf(cell, byCellId), parentId: byCellId.get(cell.parent)?.isShape ? cell.parent : undefined };
            page.shapes.push(shape);
            page.byId.set(id, shape);
        } else if (cell.isEdge) {
            page.edges.push({ id, text, style, data, sourceId: cell.source, targetId: cell.target });
        }
    }
    // Down the page, then across. What lies within 40 pixels is one row.
    const row = ({ geometry }) => (geometry ? Math.round(geometry.y / 40) : 0);
    page.shapes.sort((a, b) => row(a) - row(b) || (a.geometry?.x ?? 0) - (b.geometry?.x ?? 0));
    for (const edge of page.edges) {
        edge.source = page.byId.get(edge.sourceId);
        edge.target = page.byId.get(edge.targetId);
    }
    return page;
}

/** A cell with properties of its own lies in an <object>, which then has the id and the label. */
function readCell(node) {
    const holder = isObject(node.parentNode) ? node.parentNode : undefined;
    const owner = holder ?? node;
    const data = Object.fromEntries([...(holder?.attributes ?? [])].filter(({ name, value }) => name !== "id" && name !== "label" && value !== "").map(({ name, value }) => [name, value]));
    return {
        id: owner.getAttribute("id") || node.getAttribute("id") || "",
        text: labelText(holder ? holder.getAttribute("label") : node.getAttribute("value")),
        style: node.getAttribute("style") || "",
        parent: node.getAttribute("parent") || "",
        source: node.getAttribute("source") || undefined,
        target: node.getAttribute("target") || undefined,
        isShape: node.getAttribute("vertex") === "1",
        isEdge: node.getAttribute("edge") === "1",
        geometry: node.getElementsByTagName("mxGeometry")[0],
        data: Object.keys(data).length ? data : undefined,
    };
}

/** On the page. In the file it is counted from the container that the shape is in. */
function placeOf(cell, byCellId) {
    if (!cell.geometry) return undefined;
    const number = (geometry, name) => Number(geometry?.getAttribute(name) || 0);
    let [x, y] = [0, 0];
    const seen = new Set(); // a damaged file may have a circle
    for (let at = cell; at?.isShape && !seen.has(at); at = byCellId.get(at.parent)) {
        seen.add(at);
        x += number(at.geometry, "x");
        y += number(at.geometry, "y");
    }
    return { x: Math.round(x), y: Math.round(y), width: Math.round(number(cell.geometry, "width")), height: Math.round(number(cell.geometry, "height")) };
}

/** The file has no kind of a shape, only its style: `shape=cylinder3;html=1;`, or `rhombus;html=1;`. */
function shapeKind(style) {
    const parts = style.split(";").map((part) => part.trim()).filter(Boolean);
    const value = (name) => parts.find((part) => part.startsWith(name + "="))?.slice(name.length + 1);
    const bare = parts.find((part) => !part.includes("="));
    if (value("shape")) return value("shape").replace(/^mxgraph\./, "");
    if (bare) return bare;
    return value("rounded") === "1" ? "rounded rectangle" : "rectangle";
}

/** A label may be HTML: `<b>API gateway</b><br>rate limiting`. This is what one reads, with its lines. */
function labelText(label) {
    if (!label) return "";
    if (!/[<&]/.test(label)) return label.trim();
    const broken = label.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr)>/gi, "\n");
    const { body } = new DOMParser().parseFromString(`<body>${broken}</body>`, "text/html");
    for (const unseen of body.querySelectorAll("script, style")) unseen.remove();
    return body.textContent
        .replaceAll("\u00a0", " ")
        .split("\n")
        .map((line) => line.trim())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

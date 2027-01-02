// Makes a picture of a page, with the export of draw.io's own library. The same picture is shown, copied and saved.

/** Around the shapes, in the picture. */
const MARGIN = 16;
/** What a canvas of Chromium can hold: one side, and all of it. */
const MOST_SIDE = 16384;
const MOST_PIXELS = 16384 * 16384;

const SAFE_ADDRESS = /^(?:#|data:image\/(?:png|gif|jpe?g|webp);)/i;
const ACTIVE = new Set(["script", "iframe", "object", "embed"]);

let stylesheet;

/**
 * A page of diagram.js as an SVG, which is the same wherever it is shown: `{ svg, src, width, height, places }`. `places` says where a cell was
 * drawn, by its id. Nothing when the page is empty.
 */
export function drawPage(page, pageCount) {
    const { Editor, Graph, mxUtils } = window;
    stylesheet ??= new Graph(document.createElement("div")).getStylesheet();
    const graph = Graph.createOffscreenGraph(stylesheet);
    const variable = graph.getGlobalVariable;
    const ofPage = { page: page.name, pagenumber: page.number, pagecount: pageCount };
    graph.getGlobalVariable = function (name) {
        return ofPage[name] ?? variable.apply(this, arguments);
    };
    graph.enableFlowAnimation = true;
    // Texts are measured while it is built, and only what is in the page has a size.
    document.body.append(graph.container);
    try {
        new Editor(true, null, null, graph).setGraphXml(mxUtils.parseXml(page.xml).documentElement);
        const bounds = graph.getGraphBounds();
        if (!bounds.width && !bounds.height) return undefined;

        // A diagram is made for white paper, whatever the theme is.
        const ground = !graph.background || graph.background === "none" ? "#ffffff" : graph.background;
        const node = graph.getSvg(ground, 1, MARGIN, false, null, true, null, null, null, null, null, "light");
        removeActive(node);
        const svg = new XMLSerializer().serializeToString(node);

        // As getSvg moves everything.
        const [right, down] = [Math.floor(MARGIN - bounds.x), Math.floor(MARGIN - bounds.y)];
        const places = new Map();
        graph.view.states.visit((_, state) => {
            // A turned shape needs more room. There is no box for one that isn't turned.
            const { x, y, width, height } = mxUtils.getBoundingBox(state, Number(state.style?.rotation) || 0) ?? state;
            places.set(state.cell.id, { x: x + right, y: y + down, width, height });
        });
        return { svg, src: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg), width: parseFloat(node.getAttribute("width")), height: parseFloat(node.getAttribute("height")), places };
    } finally {
        graph.container.remove();
        graph.destroy();
    }
}

/** draw.io has cleaned the labels already. This is for a saved file, which may be opened somewhere else: no addresses and nothing that runs. */
function removeActive(svg) {
    for (const node of svg.querySelectorAll("*")) {
        if (ACTIVE.has(node.localName.toLowerCase())) {
            node.remove();
            continue;
        }
        for (const { name, value } of [...node.attributes]) {
            const isAddress = /(?:^|:)href$|^src$/i.test(name);
            if (/^on/i.test(name) || (isAddress && !SAFE_ADDRESS.test(value.trim()))) node.removeAttribute(name);
        }
        if (node.localName === "a") node.replaceWith(...node.childNodes);
    }
}

/** A drawing as a PNG, `scale` times as large, or as large as it can be. */
export async function toPng({ src, width, height }, scale) {
    const image = new Image();
    image.src = src;
    await image.decode();
    const possible = Math.min(scale, MOST_SIDE / Math.max(width, height), Math.sqrt(MOST_PIXELS / (width * height)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(width * possible));
    canvas.height = Math.max(1, Math.floor(height * possible));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("The page is too large for a PNG.");
    return { blob, width: canvas.width, height: canvas.height };
}

/** A Blob as `data:…;base64,…`. */
export function toDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

export const toBase64 = async (blob) => (await toDataUrl(blob)).split(",")[1];

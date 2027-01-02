// A chart of a deck, as the numbers in it, and as the options of ECharts, which is in the library and draws it.

import { all, attribute, decode, get } from "./xml.js";

/** Kinds that are drawn, by the name of their element without “3D”. Others, such as a stock chart, stay empty. */
const KINDS = { lineChart: "line", areaChart: "line", barChart: "bar", pieChart: "pie", ofPieChart: "pie", doughnutChart: "pie", scatterChart: "scatter", bubbleChart: "scatter", radarChart: "radar" };

const valueOf = (node, name) => attribute(get(node, name), "val");
const isOn = (node, name) => get(node, name) !== undefined && !["0", "false"].includes(valueOf(node, name) ?? "1");

/** The days since 1900, in which a workbook has its dates. */
const dateText = (days) => new Date(Math.round((days - 25569) * 86400000)).toLocaleDateString(document.documentElement.lang, { timeZone: "UTC" });

/** The values that the chart has kept of its workbook, each at its place: one that is missing stays empty. */
function valuesOf(node, isText) {
    const cache = get(node, "c:strRef", "c:strCache") ?? get(node, "c:numRef", "c:numCache") ?? get(node, "c:multiLvlStrRef", "c:multiLvlStrCache") ?? get(node, "c:strLit") ?? get(node, "c:numLit");
    const points = all(get(cache, "c:pt") ?? all(get(cache, "c:lvl"))[0]?.["c:pt"]);
    const values = Array.from({ length: Number(valueOf(cache, "c:ptCount")) || points.length }, () => (isText ? "" : null));
    const isDate = isText && /[dmy]/i.test(String(get(cache, "c:formatCode") ?? "").replace(/"[^"]*"|\[[^\]]*\]|general/gi, ""));
    points.forEach((point, i) => {
        const value = decode(get(point, "c:v"));
        values[Number(attribute(point, "idx") ?? i)] = isDate ? dateText(Number(value)) : isText ? value : value === "" ? null : Number(Number(value).toPrecision(12)); // 20.399999999999999
    });
    return values;
}

const textOf = (rich) => all(get(rich, "a:p")).map((paragraph) => all(paragraph["a:r"]).map((run) => decode(run["a:t"])).join("")).join("\n");

function seriesOf(series) {
    const name = get(series, "c:tx");
    return {
        xml: series,
        name: valuesOf(name, true)[0] || decode(get(name, "c:v")),
        categories: valuesOf(get(series, "c:cat") ?? get(series, "c:xVal"), true),
        x: valuesOf(get(series, "c:xVal")),
        values: valuesOf(get(series, "c:val") ?? get(series, "c:yVal")),
    };
}

/** What a chart says: { title, parts }. A chart may have several parts, such as bars with a line over them. */
function readChart(node) {
    const chart = get(node.chartSpace, "c:chart");
    const plot = get(chart, "c:plotArea") ?? {};
    const parts = Object.entries(plot).flatMap(([name, xml]) => {
        const kind = name.replace("c:", "").replace("3D", "");
        return kind.endsWith("Chart") ? all(xml).map((each) => ({ kind, type: KINDS[kind], xml: each, series: all(each["c:ser"]).map(seriesOf) })) : [];
    });
    const series = parts.flatMap((each) => each.series);
    const title = textOf(get(chart, "c:title", "c:tx", "c:rich"));
    return { chart, plot, parts, series, title: title || (!isOn(chart, "c:autoTitleDeleted") && series.length === 1 ? series[0].name : "") };
}

export const isDrawn = (node) => readChart(node).parts.some(({ type }) => type);

/** For an agent, and for nobody who looks at the slide. */
export function chartData(node) {
    const { title, series, parts } = readChart(node);
    const isPoints = parts.some(({ type }) => type === "scatter");
    return {
        title,
        kind: parts.map(({ kind }) => kind.replace("Chart", "")).join(" + "),
        categories: isPoints ? [] : (series.find(({ categories }) => categories.length)?.categories ?? []),
        series: series.map(({ name, values, x }) => (isPoints ? { name, x, values } : { name, values })),
    };
}

// ---- The options of ECharts ----

const isPercent = (format) => /%/.test(attribute(format, "formatCode") ?? "");
const percent = (value) => `${Math.round(value * 100)}%`;

/** Of the texts of a part, when it has its own size. */
const sizeOf = (xml, otherwise) => {
    const size = Number(attribute(get(xml, "c:txPr", "a:p", "a:pPr", "a:defRPr"), "sz")) / 100;
    return size ? Math.min(24, Math.max(6, size)) : otherwise;
};

function axisOf(xml, chartSize) {
    const fontSize = sizeOf(xml, chartSize);
    const scaling = get(xml, "c:scaling");
    const number = (name) => (valueOf(scaling, name) === undefined ? undefined : Number(valueOf(scaling, name)));
    const name = textOf(get(xml, "c:title", "c:tx", "c:rich"));
    return {
        id: valueOf(xml, "c:axId"),
        show: !isOn(xml, "c:delete"),
        inverse: valueOf(scaling, "c:orientation") === "maxMin",
        min: number("c:min"),
        max: number("c:max"),
        name,
        nameLocation: "middle",
        nameGap: fontSize * 2.4,
        splitLine: { show: get(xml, "c:majorGridlines") !== undefined, lineStyle: { color: "#d9d9d9" } },
        axisLabel: { show: valueOf(xml, "c:tickLblPos") !== "none", fontSize, color: "inherit", formatter: isPercent(get(xml, "c:numFmt")) ? percent : undefined },
    };
}

/** What stands at the values, if anything does. */
function labelsOf(part, series, chartSize) {
    const own = get(series.xml, "c:dLbls") ?? get(part.xml, "c:dLbls");
    const shown = ["c:showCatName", "c:showVal", "c:showPercent"].filter((name) => isOn(own, name));
    if (!shown.length || isOn(own, "c:delete")) return { show: false };
    const asPercent = isPercent(get(own, "c:numFmt"));
    return {
        show: true,
        fontSize: sizeOf(own, chartSize),
        position: part.type !== "bar" ? undefined : /stacked/i.test(valueOf(part.xml, "c:grouping")) ? "inside" : valueOf(part.xml, "c:barDir") === "bar" ? "right" : "top",
        color: "inherit",
        formatter: ({ name, value, percent: part }) =>
            shown.map((each) => (each === "c:showCatName" ? name : each === "c:showPercent" ? `${Math.round(part)}%` : asPercent ? percent(value) : `${Array.isArray(value) ? value[1] : (value ?? "")}`)).join("\n"),
    };
}

/** Called by the library when it draws the chart. */
export function chartOptions(node) {
    const { colorOf } = window.pptxPreview;
    const { chart, plot, parts, series, title } = readChart(node);
    const slide = node.ctx;
    const fillOf = (shape) => colorOf(get(shape, "a:solidFill") ?? all(get(shape, "a:gradFill", "a:gsLst", "a:gs"))[0], slide.theme, slide);
    const accent = (i) => colorOf({ "a:schemeClr": { attrs: { val: `accent${(i % 6) + 1}` } } }, slide.theme, slide);
    const fontSize = sizeOf(node.chartSpace, 10);
    const color = fillOf(get(node.chartSpace, "c:txPr", "a:p", "a:pPr", "a:defRPr")) || colorOf({ "a:schemeClr": { attrs: { val: "tx1" } } }, slide.theme, slide) || "#404040";

    const isPie = parts.some(({ type }) => type === "pie");
    const isRadar = parts.some(({ type }) => type === "radar");
    const isScatter = parts.some(({ type }) => type === "scatter");
    const isLying = parts.some(({ xml }) => valueOf(xml, "c:barDir") === "bar");
    const categories = series.find((each) => each.categories.length)?.categories ?? series[0]?.values.map((_, i) => String(i + 1)) ?? [];
    const valueAxes = all(plot["c:valAx"]).map((axis) => ({ ...axisOf(axis, fontSize), type: "value" }));
    const options = { animation: false, silent: true, textStyle: { color, fontSize, fontFamily: getFont(slide) }, series: [], color: [] };

    let count = 0;
    for (const part of parts.filter(({ type }) => type)) {
        const grouping = valueOf(part.xml, "c:grouping");
        const stack = /stacked/i.test(grouping) ? `${part.kind} ${all(part.xml["c:axId"]).map((axis) => attribute(axis, "val"))}` : undefined;
        const isShare = grouping === "percentStacked";
        const axis = Math.max(0, valueAxes.findIndex(({ id }) => all(part.xml["c:axId"]).some((each) => attribute(each, "val") === id)));
        // A pie has one series, also when the deck has more; a ring has them around each other.
        const drawn = part.type === "pie" && part.kind !== "doughnutChart" ? part.series.slice(0, 1) : part.series;
        for (const each of drawn) {
            const shape = get(each.xml, "c:spPr");
            const fill = (part.type === "line" && part.kind !== "areaChart" && fillOf(get(shape, "a:ln"))) || fillOf(shape) || accent(Number(valueOf(each.xml, "c:idx") ?? count));
            options.color.push(fill);
            count++;
            const common = { type: part.type, name: each.name || " ", label: labelsOf(part, each, fontSize) };
            if (part.type === "pie") {
                const points = new Map(all(each.xml["c:dPt"]).map((point) => [Number(valueOf(point, "c:idx")), fillOf(get(point, "c:spPr"))]));
                const rings = drawn.length;
                const at = drawn.indexOf(each);
                const size = title ? 68 : 75;
                const hole = part.kind === "doughnutChart" ? (Number(valueOf(part.xml, "c:holeSize")) || 50) * (size / 100) : 0;
                options.series.push({
                    ...common,
                    radius: [`${hole + ((size - hole) * at) / rings}%`, `${hole + ((size - hole) * (at + 1)) / rings}%`],
                    center: ["50%", title ? "55%" : "50%"],
                    startAngle: 90 - (Number(valueOf(part.xml, "c:firstSliceAng")) || 0),
                    labelLine: { length: 6, length2: 6 },
                    data: each.values.map((value, i) => ({ name: each.categories[i] || String(i + 1), value, itemStyle: { color: points.get(i) || accent(i), borderColor: "#fff", borderWidth: 1 } })).filter(({ value }) => value !== null),
                });
            } else if (part.type === "radar") {
                options.series.push({ ...common, data: [{ name: each.name, value: each.values }], symbol: "none", areaStyle: valueOf(part.xml, "c:radarStyle") === "filled" ? { opacity: 0.5 } : undefined });
            } else if (part.type === "scatter") {
                const isLine = part.kind === "scatterChart" && valueOf(part.xml, "c:scatterStyle") !== "lineMarker" ? true : Boolean(get(shape, "a:ln")) && get(shape, "a:ln", "a:noFill") === undefined;
                const sizes = valuesOf(get(each.xml, "c:bubbleSize"));
                const largest = Math.max(...sizes, 1);
                options.series.push({
                    ...common,
                    type: isLine ? "line" : "scatter",
                    smooth: isOn(each.xml, "c:smooth"),
                    symbolSize: sizes.length ? (_, { dataIndex }) => 40 * Math.sqrt(Math.max(0, sizes[dataIndex]) / largest) : 7,
                    data: each.values.map((value, i) => [each.x[i] ?? i + 1, value]),
                });
            } else {
                const totals = isShare && each.values.map((_, i) => part.series.reduce((total, { values }) => total + Math.abs(values[i] ?? 0), 0));
                options.series.push({
                    ...common,
                    stack,
                    z: part.kind === "areaChart" ? 1 : part.type === "bar" ? 2 : 3, // a line lies over the bars
                    [isLying ? "xAxisIndex" : "yAxisIndex"]: axis,
                    areaStyle: part.kind === "areaChart" ? { opacity: 1 } : undefined,
                    smooth: isOn(each.xml, "c:smooth"),
                    symbol: part.kind === "areaChart" || valueOf(get(each.xml, "c:marker"), "c:symbol") === "none" ? "none" : "circle",
                    barCategoryGap: `${(100 * (Number(valueOf(part.xml, "c:gapWidth")) || 150)) / ((Number(valueOf(part.xml, "c:gapWidth")) || 150) + 100)}%`,
                    data: totals ? each.values.map((value, i) => (totals[i] ? (value ?? 0) / totals[i] : 0)) : each.values,
                });
                if (isShare && valueAxes[axis]) Object.assign(valueAxes[axis], { max: 1, axisLabel: { ...valueAxes[axis].axisLabel, formatter: percent } });
            }
        }
    }

    if (isRadar) {
        const most = Math.max(...series.flatMap(({ values }) => values), 1);
        options.radar = { indicator: categories.map((name) => ({ name, max: most })), axisName: { color: "inherit", fontSize }, splitArea: { show: false }, center: ["50%", "54%"], radius: "65%" };
    } else if (isScatter) {
        options.xAxis = valueAxes[0] ?? { type: "value" };
        options.yAxis = valueAxes[1] ?? { type: "value" };
    } else if (!isPie && series.length) {
        const category = { ...axisOf(all(plot["c:catAx"] ?? plot["c:dateAx"])[0], fontSize), type: "category", data: categories, boundaryGap: parts.some(({ type }) => type === "bar") || parts.every(({ kind }) => kind !== "areaChart") };
        options[isLying ? "yAxis" : "xAxis"] = category;
        options[isLying ? "xAxis" : "yAxis"] = valueAxes.length ? valueAxes : [{ type: "value" }];
    }

    const legend = get(chart, "c:legend");
    const place = legend && (valueOf(legend, "c:legendPos") ?? "r");
    const legendSize = sizeOf(legend, fontSize);
    const text = legendSize * 2.2;
    const top = title ? fontSize * 1.2 * 1.3 * title.split("\n").length + 14 : 8;
    if (title) options.title = { text: title, left: "center", top: 4, textStyle: { color, fontSize: fontSize * 1.2, fontWeight: "normal", fontFamily: getFont(slide) } };
    if (place) {
        const across = place === "t" || place === "b";
        options.legend = { orient: across ? "horizontal" : "vertical", [{ t: "top", b: "bottom", l: "left" }[place] ?? "right"]: place === "t" ? top : 4, itemWidth: legendSize, itemHeight: legendSize * 0.7, textStyle: { color, fontSize: legendSize } };
        Object.assign(options.legend, across ? { left: "center" } : { top: "middle" });
    }
    const names = isPie ? categories : series.map(({ name }) => name);
    const beside = Math.min(node.extend.w * 0.35, Math.max(0, ...names.map((name) => name.length)) * legendSize * 0.55 + legendSize * 2.5);
    options.grid = {
        containLabel: true,
        top: top + (place === "t" ? text : 0),
        bottom: 6 + (place === "b" ? text : 0) + (options.xAxis?.name || options.xAxis?.[0]?.name ? text : 0),
        left: 8 + (place === "l" ? beside : 0) + (options.yAxis?.name || options.yAxis?.[0]?.name ? text : 0),
        right: 12 + (place === "r" || place === "tr" ? beside : 0),
    };
    return options;
}

/** ECharts measures its texts, so it wants a real name and no variable. */
const getFont = (slide) => decode(attribute(get(slide.theme?.source, "a:theme", "a:themeElements", "a:fontScheme", "a:minorFont", "a:latin"), "typeface")) || "Calibri";

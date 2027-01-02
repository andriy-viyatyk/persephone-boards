// The tokens of each day, Claude Code and Codex on top of each other: the last 60 days that have any.

import { agentElement, agentLabel, byId, element, formatTokens, localDay, tokenTotal } from "./format.js";
import { t } from "./i18n.js";

const MAX_DAYS = 60;
const AGENTS = ["claude", "codex"];

const bars = byId("chart");

byId("chartLegend").append(...AGENTS.map((format) => agentElement({ format })));

/** `headers`: the sessions that are counted. */
export function showChart(headers) {
    const days = new Map();
    for (const header of headers) {
        if (!header.start || !AGENTS.includes(header.format)) continue;
        const day = localDay(header.start);
        if (!days.has(day)) days.set(day, { claude: 0, codex: 0 });
        days.get(day)[header.format] += tokenTotal(header.tokens);
    }
    const shown = [...days].sort(([a], [b]) => (a < b ? -1 : 1)).slice(-MAX_DAYS);
    const highest = Math.max(0, ...shown.map(([, tokens]) => tokens.claude + tokens.codex));

    bars.replaceChildren(
        ...shown.map(([day, tokens]) => {
            const column = element("div", "log-chart-day");
            column.title = [day, ...AGENTS.filter((agent) => tokens[agent]).map((agent) => `${agentLabel(agent)} ${formatTokens(tokens[agent])}`)].join("\n");
            for (const agent of AGENTS) {
                if (!tokens[agent]) continue;
                const bar = element("div");
                bar.dataset.agent = agent;
                bar.style.height = `${(tokens[agent] / highest) * 100}%`;
                column.prepend(bar); // the first agent at the bottom
            }
            return column;
        }),
    );
    // A few days don't stretch over the whole width, but there is room for the dates below them.
    byId("chartPlot").style.maxWidth = `${Math.max(shown.length > 1 ? 190 : 80, shown.length * 28)}px`;
    byId("chartPeak").textContent = highest ? t("logs.chart.peak", { count: formatTokens(highest) }) : "";
    byId("chartFirst").textContent = shown.length > 1 ? shown[0][0] : "";
    byId("chartLast").textContent = shown.at(-1)?.[0] ?? "";
}

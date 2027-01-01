// The dialogs of /mcp and /context, which the terminal draws itself.
import { Dialog } from "../lib/ui-kit/core.js";
import { disclosure, dot, element, formatTokens, spinner, textButton } from "./dom.js";
import { control } from "./service.js";
import { ensureLive } from "./sessions.js";
import { showError } from "./status.js";
import { capabilities, current } from "./store.js";

const WIDTH = 680;
const problem = (error) => {
  const node = element("p", "message-bar", error?.message || String(error));
  node.dataset.tone = "danger";
  return node;
};
function table(rows) {
  const node = element("table", "panel-table");
  node.append(...rows);
  return node;
}
function row(name, ...numbers) {
  const node = element("tr"),
    first = element("td");
  first.append(name);
  node.append(first, ...numbers.map((number) => element("td", "number", number)));
  return node;
}

/** Opens a dialog with what the running session answers. It acts on the view that is shown when it opens. */
async function openPanel(title, action, render) {
  const view = current;
  const body = element("div", "panel");
  const loading = element("p", "muted");
  loading.append(spinner(), ` ${t("loading")}`);
  body.append(loading);
  const dialog = new Dialog({ title, content: body, width: WIDTH, buttons: [{ label: t("close") }] });
  dialog.open();
  const panel = { dialog, view, body };
  try {
    if (!(await ensureLive(view))) throw new Error(view.error || t("noLiveSession"));
    const answer = await control(view, action);
    if (dialog.isOpen) render(panel, answer);
  } catch (error) {
    body.replaceChildren(problem(error));
  }
  return panel;
}

// ── /mcp: the servers with their state, and the actions that the terminal offers ──
/** Some servers (claude.ai connectors) load a few seconds after the session starts, so the open panel reads them again. */
const MCP_REFRESH_MS = 3000;
const MCP_TONES = { connected: "success", failed: "danger", "needs-auth": "warning" };
let isMcpActionRunning = false;

export async function showMcpPanel() {
  if (!capabilities().mcpPanel) return;
  const panel = await openPanel(t("mcpServers"), "mcp-status", renderMcp);
  while (panel.dialog.isOpen) {
    await new Promise((resolve) => setTimeout(resolve, MCP_REFRESH_MS));
    if (!panel.dialog.isOpen || isMcpActionRunning || !panel.view.live) continue;
    const answer = await control(panel.view, "mcp-status").catch(() => null);
    if (answer && panel.dialog.isOpen && !isMcpActionRunning) renderMcp(panel, answer);
  }
}
/** Without a new `message` the last one stays; so do the lists of tools that are open. */
function renderMcp(panel, { servers = [] }, message = panel.message) {
  const { view, body } = panel;
  panel.message = message;
  const open = new Set([...body.querySelectorAll("details[open]")].map((node) => node.dataset.server));
  const run = async (button, request) => {
    for (const other of body.querySelectorAll("button")) other.disabled = true;
    button.replaceChildren(spinner(), t("applying"));
    isMcpActionRunning = true;
    let answer = { servers },
      next = null;
    try {
      answer = await request();
      if (answer.url) {
        void Promise.resolve(persephone.openRawLink(answer.url)).catch(() => {});
        next = element("p", "message-bar", t("mcpAuthOpened", { server: button.dataset.server }));
      }
    } catch (error) {
      next = problem(error);
    } finally {
      isMcpActionRunning = false;
    }
    renderMcp(panel, answer, next);
  };
  const serverView = (server) => {
    const node = element("section", "mcp-server"),
      head = element("div", "mcp-head"),
      isDisabled = server.status === "disabled";
    const stateLabel = t(`mcpStatus.${server.status}`);
    const action = (label, name, args) => {
      const button = textButton(label, () => void run(button, () => control(view, name, { server: server.name, ...args })), {
        size: "small",
      });
      button.dataset.server = server.name;
      return button;
    };
    const buttons = element("span", "buttons");
    if (server.status === "needs-auth") buttons.append(action(t("authenticate"), "mcp-authenticate"));
    if (!isDisabled) buttons.append(action(t("reconnect"), "mcp-reconnect"));
    buttons.append(action(t(isDisabled ? "enable" : "disable"), "mcp-toggle", { enabled: isDisabled }));
    const sign = server.status === "pending" ? spinner() : dot(MCP_TONES[server.status]);
    head.append(
      sign,
      element("strong", "", server.name),
      element("span", "muted", stateLabel.startsWith("mcpStatus.") ? server.status : stateLabel),
      buttons,
    );
    node.append(head);
    const facts = [server.scope && t("mcpScope", { scope: server.scope }), server.transport, server.host, server.info]
      .filter(Boolean)
      .join(" · ");
    if (facts) node.append(element("div", "muted", facts));
    if (server.error) node.append(element("div", "danger-text", server.error));
    if (server.tools?.length) {
      const tools = disclosure("", {
        label: t("mcpTools", { count: server.tools.length }),
        body: element("div", "disclosure-text", server.tools.join(", ")),
      }).root;
      tools.dataset.server = server.name;
      tools.open = open.has(server.name);
      node.append(tools);
    }
    return node;
  };
  body.replaceChildren(...[message].filter(Boolean), ...(servers.length ? servers.map(serverView) : [element("p", "muted", t("mcpNone"))]));
}

// ── /context: what fills the context window, as a bar and a table ──────────
export async function showContextPanel() {
  if (!capabilities().contextUsage) return;
  if (!current.channel && !current.id) {
    showError(t("contextNeedsSession"));
    return;
  }
  await openPanel(t("contextUsage"), "context", renderContext);
}
/** Every category has a colour of its own, far from that of its neighbour; what isn't used is grey or has none. */
function categoryColor({ kind }, index) {
  if (kind === "free") return "transparent";
  if (kind === "deferred" || kind === "buffer")
    return `color-mix(in srgb, var(--pk-text-muted) ${kind === "buffer" ? 60 : 35}%, transparent)`;
  return `hsl(${(index * 57 + 200) % 360} 55% 55%)`;
}
function renderContext({ body }, { usage }) {
  const max = usage.maxTokens || 1;
  const percentOf = (tokens) => (tokens / max) * 100;
  const bar = element("div", "context-bar");
  const rows = usage.categories.map((category, index) => {
    const isUsed = category.kind !== "free" && category.kind !== "deferred";
    const color = categoryColor(category, index);
    if (isUsed && category.tokens) {
      const segment = element("span");
      Object.assign(segment.style, { width: `${Math.max(0.4, percentOf(category.tokens))}%`, background: color });
      segment.title = `${category.name}: ${formatTokens(category.tokens)}`;
      bar.append(segment);
    }
    const name = element("span"),
      swatch = element("span", "swatch");
    swatch.style.background = color;
    name.append(swatch, category.name);
    if (category.kind === "deferred") name.title = t("deferred");
    const node = row(name, formatTokens(category.tokens), `${percentOf(category.tokens).toFixed(1)}%`);
    node.classList.toggle("muted", !isUsed);
    return node;
  });
  const { autoCompact, autoCompactThreshold, skills, agents } = usage;
  const compaction = !autoCompact
    ? t("autoCompactOff")
    : autoCompactThreshold
      ? t("autoCompactAt", { threshold: formatTokens(autoCompactThreshold) })
      : t("autoCompactOn");
  const more = [
    skills && t("skillsLine", { count: skills.count, tokens: formatTokens(skills.tokens) }),
    agents?.count && t("agentsLine", { count: agents.count, tokens: formatTokens(agents.tokens) }),
  ]
    .filter(Boolean)
    .join(" · ");
  const section = (title, entries) =>
    entries.length
      ? [
          disclosure("", {
            label: `${title} (${entries.length})`,
            body: table(entries.map(([name, tokens]) => row(name, formatTokens(tokens)))),
          }).root,
        ]
      : [];
  const summary = {
    model: usage.model || t("model"),
    used: formatTokens(usage.totalTokens),
    max: formatTokens(usage.maxTokens),
    percent: usage.percentage,
  };
  body.replaceChildren(
    element("p", "", t("contextSummary", summary)),
    bar,
    table(rows),
    element("p", "muted", compaction),
    ...(more ? [element("p", "muted", more)] : []),
    ...section(
      t("memoryFiles"),
      usage.memoryFiles.map((file) => [file.path, file.tokens]),
    ),
    ...section(
      t("mcpToolsTitle"),
      [...usage.mcpTools]
        .sort((a, b) => b.tokens - a.tokens)
        .map((tool) => [[tool.name, tool.server].filter(Boolean).join(" · "), tool.tokens]),
    ),
  );
}

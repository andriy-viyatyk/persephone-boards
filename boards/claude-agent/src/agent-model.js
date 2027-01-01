// What agents see of this board at pages[id].editor.app (AI Vision): the sessions, and the saved profiles.
import { NEW_PROFILE, PROFILE_COLORS, PROFILE_KEYS, applyProfiles, profileRequest } from "./profiles.js";
import { prefsRestored } from "./prefs.js";
import { resolveSession } from "./sessions.js";
import { cleanSessionTitle, splitAgentChatInstructions, state, stripAgentChatInstructions, viewFor, viewKey, views } from "./store.js";
import { isWakeSession, sendUnseen, wakeLog } from "./wake.js";

const PROFILE_MODES = [
  { id: "read-only", summary: "Permits read-classified tools and denies other actions." },
  { id: "ask", summary: "Requests approval for non-read actions." },
  { id: "auto-edit", summary: "Allows file writes inside the working directory and requests approval for other non-read actions." },
  { id: "full-auto", summary: "Allows all classified actions." },
];
const profileItem = (profile) => profile && Object.fromEntries(["id", ...PROFILE_KEYS].map((key) => [key, profile[key]]));
const profileItemDescriptor = {
  kind: "AgentProfile",
  summary: "A saved Agent Chat profile. id is its stable service key; permissionMode controls the invited agent's classified actions.",
  members: [
    ...["id", ...PROFILE_KEYS].map((name) => ({
      name,
      kind: "property",
      summary:
        name === "permissionMode"
          ? "Permission preset: read-only permits read-classified tools; ask requests approval for non-read actions; auto-edit allows working-directory file writes and requests approval for other non-read actions; full-auto allows all classified actions."
          : name === "color"
            ? "Joined-agent main-chat message background color: red, orange, yellow, green, teal, blue, purple, pink, or empty for none."
            : name === "cwd"
              ? "Working folder for the invited agent: an absolute existing folder, or empty to share the chat's folder. A folder lets a chat in one project invite an agent that works in another project, with that project's CLAUDE.md / AGENTS.md."
              : `Saved profile ${name}.`,
    })),
  ],
  summarize: () => ({}),
};
const profileNode = (profile) => {
  const get = () => state.profiles.find((item) => item.id === profile.id);
  const node = { aiVision: { ...profileItemDescriptor, summarize: () => profileItem(get()) } };
  for (const key of ["id", ...PROFILE_KEYS]) Object.defineProperty(node, key, { enumerable: true, get: () => get()?.[key] });
  return node;
};
const profilesNode = {
  aiVision: {
    kind: "AgentProfiles",
    summary: "Saved Agent Chat profiles, indexed by zero-based position or stable profile id.",
    members: [{ name: "count", kind: "property", summary: "Number of saved profiles." }],
    index: (key) => {
      const profile = typeof key === "number" ? state.profiles[key] : state.profiles.find((item) => item.id === String(key));
      return profile ? profileNode(profile) : undefined;
    },
    summarize: () => ({
      count: state.profiles.length,
      profiles: state.profiles.map(({ id, name, roleTitle }) => ({ id, name, roleTitle })),
    }),
  },
  get count() {
    return state.profiles.length;
  },
};
/** As profileRequest(), but the reason of the service is the message of the error. */
async function profileAgentRequest(action, fields = {}) {
  try {
    return await profileRequest(action, fields);
  } catch (error) {
    throw new Error(error.detail || error.message, { cause: error });
  }
}
async function currentProfileData() {
  const response = await profileAgentRequest("get");
  applyProfiles(response);
  return response;
}
function requireProfileFields(value, label, allowId = false) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  const unknown = Object.keys(value).filter((key) => !PROFILE_KEYS.includes(key) && !(allowId && key === "id"));
  if (unknown.length) throw new Error(`Unknown profile field${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}.`);
}
function savedProfile(response, id) {
  const profile = response.profiles?.find((item) => item.id === (response.selectedId || id));
  if (!profile) throw new Error("The profile service did not return the saved profile.");
  return profileItem(profile);
}
async function createProfile(fields) {
  requireProfileFields(fields, "fields");
  const profile = { id: crypto.randomUUID(), ...NEW_PROFILE, ...fields };
  if (![profile.name, profile.roleTitle, profile.instructions, profile.summary].every((value) => typeof value === "string" && value.trim()))
    throw new Error("name, roleTitle, instructions, and summary are required.");
  const response = await profileAgentRequest("save", { profile });
  applyProfiles(response);
  return savedProfile(response, profile.id);
}
async function updateProfile(id, patch) {
  if (typeof id !== "string" || !id) throw new Error("id must be a non-empty profile id.");
  requireProfileFields(patch, "patch", true);
  if (Object.hasOwn(patch, "id")) throw new Error("Profile id cannot be changed.");
  const latest = await currentProfileData(),
    original = latest.profiles?.find((profile) => profile.id === id);
  if (!original) throw new Error(`Profile '${id}' is unavailable.`);
  const response = await profileAgentRequest("save", { profile: { ...original, ...patch, id } });
  applyProfiles(response);
  return savedProfile(response, id);
}
async function duplicateProfile(id) {
  if (typeof id !== "string" || !id) throw new Error("id must be a non-empty profile id.");
  const response = await profileAgentRequest("duplicate", { profileId: id });
  applyProfiles(response);
  return savedProfile(response, response.selectedId);
}
async function deleteProfile(id) {
  if (typeof id !== "string" || !id) throw new Error("id must be a non-empty profile id.");
  const latest = await currentProfileData();
  if (!latest.profiles?.some((profile) => profile.id === id)) throw new Error(`Profile '${id}' is unavailable.`);
  const response = await profileAgentRequest("delete", { profileId: id });
  applyProfiles(response);
  return id;
}
const sessionSends = new Set();
function knownSession(id, provider) {
  if (typeof id !== "string" || !id) throw new Error("sessionId must be a non-empty string.");
  const matches = [...state.allSessions, ...views].filter((item) => item.id === id && (!provider || item.provider === provider));
  const providers = new Set(matches.map((item) => item.provider));
  if (!matches.length) throw new Error(`Session '${id}' is unavailable.`);
  if (providers.size > 1) throw new Error(`Session '${id}' is ambiguous; specify options.provider.`);
  return matches[0];
}
function sessionTimeout(value) {
  if (value === undefined) return 300000;
  if (!Number.isFinite(value) || value < 0) throw new Error("timeoutMs must be a non-negative number.");
  return value;
}
async function waitSession(view, timeout) {
  const deadline = Date.now() + sessionTimeout(timeout);
  while (view?.channel && (view.busy || view.wakePending) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  if (view && (view.busy || view.wakePending)) return { status: "timeout", reply: view.turnReply || "" };
  if (view?.turnError) return { status: "error", reply: view.turnReply || "", error: view.turnError };
  return { status: "idle", reply: view?.turnReply || "" };
}
async function waitTurn(outcome, timeout) {
  const deadline = Date.now() + timeout;
  while (!outcome.done && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  if (!outcome.done) return { status: "timeout", reply: outcome.reply || "" };
  return outcome.error
    ? { status: "error", reply: outcome.reply || "", error: outcome.error }
    : { status: "idle", reply: outcome.reply || "" };
}
async function sendSession(id, text, options = {}) {
  await prefsRestored;
  if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("options must be an object.");
  if (typeof text !== "string" || !text.trim()) throw new Error("text must be a non-empty string.");
  if (options.speaker !== undefined && typeof options.speaker !== "string") throw new Error("speaker must be a string.");
  if (options.wait !== undefined && typeof options.wait !== "boolean") throw new Error("wait must be a boolean.");
  const timeout = sessionTimeout(options.timeoutMs),
    item = knownSession(id, options.provider),
    key = viewKey(id, item.provider);
  if (sessionSends.has(key)) throw new Error("Another send is already preparing this session.");
  sessionSends.add(key);
  let view, outcome;
  try {
    view = await resolveSession(item);
    if (!view) throw new Error(`Could not connect session '${id}'. ${viewFor(id, item.provider)?.error || ""}`);
    const idle = await waitSession(view, timeout);
    if (idle.status === "timeout") throw new Error(`Session '${id}' is still busy after ${timeout} ms.`);
    if (!view.channel) throw new Error(`Session '${id}' is disconnected.`);
    view.turnError = "";
    view.turnReply = "";
    outcome = view.turnOutcome = { done: false, reply: "", error: "" };
    const speaker = options.speaker?.replace(/[\r\n]+/g, " ").trim();
    await sendUnseen(view, options.speaker !== undefined ? `[Speaker: ${speaker}]\n${text}` : text);
  } finally {
    sessionSends.delete(key);
  }
  return options.wait === false ? { status: "sent", reply: "" } : waitTurn(outcome, timeout);
}
async function readSessionMessages(id, options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("options must be an object.");
  const limit = options.limit === undefined ? 20 : options.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("limit must be an integer from 1 to 200.");
  const item = knownSession(id, options.provider);
  const view = await resolveSession(item, { connectLive: false });
  if (!view) throw new Error(`Could not read session '${id}'.`);
  const entries = view.transcriptEntries.slice(-limit).map((entry) => {
    const short = (value, max) => String(value ?? "").slice(0, max);
    const displayText = entry.role === "user" ? stripAgentChatInstructions(entry.text) : entry.text;
    const imageText = entry.attachments?.length
      ? t(entry.attachments.length === 1 ? "images.placeholder" : "images.placeholders", { count: entry.attachments.length })
      : "";
    const text = imageText ? (displayText ? `${displayText}\n${imageText}` : imageText) : displayText;
    const result = { role: entry.role, text: short(text, 4000) };
    if (entry.role === "user") {
      const { instructions } = splitAgentChatInstructions(entry.text);
      if (instructions) result.instructions = instructions;
    }
    if (entry.role === "tool") {
      result.name = short(entry.name, 120);
      result.args = short(typeof entry.input === "string" ? entry.input : JSON.stringify(entry.input ?? {}), 500);
    }
    for (const key of ["timestamp", "startedAt", "endedAt"]) if (entry[key]) result[key] = entry[key];
    return result;
  });
  return entries;
}
async function waitSessionIdle(id, timeoutMs) {
  const item = knownSession(id);
  return waitSession(viewFor(id, item.provider), timeoutMs);
}
function listModelSessions() {
  const items = new Map();
  for (const item of [...state.allSessions, ...views])
    if (item.id) {
      const key = viewKey(item.id, item.provider),
        previous = items.get(key) || {};
      const view = viewFor(item.id, item.provider);
      items.set(key, {
        id: item.id,
        provider: item.provider,
        title: cleanSessionTitle(item.title || previous.title || ""),
        cwd: item.cwd || previous.cwd || "",
        live: Boolean(view?.channel),
        busy: Boolean(view?.busy || view?.wakePending),
        wake: isWakeSession(item),
      });
    }
  return [...items.values()];
}
const permissionModes = PROFILE_MODES.map((mode) => ({ ...mode }));
const profileApp = {
  aiVision: {
    kind: "AgentChat",
    summary: "Inspect Agent Chat sessions and transcripts, send messages, and manage agent profiles.",
    overview:
      "List sessions, read messages, wait for idle, or send a message to a session. Also manage saved profiles and inspect provider choices.",
    help: "sessions lists known sessions. messages(sessionId, {provider, limit}) reads transcript entries; waitIdle(sessionId, timeoutMs) waits without connecting. send(sessionId, text, {provider, speaker, wait, timeoutMs}) resumes a session without selecting it, waits for idle, and sends. wait defaults true and timeoutMs defaults 300000. A speaker prefixes [Speaker: name] and a newline. Increase the MCP call timeout for long turns. Profile writes use Agent Chat's existing local manage-profiles service and its profiles.json store. create requires name, roleTitle, instructions, and summary; provider, model, effort, permissionMode, and color default to claude, opus, medium, read-only, and no color. color accepts red, orange, yellow, green, teal, blue, purple, pink, or an empty string for none. cwd is the invited agent's working folder: an absolute existing folder, or an empty string to share the chat's folder; it lets a chat in one project invite an agent that works in another project. Joined agents' main-chat messages and join/leave notices use the current profile color, including history. update merges a partial patch into the latest saved profile. Permission presets: read-only permits read-classified tools and denies other actions; ask requests approval for non-read actions; auto-edit allows file writes inside the working directory and requests approval for other non-read actions; full-auto allows all classified actions. Existing participants keep their invite-time profile snapshot.",
    members: [
      {
        name: "sessions",
        kind: "property",
        summary: "Known sessions: id, provider, title, cwd, live, busy, wake. Use the id with send, messages, or waitIdle.",
      },
      {
        name: "send",
        kind: "method",
        signature:
          "send(sessionId: string, text: string, options?: { provider?: string, speaker?: string, wait?: boolean, timeoutMs?: number })",
        summary:
          "Resume without selecting, wait for idle, send, and by default wait for the turn. Returns { status, reply, error? }; wait:false returns { status: sent, reply: empty string } immediately.; default timeout 300000 ms. Speaker adds [Speaker: name] followed by a newline.",
      },
      {
        name: "messages",
        kind: "method",
        signature: "messages(sessionId: string, options?: { provider?: string, limit?: number })",
        summary: "Read last transcript entries (default 20, maximum 200), including compact tool calls and available timestamps.",
      },
      {
        name: "waitIdle",
        kind: "method",
        signature: "waitIdle(sessionId: string, timeoutMs?: number)",
        summary:
          "Wait for a known session to become idle without connecting it. Returns { status: idle|timeout|error, reply, error? }; default timeout 300000 ms.",
      },
      {
        name: "profiles",
        kind: "property",
        node: true,
        indexable: true,
        summary: "Read-only saved profiles, indexed by zero-based position or stable id.",
      },
      {
        name: "providers",
        kind: "property",
        summary: "Current provider ids, availability, model ids, and each model's supported effort choices.",
      },
      {
        name: "colors",
        kind: "property",
        summary: "Valid color ids: red, orange, yellow, green, teal, blue, purple, pink. The empty string means no color.",
      },
      {
        name: "permissionModes",
        kind: "property",
        summary:
          "Valid permission presets: read-only permits read-classified tools and denies other actions; ask requests approval for non-read actions; auto-edit allows working-directory file writes and requests approval for other non-read actions; full-auto allows all classified actions.",
      },
      {
        name: "create",
        kind: "method",
        signature: "create(fields: object)",
        summary:
          "Create a profile. Requires name, roleTitle, instructions, and summary; defaults provider/model/effort/permissionMode/color to claude/opus/medium/read-only/empty.",
      },
      {
        name: "update",
        kind: "method",
        signature: "update(id: string, patch: object)",
        summary: "Merge a partial patch into the latest saved profile. id is stable and cannot be changed.",
      },
      {
        name: "duplicate",
        kind: "method",
        signature: "duplicate(id: string)",
        summary: "Duplicate a saved profile with the service-generated unique name and id.",
      },
      {
        name: "delete",
        kind: "method",
        signature: "delete(id: string)",
        summary: "Delete a saved profile and return its id.",
        caution: "Deletes immediately without a confirmation dialog or undo.",
      },
      {
        name: "wakeLog",
        kind: "property",
        summary:
          "Debug: the last 300 Wake mode events, oldest first (detections, request start/end with reason, transcription drafts/segments as lengths, level stats every 500 ms, cancels, failures). In memory only.",
      },
    ],
    summarize: () => ({ sessions: listModelSessions().length, profiles: state.profiles.length, providers: state.catalog.length }),
  },
  get sessions() {
    return listModelSessions();
  },
  send: sendSession,
  messages: readSessionMessages,
  waitIdle: waitSessionIdle,
  get profiles() {
    return profilesNode;
  },
  get providers() {
    return state.catalog.map((provider) => ({
      id: provider.provider,
      available: provider.available !== false,
      models: (provider.models || []).filter((model) => model.id).map((model) => ({ id: model.id, efforts: [...(model.efforts || [])] })),
    }));
  },
  get colors() {
    return [...PROFILE_COLORS];
  },
  get permissionModes() {
    return permissionModes.map((mode) => ({ ...mode }));
  },
  get wakeLog() {
    return wakeLog();
  },
  create: createProfile,
  update: updateProfile,
  duplicate: duplicateProfile,
  delete: deleteProfile,
};

const exposed = window.persephone?.aiVision?.expose(profileApp);
// Whether there are profiles decides which members agents see, so a change of it is announced.
let hasProfiles = null;
export function profilesShapeChanged() {
  const before = hasProfiles;
  hasProfiles = state.profiles.length > 0;
  if (before !== null && before !== hasProfiles) exposed?.refresh();
}

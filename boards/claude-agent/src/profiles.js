// The saved agent profiles: reading and writing them through the service.
import { editorProfilesChanged } from "./profile-editor.js";
import { profilesShapeChanged } from "./agent-model.js";
import { renderAgentColors } from "./transcript.js";
import { state } from "./store.js";

export const PROFILE_KEYS = [
  "name",
  "roleTitle",
  "instructions",
  "summary",
  "provider",
  "model",
  "effort",
  "permissionMode",
  "color",
  "cwd",
];
export const PROFILE_COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"];
export const NEW_PROFILE = Object.freeze({
  name: "",
  roleTitle: "",
  instructions: "",
  summary: "",
  provider: "claude",
  model: "opus",
  effort: "medium",
  permissionMode: "read-only",
  color: "",
  cwd: "",
});

/** An error has the text for the user as its message, and what the service said as `detail`. */
export async function profileRequest(action, fields = {}) {
  const channel = await persephone.service.openChannel({ type: "manage-profiles", action, ...fields });
  return new Promise((resolve, reject) => {
    const fail = (detail) => reject(Object.assign(new Error(t("profiles.error")), { detail }));
    channel.onMessage((message) => {
      if (message.type === "profile-data") resolve(message);
      else if (message.type === "profile-error" || message.type === "error") fail(message.message);
    });
    channel.onClose(() => fail("The profile service closed before replying."));
  });
}
/** Takes what the service has answered: the profiles, and the engines they can use. */
export function applyProfiles(response) {
  state.profiles = response.profiles || [];
  for (const description of response.descriptions || []) {
    state.descriptions.set(description.provider, description);
    const index = state.catalog.findIndex((item) => item.provider === description.provider);
    if (index < 0) state.catalog.push(description);
    else state.catalog[index] = description;
  }
  renderAgentColors();
  editorProfilesChanged();
  profilesShapeChanged();
}
export const refreshProfiles = async () => applyProfiles(await profileRequest("get"));

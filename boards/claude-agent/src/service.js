// The channels to the board's service (scripts/service.mjs).
import { current, state } from "./store.js";

export async function channelSend(channel, message) {
  if (!channel.writable) await channel.whenWritable();
  channel.send(message);
}

export function closeChannel(channel) {
  if (!channel) return;
  try {
    channel.close();
  } catch {
    /* already closed */
  }
}

export const openViewChannel = (view, request) =>
  persephone.service.openChannel({ ...request, ...(view?.provider ? { provider: view.provider } : {}) });

/**
 * One request with one answer. A request with `provider: null` goes to the service unrouted: list-sessions then
 * merges every engine.
 */
export async function discovery(request) {
  const { provider, ...rest } = request;
  const routed = provider === null ? null : provider || current?.provider || state.defaultProvider;
  const channel = await persephone.service.openChannel({ ...rest, ...(routed ? { provider: routed } : {}) });
  return new Promise((resolve) => {
    channel.onMessage((message) => resolve({ message, channel }));
    channel.onClose(() => resolve({ message: null, channel }));
  });
}

const CONTROL_TIMEOUT_MS = 120000;
let controlSeq = 0;
/** Session controls go over the live channel and are answered by a control-result with the same id. */
export function control(view, action, args = {}) {
  const channel = view.channel;
  if (!channel || !view.live) return Promise.reject(new Error(t("noLiveSession")));
  const id = `control-${++controlSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      view.controls.delete(id);
      reject(new Error(t("controlTimeout")));
    }, CONTROL_TIMEOUT_MS);
    view.controls.set(id, { resolve, reject, timer });
    channelSend(channel, { type: "control", id, action, ...args }).catch((error) => {
      view.controls.delete(id);
      clearTimeout(timer);
      reject(error);
    });
  });
}

// Board preferences (Wake mode, the wake session, microphone and thresholds, sidebar width...).
// Boards run in a non-persistent browser session, so localStorage is empty after every Persephone
// restart. Each preference is also saved in the board's persistent storage (persephone.storage, key
// "pref:<name>") and copied back into localStorage at load; localStorage stays the synchronous cache
// that the rest of the board reads.
const LOCAL_PREFIX = "claude-agent:";
const STORED_PREFIX = "pref:";

/** Written since load: newer than the stored copy, never overwritten by the restore. */
const written = new Set();

export const prefsRestored = (async () => {
  try {
    const keys = (await persephone.storage.keys()).filter((key) => key.startsWith(STORED_PREFIX));
    // First run with persistent preferences: save what this session's localStorage already holds.
    if (!keys.length) {
      for (const item of Object.keys(localStorage).filter((key) => key.startsWith(LOCAL_PREFIX))) {
        try {
          await persephone.storage.set(`${STORED_PREFIX}${item.slice(LOCAL_PREFIX.length)}`, JSON.parse(localStorage.getItem(item)));
        } catch {
          /* not JSON */
        }
      }
      return;
    }
    for (const key of keys) {
      const name = key.slice(STORED_PREFIX.length);
      const value = await persephone.storage.get(key);
      if (value === undefined || written.has(name)) continue;
      try {
        localStorage.setItem(`${LOCAL_PREFIX}${name}`, JSON.stringify(value));
      } catch {
        /* storage unavailable */
      }
    }
  } catch (error) {
    console.warn("Restoring preferences failed:", error);
  }
})();

export const prefs = {
  read(key, fallback) {
    try {
      const value = localStorage.getItem(`${LOCAL_PREFIX}${key}`);
      return value === null ? fallback : JSON.parse(value);
    } catch {
      return fallback;
    }
  },
  write(key, value) {
    written.add(key);
    try {
      localStorage.setItem(`${LOCAL_PREFIX}${key}`, JSON.stringify(value));
    } catch {
      /* storage unavailable */
    }
    void prefsRestored
      .then(() => persephone.storage.set(`${STORED_PREFIX}${key}`, value ?? null))
      .catch((error) => console.warn(`Saving preference ${key} failed:`, error));
  },
};

/** Another page of this board has changed a preference: calls `listener` with its name. */
export function onPrefChange(listener) {
  window.addEventListener("storage", (event) => {
    if (event.key?.startsWith(LOCAL_PREFIX)) listener(event.key.slice(LOCAL_PREFIX.length));
  });
}

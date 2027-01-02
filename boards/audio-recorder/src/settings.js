// What the user has chosen. In persephone.storage, because localStorage of a board is empty after every restart of Persephone.

const KEY = "settings";
const SOURCES = ["microphone", "computer", "both"];
const { storage } = window.persephone;

const volume = (value) => (Number.isFinite(value) ? Math.max(0, Math.min(2, value)) : 1);

export async function loadSettings() {
    const saved = (await storage.get(KEY).catch(() => undefined)) || {};
    return {
        source: SOURCES.includes(saved.source) ? saved.source : "microphone",
        deviceId: typeof saved.deviceId === "string" ? saved.deviceId : "",
        microphoneVolume: volume(saved.microphoneVolume),
        computerVolume: volume(saved.computerVolume),
    };
}

let latest;
let writing = false;

/** A slider calls it many times in a second: while one is written, only the newest waits. */
export async function saveSettings(settings) {
    latest = { ...settings };
    if (writing) return;
    writing = true;
    while (latest) {
        const next = latest;
        latest = undefined;
        await storage.set(KEY, next).catch(() => {}); // then they last as long as the page
    }
    writing = false;
}

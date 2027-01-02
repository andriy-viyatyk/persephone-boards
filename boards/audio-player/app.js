// Audio Player: the page, and what it does with the player, the queue and the catalog.
//
// The page is in src/, as modules with the components of persephone-ui-kit:
//   catalog-view.js  tree, track list and the playing track       track-dialog.js     add or edit a track
//   catalog-tree.js  the ways to browse the catalog               catalog-dialog.js   numbers of the catalog, Open and New
//   track-list.js    the list over the visualizer                 playlist-import.js  M3U and PLS
//   drop.js          a track dropped on an entry of the tree      effects-popover.js  equalizer and transitions
//   transport.js     the controls at the bottom                   rating.js, elements.js, i18n.js
// The scripts beside this file are the player itself, without a page of their own. index.html loads them before this one.
//
// CLAUDE.md says why things are as they are.

import { fillIcons, notify, showProgress, Splitter, startClearButtons, startTooltips } from "./lib/ui-kit/core.js";
import { t, translatePage } from "./src/i18n.js";

translatePage();
fillIcons();
startTooltips();
startClearButtons();

// After that, because they make components of the kit, which take their texts at once.
const { openCatalogDialog } = await import("./src/catalog-dialog.js");
const { createCatalogView } = await import("./src/catalog-view.js");
const { createEffects } = await import("./src/effects-popover.js");
const { byId, fileName, hrefKey } = await import("./src/elements.js");
const { createPlaylistImport } = await import("./src/playlist-import.js");
const transport = await import("./src/transport.js");

const P = window.persephone;
const visualizer = window.AudioVisualizer;
const PANEL_WIDTH = 280;
const RECENT_FOLDERS = 3;

const isCatalog = (href) => /\.music\.link\.json(?:$|[?#])/i.test(String(href || ""));
const isPlaylist = (href) => /\.(?:m3u|pls)(?:$|[?#])/i.test(String(href || ""));
const isWma = (href) => /\.wma(?:$|[?#])/i.test(String(href || ""));

// A page that was opened for one audio file has no catalog to browse and leaves most preferences alone: a light page.
const sourceUrl = await P.getSourceUrl().catch(() => undefined);
const isLight = Boolean(sourceUrl) && !isCatalog(sourceUrl) && !isPlaylist(sourceUrl);
document.documentElement.classList.toggle("light-mode", isLight);
document.body.dataset.mode = isLight ? "light" : "full";

// ---- preferences ----

/** Names of an earlier version, which are taken out of what is stored. */
const RETIRED = ["musicFolders", "lastMode", "catalogSection"];
let prefs = {
    volume: 0.8,
    muted: false,
    shuffle: false,
    repeat: "off",
    visualizer: "bars",
    equalizer: { enabled: false, bandsDb: Array(10).fill(0), preset: "flat" },
    crossfadeSeconds: 0,
    gapless: true,
    catalogPath: "",
    catalogPanel: false,
};
try {
    prefs = { ...prefs, ...((await P.storage.get("audio-player")) || {}) };
} catch {
    // then those above
}
for (const name of RETIRED) delete prefs[name];
prefs.volume = Math.max(0, Math.min(1, Number(prefs.volume)));
prefs.muted = Boolean(prefs.muted);
if (!["off", "track", "all"].includes(prefs.repeat)) prefs.repeat = "off";

let prefsWrite = Promise.resolve();

function savePrefs() {
    const write = async () => {
        try {
            const kept = (await P.storage.get("audio-player").catch(() => undefined)) || {};
            for (const name of RETIRED) delete kept[name];
            // The catalog store writes catalogPath itself, and this copy of it may be old. A light page owns only the look and the
            // sound; its copy of the rest is from its start and mustn't overwrite what the full player has written since.
            const { catalogPath, ...own } = prefs;
            await P.storage.set("audio-player", { ...kept, ...(isLight ? { visualizer: prefs.visualizer, equalizer: prefs.equalizer } : own) });
        } catch {
            // they are still right in this page
        }
    };
    prefsWrite = prefsWrite.then(write, write);
    return prefsWrite;
}

function updatePrefs(changes) {
    Object.assign(prefs, changes);
    return savePrefs();
}
window.updatePrefs = updatePrefs; // for the visualizer

/** What a light page changes of volume and play modes is its own. */
const savePlayPrefs = () => (isLight ? undefined : savePrefs());

// ---- Persephone's toolbar and status bar ----

let status = { text: t("empty.instructions"), isError: false };
let statusTimer = 0;

function setStatus(key, params = {}, isError = false) {
    clearTimeout(statusTimer);
    // An empty text item would collapse the footer, so "no status" is a single space.
    const text = key ? t(key, params) : " ";
    if (text !== status.text || isError !== status.isError) {
        status = { text, isError };
        P.statusBar.update("status", { text, tone: isError ? "error" : "muted" });
    }
    if (key === "effects.preloadFailed") statusTimer = setTimeout(() => status.text === text && setStatus(""), 4000);
}

const statusItem = { id: "status", type: "text", text: status.text, tone: "muted" };
if (isLight) {
    P.statusBar.set([statusItem]);
    P.toolbar.set([]);
} else {
    P.statusBar.set([
        statusItem,
        { id: "count", type: "text", text: "", tone: "muted", hidden: true, align: "end" },
        { id: "undo", type: "button", text: t("catalog.undo"), hidden: true, align: "end" },
    ]);
    P.toolbar.set([
        { id: "catalog", type: "button", placement: "start", label: t("catalog.none"), title: t("catalog.title") },
        { id: "search", type: "input", placeholder: t("catalog.search"), value: "" },
        { id: "import", type: "menu", label: t("import.menu"), items: [{ id: "folder", label: t("import.fromFolder") }, { id: "playlist", label: t("import.fromPlaylist") }] },
    ]);
}

// ---- player, queue, catalog ----

let player;
let catalogView;
let model; // for agents
let effects;
let isUndoShown = false;
/** A light page goes to another page for another track. Until that is there, nothing here does anything. */
let isLeaving = false;
let hasLoggedFallback = false;
let isDisposed = false;

const catalog = window.AudioCatalogStore.create((state) => {
    catalogView?.render();
    if (!isLight && Boolean(state.undoAvailable) !== isUndoShown) {
        isUndoShown = Boolean(state.undoAvailable);
        P.statusBar.update("undo", { hidden: !isUndoShown });
    }
    if (state.error) setStatus("catalog.openError", { error: state.error.message }, true);
    else if (state.external) setStatus("catalog.externalChange");
    model?.refresh();
}, { isLight: () => isLight });
const playCounts = window.AudioPlayCounts.create(catalog);
const fileDialogs = window.AudioCatalogDialogs.create(P, catalog, (key, error) => setStatus(key, { error: error?.message || "" }, Boolean(error)));
const queue = window.AudioSourceQueue.create(P.source.initialSourceContext, sourceUrl || "", () => isLight);

const catalogTrackOf = (href) => catalog.document?.links.find((link) => hrefKey(link.href) === hrefKey(href));

function showQueue() {
    const list = queue.queue;
    transport.showNeighbours(list && list.index > 0 ? list.items[list.index - 1] : null, list ? list.items[queue.peekNextIndex()] : null);
    catalogView?.renderPlaying();
}

/** `isStream`: what the page was opened with, which Persephone streams itself. */
function playInPage(item, isStream = false) {
    player.cancelTransition();
    showQueue();
    setStatus("");
    void player.play(item, isStream);
}

function changeTrack(item, isStream = false, { inPlace = false } = {}) {
    if (!item || isLeaving) return;
    if (!isLight || inPlace) return playInPage(item, isStream);
    const stay = (error) => {
        isLeaving = false;
        if (!hasLoggedFallback) console.warn("Audio source navigation failed; continuing playback in this page", error);
        hasLoggedFallback = true;
        playInPage(item);
    };
    if (typeof P.source?.navigate !== "function") return stay(new Error("source.navigate is unavailable"));
    isLeaving = true;
    try {
        const going = P.source.navigate(item.href);
        if (typeof going?.then === "function") going.catch(stay);
        else stay(new Error("source.navigate did not return a promise"));
    } catch (error) {
        stay(error);
    }
}

function handlePlayer(type, detail) {
    if (isLight && isLeaving) return;
    const audio = detail?.audio || player?.audio;
    switch (type) {
        case "track": {
            if (Number.isInteger(detail.queueIndex)) queue.select(detail.queueIndex);
            visualizer.resetBeat();
            visualizer.setTrack(detail);
            updateMediaSession(detail);
            // A track that was loaded ahead has said how long it is before it was this one's turn.
            transport.showDuration(audio.duration);
            transport.showPosition(audio.currentTime);
            if (!isLight) void queue.save();
            showQueue();
            const known = catalogTrackOf(detail.href);
            catalogView?.render();
            setStatus(known ? "catalog.member" : "catalog.notMember");
            if (known) playCounts.record(detail.activationId, known);
            void loadTags(detail, known);
            break;
        }
        case "metadata":
            visualizer.setTrack(detail);
            updateMediaSession(detail);
            showQueue();
            break;
        case "playing":
            transport.showPlaying(true);
            void visualizer.start();
            if (navigator.mediaSession) navigator.mediaSession.playbackState = "playing";
            break;
        case "pause":
            transport.showPlaying(false);
            if (navigator.mediaSession) navigator.mediaSession.playbackState = "paused";
            break;
        case "timeupdate":
            transport.showPosition(audio.currentTime);
            break;
        case "durationchange":
        case "loadedmetadata":
            transport.showDuration(audio.duration);
            break;
        case "ended":
            playAfterEnd();
            break;
        case "preloadFailure":
            setStatus("effects.preloadFailed");
            break;
        case "failure":
            setStatus(isWma(detail?.item?.href) ? "error.unsupported" : "error.load", { error: detail?.error?.message || "" }, true);
            break;
        case "error": {
            const error = detail?.audio?.error || detail?.error;
            setStatus(error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED ? "error.unsupported" : "error.decode", {}, true);
        }
    }
}

function playAfterEnd() {
    if (prefs.repeat === "track") return changeTrack(queue.current, false, { inPlace: true });
    const next = queue.next();
    if (next) changeTrack(next);
    else if (prefs.repeat === "all" && queue.queue?.items.length) changeTrack(queue.select(0));
}

function updateMediaSession(item) {
    const session = navigator.mediaSession;
    if (!session) return;
    const info = visualizer.trackInfo || {};
    session.metadata = new MediaMetadata({ title: info.title || item?.title || fileName(item?.href), artist: info.artist || item?.artist || "", album: item?.album || "" });
    const handle = (action, run) => session.setActionHandler(action, (event) => !isLeaving && run(event));
    handle("play", () => player.resume().catch(() => {}));
    handle("pause", () => player.pause());
    handle("previoustrack", () => changeTrack(queue.previous()));
    handle("nexttrack", () => changeTrack(queue.next()));
    handle("seekto", (event) => player.seek(event.seekTime || 0));
}

let tagReading = 0;
let coverUrl = "";

/** Cover and tags of the playing file. What the catalog doesn't know of it yet is written there. */
async function loadTags(item, known) {
    const mine = ++tagReading;
    const cover = byId("track-cover");
    if (coverUrl) URL.revokeObjectURL(coverUrl);
    coverUrl = "";
    cover.hidden = true;
    cover.removeAttribute("src");
    if (!item?.href || isWma(item.href) || !window.MusicMetadata?.parseFromTokenizer) return;
    try {
        const tags = await window.AudioMetadata.read(item.href);
        if (mine !== tagReading || player.current?.href !== item.href) {
            if (tags.picture) URL.revokeObjectURL(tags.picture);
            return;
        }
        coverUrl = tags.picture || "";
        cover.hidden = !coverUrl;
        if (coverUrl) cover.src = coverUrl;
        Object.assign(item, window.AudioMetadata.fillEmpty(item, tags));
        const latest = known && catalog.document?.links.find((link) => link.id === known.id);
        if (!latest) return;
        const isEmpty = (value) => value === "" || value == null;
        const patch = Object.fromEntries(["title", "artist", "album", "year", "duration"].filter((name) => isEmpty(latest[name]) && !isEmpty(tags[name])).map((name) => [name, tags[name]]));
        if (Object.keys(patch).length) await catalog.editWithoutGrant(latest.id, patch);
    } catch (error) {
        if (error?.message !== "metadata.parserUnavailable") console.warn("Audio tag read failed", error);
    }
}

/** An agent plays a track, of the catalog or any other. */
function playForAgent(item) {
    const known = item?.id ? catalog.document?.links.find((link) => link.id === item.id) : catalogTrackOf(item?.href);
    if (!known) return changeTrack(queue.enqueue(null, item.href));
    queue.setCatalog(catalog.document.links, { kind: "all", sourcePath: "all", label: t("catalog.all") });
    queue.setMode("catalog");
    changeTrack(queue.select(queue.queue.items.findIndex((entry) => entry.id === known.id)));
    showQueue();
}

// ---- the catalog: panel at the left, list over the visualizer ----

const panel = byId("catalog-nav");
const overlay = byId("catalog-overlay");

function showPanel(isOpen) {
    if (isLight) return;
    panel.hidden = !isOpen;
    byId("catalog-toggle").classList.toggle("active", isOpen);
    byId("catalog-toggle").setAttribute("aria-pressed", String(isOpen));
    void updatePrefs({ catalogPanel: isOpen });
}

/** Neither the panel nor the list changes what plays. */
function showList(isShown, { withoutCatalog = false } = {}) {
    if (isLight) return;
    if (isShown && !catalog.document && !withoutCatalog) return setStatus("catalog.noCatalog");
    if (isShown && overlay.hidden) {
        effects?.close();
        overlay.hidden = false;
        catalogView?.render();
    }
    overlay.hidden = !isShown;
    P.statusBar.update("count", { hidden: !isShown });
}

function showNewCatalog(label = t("catalog.all"), sourcePath = "all") {
    queue.setCatalog(catalog.document?.links || [], { kind: "all", sourcePath, label });
    catalogView.showAll();
    showPanel(true);
    showList(true);
}

async function openDelivered(path) {
    try {
        const wasOpen = queue.queues.catalog && [catalog.path, await P.pageState.get("catalog-path").catch(() => "")].some((open) => hrefKey(open) === hrefKey(path));
        void P.pageState.set("catalog-path", path);
        await catalog.openDelivered(path);
        if (!wasOpen) return showNewCatalog(fileName(path), path);
        // The same one again, also when the page is loaded anew: the list that plays stays as it is.
        catalogView.render();
        showPanel(true);
        showList(true);
    } catch (error) {
        setStatus("catalog.openError", { error: error.message }, true);
    }
}

/** Returns whether a catalog was opened. `isNeeded`: an import has none to add its tracks to. */
async function chooseCatalog(isNeeded = false) {
    const choice = await openCatalogDialog({ catalog, recentFolders: recentFolders(), isNeeded });
    if (choice?.action === "rescan") await importFolder(choice.folder);
    if (choice?.action !== "open" && choice?.action !== "new") return false;
    if (!(await (choice.action === "open" ? fileDialogs.openCatalog() : fileDialogs.newCatalog()))) return false;
    showNewCatalog();
    return true;
}

/** The last paths of “Add from folder”, newest first. */
const recentFolders = () => (Array.isArray(prefs.recentFolders) ? prefs.recentFolders : []).filter((path) => typeof path === "string" && path).slice(0, RECENT_FOLDERS);

function rememberFolder(path) {
    const key = (folder) => folder.replace(/[\\/]+$/, "").toLowerCase();
    void updatePrefs({ recentFolders: [path, ...recentFolders().filter((folder) => key(folder) !== key(path))].slice(0, RECENT_FOLDERS) });
}

let isImporting = false;

/** Only the panel is covered meanwhile, so the music can still be stopped. */
async function importFolder(folder) {
    if (isImporting || (!catalog.document && !(await chooseCatalog(true)))) return;
    const root = folder ?? (await P.openFolderDialog({ title: t("folders.choose") }))?.[0];
    if (!root || isImporting) return;
    rememberFolder(root);
    showPanel(true);
    isImporting = true;
    try {
        const result = await showProgress((progress) => window.AudioFolderImport.importFolder(P, catalog, root, (state) => {
            progress.text = t(state.phase === "scan" ? "folders.progressScan" : "folders.progressImport", state);
            if (state.total) progress.value = state.count / state.total;
        }, () => progress.signal.aborted), { text: t("folders.import"), over: panel, canCancel: true });
        notify(t(result.cancelled ? "folders.importCancelled" : "folders.importDone", result), { tone: result.cancelled ? undefined : "success" });
        if (result.parserUnavailable && !result.cancelled) setStatus("metadata.parserUnavailable");
        catalogView.render();
    } catch (error) {
        notify(error?.message || String(error), { tone: "danger" });
    } finally {
        isImporting = false;
    }
}

// ---- start ----

visualizer.attach([byId("audio"), byId("audio-next")]);
player = window.AudioPlayer.create(byId("audio"), handlePlayer, visualizer);
window.AudioPlayerInstance = player;

catalogView = createCatalogView({
    store: catalog,
    queue,
    prefs: () => prefs,
    updatePrefs,
    isLight,
    playTrack: changeTrack,
    onStatus: setStatus,
    onShowList: () => showList(true),
    onQueueChange: showQueue,
});
const playlistImport = createPlaylistImport({
    store: catalog,
    onStatus: setStatus,
    onPlay: (items) => {
        showList(true, { withoutCatalog: true });
        queue.setCatalog(items, { kind: "playlist", sourcePath: `import:${Date.now()}`, label: t("playlist.import.queue") });
        queue.setMode("catalog");
        showQueue();
        changeTrack(queue.select(0));
    },
});

visualizer.setEffect(prefs.visualizer || "bars");
function applyEffects(value) {
    Object.assign(prefs, value);
    visualizer.applyEqualizer(prefs.equalizer);
    // A light page has one track, and nothing that could follow it.
    player.setTransitionSettings({ crossfadeSeconds: isLight ? 0 : prefs.crossfadeSeconds, gapless: isLight ? false : prefs.gapless });
}
effects = createEffects({
    button: byId("effects-toggle"),
    initial: prefs,
    transitionsEnabled: !isLight,
    onChange: (value) => {
        applyEffects(value);
        void savePrefs();
    },
});
applyEffects(effects.value);

if (!isLight) {
    panel.after(new Splitter({
        label: t("catalog.panelWidth"),
        size: prefs.catalogPanelWidth ?? PANEL_WIDTH,
        defaultSize: PANEL_WIDTH,
        min: 200,
        minOther: 300,
        onChange: (catalogPanelWidth) => void updatePrefs({ catalogPanelWidth }),
    }).mount());
    model = window.AudioPlayerAiVision.create({
        audio: player,
        player,
        queue,
        catalog,
        play: playForAgent,
        playQueueItem: changeTrack,
        // The agent's setMode picks the playing queue and shows (catalog) or closes (source) the list.
        setMode: (mode) => {
            showList(mode === "catalog");
            if (mode === "catalog" && !catalog.document) return;
            queue.setMode(mode);
            player.refreshNext();
            showQueue();
        },
        refreshView: () => {
            catalogView.render();
            showQueue();
        },
        refreshQueue: () => {
            showQueue();
            catalogView.render();
        },
    });
    model.expose();
}

player.setVolume(prefs.volume);
player.setMuted(prefs.muted);
transport.showVolume(prefs.volume);
transport.showPlayModes(prefs);
showMuted();
player.setNextProvider(() => {
    const list = queue.queue;
    if (isLight || !list?.items?.length || prefs.repeat === "track") return null;
    let index = queue.peekNextIndex();
    if (index < 0 && !prefs.shuffle && prefs.repeat === "all") index = 0;
    return list.items[index] ? { item: list.items[index], index } : null;
});
queue.setShuffle(Boolean(prefs.shuffle));

if (!isLight) {
    await queue.restore();
    catalogView.restoreQueue(queue.queues.catalog);
    catalogView.restorePlaying(prefs.playingList);
}
await catalog.restore();
await openSource();

/** What the page was opened with: a catalog, a playlist, or an audio file with the others beside it. */
async function openSource() {
    const context = P.source.initialSourceContext;
    const href = sourceUrl || context?.items?.[context.index]?.href || context?.items?.[0]?.href;
    if (isCatalog(href)) return openDelivered(href);
    if (isPlaylist(href)) return playlistImport.openPath(href);
    if (!context && !href) return;
    queue.set(context, href);
    if (queue.current) changeTrack(queue.current, Boolean(sourceUrl), { inPlace: true });
}

function showMuted() {
    transport.showMuted(prefs.muted);
    P.page.setMuted?.(prefs.muted); // the page tab shows the same
}

// ---- what the user does ----

const onClick = (id, run) => byId(id).addEventListener("click", () => !isLeaving && run());

onClick("play", () => {
    // With nothing loaded yet, Play starts the track where the queue is, or its first one.
    if (player.current) player.toggle();
    else changeTrack(queue.current ?? queue.next());
});
onClick("next", () => changeTrack(queue.next()));
onClick("previous", () => changeTrack(queue.previous()));
onClick("shuffle", () => {
    prefs.shuffle = !prefs.shuffle;
    queue.setShuffle(prefs.shuffle);
    player.refreshNext();
    showQueue();
    transport.showPlayModes(prefs);
    void savePlayPrefs();
});
onClick("repeat", () => {
    prefs.repeat = { off: "track", track: "all", all: "off" }[prefs.repeat];
    transport.showPlayModes(prefs);
    player.refreshNext();
    void savePlayPrefs();
});
onClick("mute", () => {
    prefs.muted = !prefs.muted;
    player.setMuted(prefs.muted);
    showMuted();
    void savePlayPrefs();
});
P.page.onMuteToggle?.(() => byId("mute").click()); // the button of the page tab
byId("volume").addEventListener("input", (event) => {
    if (isLeaving) return;
    prefs.volume = Number(event.target.value);
    player.setVolume(prefs.volume);
    void savePlayPrefs();
});
byId("seek").addEventListener("input", (event) => {
    if (isLeaving) return;
    player.seek(Number(event.target.value));
    byId("elapsed").textContent = transport.timeText(player.currentTime);
});

if (!isLight) {
    P.toolbar.onAction(({ id, value }) => {
        if (id === "catalog") void chooseCatalog();
        else if (id === "search") catalogView.setSearch(value);
        else if (id === "import" && value === "folder") void importFolder();
        else if (id === "import" && value === "playlist") void playlistImport.pick();
    });
    P.statusBar.onAction(async ({ id }) => {
        if (id !== "undo") return;
        const result = await catalog.undoLastBulkEdit();
        setStatus(result.changed ? "catalog.undoDone" : result.conflict ? "catalog.undoConflict" : "catalog.undoUnavailable");
    });
    P.source.onOpen(({ sourceUrl: href, context }) => {
        if (isDisposed || !href) return;
        if (isCatalog(href)) return void openDelivered(href);
        if (isPlaylist(href)) return void playlistImport.openPath(href);
        const item = queue.enqueue(context, href);
        showList(false);
        showQueue();
        changeTrack(item);
    });
    // Without a catalog the panel would be empty, so the button offers to open or create one.
    byId("catalog-toggle").addEventListener("click", () => (catalog.document ? showPanel(panel.hidden) : void chooseCatalog()));
    byId("catalog-overlay-close").addEventListener("click", () => showList(false));
    // A double click on the visualizer itself opens the list that plays, as the entry at the bottom of the panel does.
    byId("visualizer").addEventListener("dblclick", (event) => {
        if (!event.target.closest("button, input, .catalog-overlay, .effect-picker")) catalogView.showPlaying();
    });
    showPanel(Boolean(prefs.catalogPanel && catalog.document));
}
showQueue();

window.addEventListener("pagehide", () => {
    isDisposed = true;
    if (coverUrl) URL.revokeObjectURL(coverUrl);
    catalog.dispose();
    player.destroy();
    visualizer.dispose();
}, { once: true });

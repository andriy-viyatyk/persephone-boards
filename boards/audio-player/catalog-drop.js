(() => {
  // Dragging a track from the list onto a catalog panel entry sets that value on the track: a category
  // or an artist replaces the track's own, a tag is added to its tags, and a folder receives the file
  // itself, moved there with its catalog entry following it.
  const TRACK_TYPE = "application/x-audio-player-track";
  const DROP_KINDS = new Set(["folder", "category", "tag", "artist"]);
  // A dragged track resting on a closed section or folder opens it after this long.
  const OPEN_DELAY_MS = 600;
  const LIST_PAGE_SIZE = 1000;
  // A file the player just let go of can stay locked for a moment; removing the original is retried.
  const TRASH_ATTEMPTS = 5;
  const TRASH_RETRY_MS = 300;
  const key = (path) => window.AudioCatalog.normalizedHref(path);
  const fileName = (path) => String(path).split(/[\\/]/).pop();
  const parentOf = (path) => String(path).replace(/[\\/][^\\/]*$/, "");
  const errorText = (error) => error?.message || String(error);
  function create({ store, queue, onStatus, onChange }) {
    let dragged = null, openTimer = 0, openTarget = null;
    const titleOf = (track) => track.title || fileName(track.href);
    const accepts = (event) => !!dragged && event.dataTransfer.types.includes(TRACK_TYPE);
    function stopOpening() { clearTimeout(openTimer); openTimer = 0; openTarget = null; }
    function source(row, track) {
      row.draggable = true;
      row.addEventListener("dragstart", (event) => {
        dragged = track;
        event.dataTransfer.effectAllowed = "copyMove";
        event.dataTransfer.setData(TRACK_TYPE, track.id);
        event.dataTransfer.setData("text/plain", track.href);
        row.classList.add("dragging");
      });
      row.addEventListener("dragend", () => {
        dragged = null; stopOpening(); row.classList.remove("dragging");
        for (const element of document.querySelectorAll(".drop-target")) element.classList.remove("drop-target");
      });
    }
    // Opens a closed section or folder when a dragged track rests on it, so deeper entries can be reached.
    function openOnHover(element, open) {
      element.addEventListener("dragenter", (event) => {
        if (!accepts(event) || openTarget === element) return;
        stopOpening(); openTarget = element;
        openTimer = setTimeout(() => { openTimer = 0; openTarget = null; if (dragged) open(); }, OPEN_DELAY_MS);
      });
      element.addEventListener("dragleave", (event) => { if (openTarget === element && !element.contains(event.relatedTarget)) stopOpening(); });
    }
    function target(button, entry) {
      if (!DROP_KINDS.has(entry.kind)) return;
      button.addEventListener("dragover", (event) => {
        if (!accepts(event)) return;
        event.preventDefault(); event.dataTransfer.dropEffect = entry.kind === "folder" ? "move" : "copy"; button.classList.add("drop-target");
      });
      button.addEventListener("dragleave", (event) => { if (!button.contains(event.relatedTarget)) button.classList.remove("drop-target"); });
      button.addEventListener("drop", (event) => {
        if (!accepts(event)) return;
        event.preventDefault(); button.classList.remove("drop-target"); stopOpening();
        const track = dragged; dragged = null;
        void drop(track, entry);
      });
    }
    async function drop(dropped, entry) {
      // The list may have been drawn before a later edit; work on the catalog's current copy.
      const track = (store.document?.links || []).find((link) => link.id === dropped.id) || dropped;
      if (entry.kind === "folder") { await moveToFolder(track, entry.value); return; }
      const field = window.audioPlayerT(`catalog.filter.${entry.kind}`), params = { title: titleOf(track), field, value: entry.value };
      const tags = Array.isArray(track.tags) ? track.tags : [];
      const unchanged = entry.kind === "tag" ? tags.includes(entry.value) : track[entry.kind] === entry.value;
      if (unchanged) { onStatus("catalog.dropUnchanged", params); return; }
      const patch = entry.kind === "tag" ? { tags: [...tags, entry.value] } : { [entry.kind]: entry.value };
      try { if (!await store.edit(track.id, patch)) { onStatus("catalog.readOnly"); return; } }
      catch (error) { onStatus("catalog.writeError", { error: errorText(error) }); return; }
      onChange(); onStatus("catalog.dropSet", params);
    }
    // Whether the folder already holds a file of this name; names compare without case, as on Windows.
    async function folderHas(folder, name) {
      const wanted = name.toLocaleLowerCase(); let cursor;
      do {
        const page = await window.persephone.listFolder(folder, { recursive: false, limit: LIST_PAGE_SIZE, cursor });
        if (page.entries.some((item) => String(item.name).toLocaleLowerCase() === wanted)) return true;
        cursor = page.nextCursor;
      } while (cursor);
      return false;
    }
    // Moves the file into the folder. The bridge has no rename, so the file is copied, the catalog track
    // is pointed at the copy, and the original goes to the Recycle Bin, where it can still be restored.
    async function moveToFolder(track, folder) {
      const name = fileName(track.href), params = { title: titleOf(track), folder, name };
      if (key(parentOf(track.href)) === key(folder)) { onStatus("catalog.moveSameFolder", params); return; }
      const separator = /^[a-z]:/i.test(folder) || folder.includes("\\") ? "\\" : "/";
      const destination = `${folder.replace(/[\\/]+$/, "")}${separator}${name}`;
      try {
        // Never overwrite: a file of the same name in that folder stops the move.
        if (await folderHas(folder, name)) { onStatus("catalog.moveExists", params); return; }
        onStatus("catalog.moving", params);
        const bytes = await window.persephone.readFile(track.href, { encoding: "binary" });
        await window.persephone.writeFile(destination, bytes, { encoding: "binary" });
      } catch (error) { onStatus("catalog.moveError", { error: errorText(error) }); return; }
      let saved = false, saveError = null;
      try { saved = await store.edit(track.id, { href: destination }); } catch (error) { saveError = error; }
      if (!saved) {
        // The catalog still names the original, so the copy is taken back and the file stays where it was.
        try { await window.persephone.trashFile(destination); } catch {}
        if (saveError) onStatus("catalog.writeError", { error: errorText(saveError) }); else onStatus("catalog.readOnly");
        return;
      }
      onChange();
      // The player may hold the file open: as the playing track, or preloaded as the next one. It lets go
      // first, and a track that was playing starts again from the new folder, where it left off.
      const player = window.AudioPlayerInstance; player?.cancelTransition();
      const resume = player?.current && key(player.current.href) === key(track.href) ? { item: { ...player.current, href: destination }, playing: !player.paused, position: player.currentTime } : null;
      if (resume) player.release();
      queue.retarget(track.href, destination);
      let trashError = null;
      for (let attempt = 0; attempt < TRASH_ATTEMPTS; attempt++) {
        try { await window.persephone.trashFile(track.href); trashError = null; break; }
        catch (error) { trashError = error; await new Promise((done) => setTimeout(done, TRASH_RETRY_MS)); }
      }
      if (resume?.playing) { await player.play(resume.item); if (resume.position > 1 && player.current?.href === destination) player.seek(resume.position); }
      if (trashError) { onStatus("catalog.moveOriginalKept", { ...params, error: errorText(trashError) }); return; }
      onStatus("catalog.moved", params);
    }
    return { source, target, openOnHover, isDropSection: (id) => DROP_KINDS.has(id) };
  }
  window.AudioCatalogDrop = { create };
})();

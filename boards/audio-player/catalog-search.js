(() => {
  const norm = (value) => String(value || "").normalize("NFKD").toLocaleLowerCase();
  // Whether a track has no value for a browse kind; the "Not set" panel entries list these tracks.
  function missing(track, kind) {
    if (kind === "category") return !String(track.category || "").trim();
    if (kind === "tag") return !(track.tags || []).length;
    if (kind === "artist") return !String(track.artist || "").trim();
    if (kind === "year" || kind === "decade") return !Number.isInteger(track.year);
    return false;
  }
  // A track's folder as path segments. The first segment is the root: a drive ("D:"), "" for "/",
  // "\\server" for a network share, or a URL's origin; the rest are folder names.
  function folderSegments(href) {
    const text = String(href || "").trim(), url = text.match(/^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)([^?#]*)/i);
    let segments;
    if (url) segments = [url[1], ...url[2].split("/").filter(Boolean)];
    else if (/^[\\/]{2}[^\\/]/.test(text)) { const parts = text.split(/[\\/]+/).filter(Boolean); segments = [`\\\\${parts[0]}`, ...parts.slice(1)]; }
    else if (/^[\\/]/.test(text)) segments = ["", ...text.split(/[\\/]+/).filter(Boolean)];
    else segments = text.split(/[\\/]+/).filter(Boolean);
    return segments.slice(0, -1);
  }
  // Segments back to a path in the style of its root: backslashes after a drive or share, slashes otherwise.
  function folderPath(segments) {
    const [root, ...rest] = segments, sep = /^([a-z]:|\\\\.*)$/i.test(root) ? "\\" : "/";
    return root === "" ? `/${rest.join("/")}` : `${root}${sep}${rest.join(sep)}`;
  }
  const folderKey = (path) => window.AudioCatalog.normalizedHref(path);
  // Whether a track sits in the folder or any folder below it; paths compare without case, like hrefs.
  function inFolder(track, folder) {
    const own = folderKey(folderPath(folderSegments(track.href))), key = folderKey(folder);
    return own === key || own.startsWith(`${key}/`);
  }
  // The folder tree of the tracks. Each root is the deepest folder all its tracks share; tracks on
  // different drives (or spread over a drive's top folders) give one root each. Roots carry their
  // full path as the label, deeper folders only their name. Counts include the folders below.
  function folderTree(tracks) {
    const top = { children: new Map(), direct: 0, count: 0 };
    for (const track of tracks) {
      const segments = folderSegments(track.href); if (!segments.length) continue;
      let node = top;
      for (const [index, segment] of segments.entries()) {
        const key = segment.toLocaleLowerCase();
        if (!node.children.has(key)) node.children.set(key, { segments: segments.slice(0, index + 1), children: new Map(), direct: 0, count: 0 });
        node = node.children.get(key); node.count++;
      }
      node.direct++;
    }
    const descend = (node) => { while (node.children.size === 1 && !node.direct) node = [...node.children.values()][0]; return node; };
    const byName = (a, b) => a.segments.at(-1).localeCompare(b.segments.at(-1), undefined, { numeric: true, sensitivity: "base" });
    const roots = [];
    for (const drive of top.children.values()) {
      const root = descend(drive);
      // A bare drive or filesystem root with no tracks of its own is not a useful root; its folders are.
      if (root === drive && !root.direct && root.children.size > 1) roots.push(...[...root.children.values()].map(descend));
      else roots.push(root);
    }
    const entries = [], add = (node, depth) => {
      const path = folderPath(node.segments);
      entries.push({ value: path, key: folderKey(path), label: depth ? node.segments.at(-1) : path, depth, count: node.count, hasChildren: node.children.size > 0 });
      for (const child of [...node.children.values()].sort(byName)) add(child, depth + 1);
    };
    for (const root of roots.sort((a, b) => folderPath(a.segments).localeCompare(folderPath(b.segments), undefined, { numeric: true, sensitivity: "base" }))) add(root, 0);
    return entries;
  }
  function select(tracks, query = "", filter = { kind: "all", value: "" }) {
    const q = norm(query).trim();
    let list = tracks.filter((track) => {
      if (filter.kind === "category" && track.category !== filter.value && !String(track.category || "").startsWith(`${filter.value}/`)) return false;
      if (filter.kind === "tag" && !(track.tags || []).includes(filter.value)) return false;
      if (filter.kind === "artist" && track.artist !== filter.value) return false;
      if (filter.kind === "folder" && !inFolder(track, filter.value)) return false;
      if (filter.kind === "year" && String(track.year) !== String(filter.value)) return false;
      if (filter.kind === "decade" && Math.floor(Number(track.year) / 10) * 10 !== Number(filter.value)) return false;
      if (filter.kind === "missing" && !missing(track, filter.value)) return false;
      if (filter.kind === "smart" && filter.value === "top" && Number(track.rating) < 4) return false;
      if (filter.kind === "smart" && filter.value === "played" && Number(track.playCount) < 1) return false;
      return !q || [track.title, track.artist, track.album, track.category, ...(track.tags || [])].some((value) => norm(value).includes(q));
    });
    if (filter.kind === "smart" && filter.value === "top") list.sort((a, b) => b.rating - a.rating || a.title.localeCompare(b.title));
    else if (filter.kind === "smart" && filter.value === "played") list.sort((a, b) => b.playCount - a.playCount || a.title.localeCompare(b.title));
    else if (filter.kind === "smart" && filter.value === "recent") list.sort((a, b) => String(b.addedAt).localeCompare(String(a.addedAt)));
    else list.sort((a, b) => a.title.localeCompare(b.title));
    return list;
  }
  window.AudioCatalogSearch = { select, missing, folderTree };
})();

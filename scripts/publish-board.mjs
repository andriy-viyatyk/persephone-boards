#!/usr/bin/env node
// Publishes every board release that has no GitHub release yet.
//
// Dual-mode: run by the GitHub Action (.github/workflows/publish-boards.yml on a push to main,
// a push of a `<id>-v<version>` tag, or a manual run) or locally as a manual fallback. Requires
// `gh` (authenticated, repo + workflow scopes), `git` and `tar` on PATH. No npm dependencies.
//
// A release is the tag `<id>-v<semver>` for a board folder boards/<id> on the checked-out branch
// (main). Two kinds of release need publishing:
//   - the board's current version on main has no tag yet: the release is created at HEAD and gh
//     creates the tag (how every board was released before Persephone could push tags);
//   - a tag exists but has no GitHub release (Persephone pushed it): the release is created on the
//     existing tag (`--verify-tag`), from the files of the TAGGED commit, not main's tip.
//
// For each release it:
//   1. checks that boards/<id>/board-manifest.json at the release commit has that version,
//   2. zips the board folder CONTENTS at that commit (entries at top level, no wrapper dir),
//      excluding dev junk and catalog decoration (see EXCLUDE),
//   3. `gh release create <tag> <id>.zip` (pre-release versions are marked --prerelease),
//   4. for a normal version (not a pre-release):
//      - rewrites that board's entry in boards-manifest.json, only when the version is not older
//        than the entry already there (the entry is the board's newest release),
//      - adds the version to boards/<id>/versions-manifest.json on main, in semver order,
//   5. commits + pushes the manifest changes to the checked-out branch.
// Pre-releases get a GitHub release but no manifest entry: Persephone versions that read the zip
// catalog have no pre-release opt-in and would offer it as an update.
//
// Every boards-manifest.json entry carries `size`: the bytes of the board folder at the release
// commit, without the files the ZIP leaves out. It is the board's size once the ZIPs go. Entries
// written before `size` existed get it filled in from their release tag.
//
// Every run also rewrites catalog.json at the repo root — the git catalog that Persephone's git
// board sources read: `{ schemaVersion, boards: [{ id, path }] }`, one entry per board folder with
// a readable board-manifest.json.
//
// `--dry-run` prints what would be released and changed, builds nothing, writes nothing.
//
// When a run released something it writes `published=true` to $GITHUB_OUTPUT, which starts the
// site deploy in the workflow.
//
// The board-manifest.json `version` is the single source of truth. All catalog manifests are
// machine-written here — never hand-edited.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const boardsDir = path.join(repoRoot, "boards");
const catalogPath = path.join(repoRoot, "boards-manifest.json");
const gitCatalogPath = path.join(repoRoot, "catalog.json");
const DRY_RUN = process.argv.includes("--dry-run");

// Names excluded from a published ZIP (dev junk + catalog metadata that is not board content).
// NOTE: WHATS-NEW.md is intentionally NOT in this set — it ships inside the ZIP so the app can
// display a board's changelog on its properties screen. Do not add it here.
//
// screenshot.png IS excluded: it is catalog decoration, not board content. The app loads it
// straight from this repo over https (the raw URL under boards/<id>/), so shipping a copy in
// every ZIP would add ~100-200 KB to each install for a file the board itself never reads.
const EXCLUDE = new Set(["ui.log", "versions-manifest.json", ".git", "node_modules", "screenshot.png"]);

function run(cmd, args, opts = {}) {
    return execFileSync(cmd, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
        ...opts,
    }).trim();
}

/** git in this repo. autocrlf off: files read from commits keep the repo's bytes on Windows too. */
function git(args, opts = {}) {
    return run("git", ["-C", repoRoot, "-c", "core.autocrlf=false", ...args], opts);
}

/** owner/repo parsed from the origin remote (https or ssh form). */
function repoSlug() {
    const url = git(["config", "--get", "remote.origin.url"]);
    const m = url.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/i);
    if (!m) throw new Error(`Cannot parse owner/repo from origin remote: ${url}`);
    return `${m[1]}/${m[2]}`;
}

// --- semver ---------------------------------------------------------------------------------

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function parseSemver(version) {
    const m = typeof version === "string" ? version.match(SEMVER) : null;
    if (!m) return null;
    return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] };
}

/** Semver precedence: negative when a < b. Both must parse. */
function compareSemver(a, b) {
    const x = parseSemver(a);
    const y = parseSemver(b);
    for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
    if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
    for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
        const p = x.pre[i];
        const q = y.pre[i];
        if (p === q) continue;
        const pn = /^\d+$/.test(p);
        const qn = /^\d+$/.test(q);
        if (pn && qn) return Number(p) - Number(q);
        if (pn !== qn) return pn ? -1 : 1;
        return p < q ? -1 : 1;
    }
    return x.pre.length - y.pre.length;
}

// --- tags and releases ----------------------------------------------------------------------

/**
 * The tags on origin, name → commit. Read from the remote, not the local clone: a local run must
 * not release a tag nobody pushed, and must see the commit the remote tag points at.
 */
function remoteTags() {
    const tags = new Map();
    for (const line of git(["ls-remote", "--tags", "origin"]).split(/\r?\n/).filter(Boolean)) {
        const [oid, ref] = line.split("\t");
        const peeled = ref.endsWith("^{}");
        const name = ref.slice("refs/tags/".length, peeled ? -3 : undefined);
        // An annotated tag lists the tag object, then its commit as `<name>^{}`: the commit wins.
        if (peeled || !tags.has(name)) tags.set(name, oid);
    }
    return tags;
}

/** Every remote tag `<id>-v<semver>` whose id is a board folder on this branch. */
function boardTags(boardIds, tagCommits) {
    const ids = new Set(boardIds);
    const tags = [];
    for (const [tag, commit] of tagCommits) {
        // A tag can look like it belongs to two ids (`foo-v2-v1.0.0`); the version must parse.
        for (let i = tag.indexOf("-v"); i > 0; i = tag.indexOf("-v", i + 1)) {
            const id = tag.slice(0, i);
            const version = tag.slice(i + 2);
            if (ids.has(id) && parseSemver(version)) {
                tags.push({ tag, id, version, commit });
                break;
            }
        }
    }
    return tags;
}

/** Make sure a tagged commit is in the local clone (CI fetches every tag; a local clone may lag). */
function ensureCommit(tag, commit) {
    try {
        git(["cat-file", "-e", `${commit}^{commit}`]);
    } catch {
        git(["fetch", "--no-tags", "origin", `refs/tags/${tag}`]);
    }
}

/** Tag names that already have a GitHub release (drafts included). */
function releasedTags(slug) {
    const out = run("gh", ["api", "--paginate", `repos/${slug}/releases?per_page=100`, "--jq", ".[].tag_name"]);
    return new Set(out.split(/\r?\n/).filter(Boolean));
}

function commitOf(ref) {
    return git(["rev-parse", `${ref}^{commit}`]);
}

// --- reading a board at a commit ------------------------------------------------------------

function readJsonAt(commit, file) {
    try {
        return JSON.parse(git(["show", `${commit}:${file}`]));
    } catch {
        return null;
    }
}

/** Bytes of the board folder at a commit, without the entries the ZIP leaves out. */
function boardSize(commit, id) {
    let out;
    try {
        out = git(["ls-tree", "-r", "-l", "-z", `${commit}:boards/${id}`]);
    } catch {
        return undefined; // no boards/<id> at that commit
    }
    let size = 0;
    for (const line of out.split("\0").filter(Boolean)) {
        // "<mode> blob <oid> <size>\t<path>"
        const tab = line.indexOf("\t");
        const [, type, , bytes] = line.slice(0, tab).trim().split(/\s+/);
        if (type !== "blob") continue;
        if (line.slice(tab + 1).split("/").some((part) => EXCLUDE.has(part))) continue;
        size += Number(bytes);
    }
    return size;
}

/** Extract boards/<id> at a commit into a fresh temp dir (repo bytes, top level = board root). */
function extractBoard(commit, id) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "persephone-board-"));
    const tarFile = path.join(work, "board.tar");
    git(["archive", "--format=tar", "-o", tarFile, `${commit}:boards/${id}`]);
    fs.mkdirSync(path.join(work, "src"));
    // Relative paths: GNU tar reads "C:\..." as host:path.
    run("tar", ["-xf", "board.tar", "-C", "src"], { cwd: work });
    return { work, boardDir: path.join(work, "src") };
}

/** Copy a board folder into a fresh temp dir, dropping excluded entries. */
function stageClean(srcDir) {
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), "persephone-board-"));
    copyInto(srcDir, staging);
    return staging;
}

function copyInto(src, dst) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        if (EXCLUDE.has(entry.name)) continue;
        const s = path.join(src, entry.name);
        const d = path.join(dst, entry.name);
        if (entry.isDirectory()) copyInto(s, d);
        else if (entry.isFile()) fs.copyFileSync(s, d);
    }
}

/** Zip the CONTENTS of stageDir into outZip (entries rooted at top level). */
function zipContents(stageDir, outZip) {
    fs.rmSync(outZip, { force: true });
    if (process.platform === "win32") {
        // PowerShell Compress-Archive; `dir\*` roots entries at the top level (no wrapper folder).
        run("powershell", [
            "-NoProfile",
            "-Command",
            `Compress-Archive -Path '${stageDir}\\*' -DestinationPath '${outZip}' -Force`,
        ]);
    } else {
        // `zip -r . ` from inside the staged dir → entries rooted at top level. -X drops extra attrs.
        run("zip", ["-r", "-X", "-q", outZip, "."], { cwd: stageDir });
    }
}

function sha256File(file) {
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function readJson(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        return fallback;
    }
}

function writeJson(file, value) {
    fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}

/** Resolve the catalog `standalone` value (explicit wins; else derived from fileMasks). */
function resolveStandalone(m) {
    if (typeof m.standalone === "boolean") return m.standalone;
    return !(Array.isArray(m.fileMasks) && m.fileMasks.length > 0);
}

/** Read the declared language packs' catalog-facing name and description fields. */
function buildLocalizedCatalogMetadata(id, m, boardPath) {
    const languages = m.languages;
    if (!languages || typeof languages !== "object" || Array.isArray(languages)) return undefined;

    const folder = typeof languages.folder === "string" && languages.folder.trim()
        ? languages.folder.trim()
        : "lang";
    const languageDir = path.resolve(boardPath, folder);
    // Language folders are board inputs and must stay inside the board folder.
    if (languageDir !== boardPath && !languageDir.startsWith(`${boardPath}${path.sep}`)) {
        console.warn(`- ${id}: language folder "${folder}" is outside the board folder; skipped.`);
        return undefined;
    }

    let files;
    try {
        files = fs.readdirSync(languageDir, { withFileTypes: true })
            .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
            .map((entry) => entry.name)
            .sort();
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.warn(`- ${id}: could not read language folder "${folder}": ${error.message}`);
        }
        return undefined;
    }

    const localized = {};
    for (const file of files) {
        const filePath = path.join(languageDir, file);
        let pack;
        try {
            pack = JSON.parse(fs.readFileSync(filePath, "utf8"));
        } catch (error) {
            console.warn(`- ${id}: could not parse language pack ${filePath}: ${error.message}`);
            continue;
        }

        const messages = pack?.messages;
        if (!messages || typeof messages !== "object" || Array.isArray(messages)) continue;

        const code = file.slice(0, -".json".length);
        const locale = {};
        for (const field of ["name", "description"]) {
            const key = `manifest.${field}`;
            const value = messages[key];
            if (value === undefined) continue;
            if (typeof value !== "string") {
                console.warn(`- ${id}: ${file} ${key} must be a string; omitted.`);
                continue;
            }
            const trimmed = value.trim();
            if (!trimmed) {
                console.warn(`- ${id}: ${file} ${key} is blank; omitted.`);
                continue;
            }
            if (/\{[^{}]+\}/.test(trimmed)) {
                console.warn(`- ${id}: ${file} ${key} contains a placeholder; omitted.`);
                continue;
            }
            locale[field] = trimmed;
        }
        if (Object.keys(locale).length > 0) localized[code] = locale;
    }

    return Object.keys(localized).length > 0 ? localized : undefined;
}

/** Build the boards-manifest.json entry for a board (drops undefined fields). */
function buildCatalogEntry(id, m, archive, localized, size) {
    const entry = {
        id,
        version: m.version,
        name: m.name ?? id,
        description: m.description,
        fileMasks: m.fileMasks,
        editorName: m.editorName,
        editorKind: m.editorKind,
        standalone: resolveStandalone(m),
        minAppVersion: m.minAppVersion,
        // Bare file name only — the app resolves it against this repo's raw URL under
        // boards/<id>/ and rejects anything carrying a path separator or a scheme.
        screenshot: m.screenshot,
        archive,
        localized,
        size,
    };
    for (const k of Object.keys(entry)) if (entry[k] === undefined) delete entry[k];
    return entry;
}

/**
 * Rewrite catalog.json from the board folders: one `{ id, path }` per folder with a readable
 * board-manifest.json, sorted by id. The id is the folder name (Persephone's rule: the last
 * segment of `path` is the board id). Writes only when the content changes; returns whether it did.
 */
function writeGitCatalog(boardIds) {
    const boards = boardIds
        .filter((id) => readJson(path.join(boardsDir, id, "board-manifest.json"), null))
        .sort((a, b) => a.localeCompare(b))
        .map((id) => ({ id, path: `boards/${id}` }));
    const text = JSON.stringify({ schemaVersion: 1, boards }, null, 2) + "\n";
    let current = null;
    try {
        current = fs.readFileSync(gitCatalogPath, "utf8").replace(/\r\n/g, "\n");
    } catch {
        // Missing file: write it.
    }
    if (current === text) return false;
    if (!DRY_RUN) fs.writeFileSync(gitCatalogPath, text);
    return true;
}

function isoDate() {
    return new Date().toISOString().slice(0, 10);
}

/** The checked-out branch, which receives the manifest commit. Never a tag. */
function currentBranch() {
    const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
    if (branch !== "HEAD") return branch;
    // actions/checkout can leave HEAD detached; in a tag run GITHUB_REF_NAME is the tag.
    return process.env.GITHUB_REF_TYPE === "branch" && process.env.GITHUB_REF_NAME
        ? process.env.GITHUB_REF_NAME
        : "main";
}

/**
 * Push HEAD explicitly to the branch (a bare `git push` is unreliable in CI). When the branch
 * moved during the run, rebase the manifest commit onto it once and push again: the releases
 * already exist, and a lost manifest commit would never be retried.
 */
function pushToBranch(branch) {
    try {
        git(["push", "origin", `HEAD:${branch}`]);
    } catch {
        console.log(`Push to ${branch} was rejected; rebasing the manifest commit onto it.`);
        git(["fetch", "origin", branch]);
        git(["rebase", "FETCH_HEAD"]);
        git(["push", "origin", `HEAD:${branch}`]);
    }
}

// --- one release ----------------------------------------------------------------------------

/**
 * Release one candidate: `{ id, version, tag, commit, tagExists }`. Returns the published record,
 * or null when the release commit does not hold that version (the tag is reported and skipped).
 */
function releaseOne(slug, c) {
    const m = readJsonAt(c.commit, `boards/${c.id}/board-manifest.json`);
    if (!m || m.version !== c.version) {
        console.warn(
            `- ${c.id}: ${c.tag} points at ${c.commit.slice(0, 7)}, where boards/${c.id}/board-manifest.json ` +
                (m ? `has version ${m.version}` : "is missing") + " — skipped.",
        );
        return null;
    }
    const prerelease = parseSemver(c.version).pre.length > 0;
    const size = boardSize(c.commit, c.id);
    const where = c.tagExists ? `existing tag at ${c.commit.slice(0, 7)}` : `new tag at HEAD ${c.commit.slice(0, 7)}`;
    console.log(`- ${c.id}: releasing ${c.tag} (${where}${prerelease ? ", pre-release" : ""}) …`);
    if (DRY_RUN) return { ...c, manifest: m, prerelease, size, archive: null, localized: undefined };

    const zipPath = path.join(repoRoot, `${c.id}.zip`);
    const { work, boardDir } = extractBoard(c.commit, c.id);
    let localized;
    try {
        localized = buildLocalizedCatalogMetadata(c.id, m, boardDir);
        const staging = stageClean(boardDir);
        try {
            zipContents(staging, zipPath);
        } finally {
            fs.rmSync(staging, { recursive: true, force: true });
        }
    } finally {
        fs.rmSync(work, { recursive: true, force: true });
    }

    const args = ["release", "create", c.tag, zipPath, "--repo", slug,
        "--title", `${m.name ?? c.id} v${m.version}`,
        "--notes", `Automated release of ${m.name ?? c.id} v${m.version}.`];
    // An existing tag (pushed by Persephone) is used as it is; otherwise gh creates it at HEAD.
    if (c.tagExists) args.push("--verify-tag");
    else args.push("--target", c.commit);
    if (prerelease) args.push("--prerelease");
    // An older version released late (a tag below the board's newest) must not take "Latest".
    else if (c.older) args.push("--latest=false");
    run("gh", args);

    const archive = {
        url: `https://github.com/${slug}/releases/download/${c.tag}/${c.id}.zip`,
        size: fs.statSync(zipPath).size,
        sha256: sha256File(zipPath),
    };
    fs.rmSync(zipPath, { force: true });
    return { ...c, manifest: m, prerelease, size, archive, localized };
}

/** Write a published release into boards-manifest.json and the board's versions-manifest.json. */
function recordInManifests(catalog, p) {
    const m = p.manifest;
    const current = catalog.boards.find((b) => b.id === p.id);
    if (!current || !parseSemver(current.version) || compareSemver(p.version, current.version) >= 0) {
        catalog.boards = catalog.boards.filter((b) => b.id !== p.id);
        catalog.boards.push(buildCatalogEntry(p.id, m, p.archive, p.localized, p.size));
        catalog.boards.sort((a, b) => a.id.localeCompare(b.id));
    } else {
        console.log(`  ${p.id}: boards-manifest.json keeps the newer ${current.version}.`);
    }

    // The version history on this branch, newest first: insert by semver, leave the rest in place.
    const vmPath = path.join(boardsDir, p.id, "versions-manifest.json");
    const vm = readJson(vmPath, { schemaVersion: 1, id: p.id, versions: [] });
    vm.schemaVersion = vm.schemaVersion || 1;
    vm.id = p.id;
    vm.versions = Array.isArray(vm.versions) ? vm.versions.filter((v) => v.version !== p.version) : [];
    const historyEntry = { version: p.version, date: isoDate(), archive: p.archive };
    if (m.minAppVersion) historyEntry.minAppVersion = m.minAppVersion;
    let at = vm.versions.findIndex((v) => parseSemver(v.version) && compareSemver(v.version, p.version) < 0);
    if (at < 0) at = vm.versions.length;
    vm.versions.splice(at, 0, historyEntry);
    if (!DRY_RUN) writeJson(vmPath, vm);
    return path.relative(repoRoot, vmPath).split(path.sep).join("/");
}

/** Fill in `size` on entries written before it existed, from their release tag. */
function backfillSizes(catalog, tagCommits) {
    const filled = [];
    catalog.boards = catalog.boards.map((entry) => {
        if (typeof entry.size === "number") return entry;
        const tag = `${entry.id}-v${entry.version}`;
        const commit = tagCommits.get(tag);
        if (commit) ensureCommit(tag, commit);
        const size = commit ? boardSize(commit, entry.id) : undefined;
        if (size === undefined) return entry;
        filled.push(entry.id);
        return { ...entry, size };
    });
    return filled;
}

function setOutput(name, value) {
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

function main() {
    if (!fs.existsSync(boardsDir)) {
        console.log("No boards/ directory — nothing to publish.");
        return;
    }
    if (DRY_RUN) console.log("Dry run: nothing is released, written, committed or pushed.\n");
    const slug = repoSlug();
    const boardIds = fs
        .readdirSync(boardsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name);

    const tagCommits = remoteTags();
    const tags = boardTags(boardIds, tagCommits);
    const tagSet = new Set(tags.map((t) => t.tag));
    const released = releasedTags(slug);
    const head = commitOf("HEAD");

    // Tags without a release (pushed by Persephone), released from the tagged commit.
    const candidates = tags
        .filter((t) => !released.has(t.tag))
        .map((t) => {
            ensureCommit(t.tag, t.commit);
            return { ...t, tagExists: true };
        });

    // The current version of each board folder, released at HEAD when it has no tag yet.
    for (const id of boardIds) {
        const m = readJson(path.join(boardsDir, id, "board-manifest.json"), null);
        if (!m) {
            console.log(`- ${id}: no readable board-manifest.json — skipped.`);
            continue;
        }
        if (!m.version) {
            console.log(`- ${id}: manifest has no "version" — skipped (nothing to release).`);
            continue;
        }
        if (!parseSemver(m.version)) {
            console.warn(`- ${id}: version "${m.version}" is not semver — skipped.`);
            continue;
        }
        const tag = `${id}-v${m.version}`;
        if (!tagSet.has(tag)) candidates.push({ tag, id, version: m.version, commit: head, tagExists: false });
    }
    candidates.sort((a, b) => a.id.localeCompare(b.id) || compareSemver(a.version, b.version));

    const catalog = readJson(catalogPath, { schemaVersion: 1, boards: [] });
    catalog.schemaVersion = catalog.schemaVersion || 1;
    catalog.boards = Array.isArray(catalog.boards) ? catalog.boards : [];

    const published = [];
    const changedPaths = new Set();
    for (const c of candidates) {
        const current = catalog.boards.find((b) => b.id === c.id);
        c.older = Boolean(current && parseSemver(current.version) && compareSemver(c.version, current.version) < 0);
        // A failure skips this release only: the releases made before it still need their manifest
        // commit, because the next run sees their GitHub releases and skips them. The run fails at the end.
        let p;
        try {
            p = releaseOne(slug, c);
        } catch (error) {
            console.error(`- ${c.id}: ${c.tag} failed: ${String(error.stderr || error.message).trim()}`);
            process.exitCode = 1;
            continue;
        }
        if (!p) continue;
        published.push(p);
        if (p.prerelease) continue;
        changedPaths.add(recordInManifests(catalog, p));
        changedPaths.add("boards-manifest.json");
    }

    const filled = backfillSizes(catalog, tagCommits);
    if (filled.length) {
        console.log(`size added to boards-manifest.json for: ${filled.join(", ")}`);
        changedPaths.add("boards-manifest.json");
    }
    if (changedPaths.has("boards-manifest.json") && !DRY_RUN) writeJson(catalogPath, catalog);
    if (writeGitCatalog(boardIds)) {
        console.log("catalog.json changed.");
        changedPaths.add("catalog.json");
    }

    const summary = published.map((p) => p.tag).join(", ");
    setOutput("published", published.some((p) => !p.prerelease) ? "true" : "false");
    if (!published.length) console.log("Nothing to publish — every board release has a GitHub release.");
    else if (!DRY_RUN) {
        console.log(`\nPublished: ${summary}`);
        for (const p of published) {
            console.log(`  ${p.tag}  zip ${p.archive.size} bytes  board ${p.size} bytes  sha256=${p.archive.sha256}`);
        }
    }
    if (!changedPaths.size) return;
    if (DRY_RUN) {
        console.log(`\nWould commit: ${[...changedPaths].join(", ")}`);
        return;
    }

    // In CI the checkout token + configured identity make the push work; GITHUB_TOKEN commits
    // don't retrigger the workflow.
    git(["add", "--", ...changedPaths]);
    const message = published.length
        ? `Publish ${summary}`
        : `Update ${[...changedPaths].join(" and ")}`;
    git(["commit", "-m", message]);
    pushToBranch(currentBranch());
}

main();

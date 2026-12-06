#!/usr/bin/env node
// Publishes every board under boards/ whose board-manifest.json `version` has no
// matching `<id>-v<version>` git release tag yet.
//
// Dual-mode: run by the GitHub Action (.github/workflows/publish-boards.yml on push
// to main) or locally as a manual fallback. Requires `gh` (authenticated, repo +
// workflow scopes) and `git` on PATH. No npm dependencies.
//
// For each board that needs a release it:
//   1. zips the board folder CONTENTS (entries at top level, no wrapper dir),
//      excluding dev junk (ui.log, versions-manifest.json, .git, node_modules),
//   2. `gh release create <id>-v<version> <id>.zip` (per-board tag),
//   3. computes the asset's size + sha256 (of the exact uploaded bytes),
//   4. rewrites that board's entry in boards-manifest.json (latest only),
//   5. prepends the version to boards/<id>/versions-manifest.json (full history),
//   6. commits + pushes the manifest changes.
//
// Every run also rewrites catalog.json at the repo root — the git catalog that
// Persephone's git board sources read: `{ schemaVersion, boards: [{ id, path }] }`, one
// entry per board folder with a readable board-manifest.json. Releases are the
// `<id>-v<version>` tags this script already creates. When nothing is released but
// catalog.json changed (a new or removed board folder), only catalog.json is committed.
//
// The board-manifest.json `version` is the single source of truth. All catalog
// manifests are machine-written here — never hand-edited.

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
        ...opts,
    }).trim();
}

/** owner/repo parsed from the origin remote (https or ssh form). */
function repoSlug() {
    const url = run("git", ["-C", repoRoot, "config", "--get", "remote.origin.url"]);
    const m = url.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/i);
    if (!m) throw new Error(`Cannot parse owner/repo from origin remote: ${url}`);
    return { owner: m[1], repo: m[2] };
}

function tagExists(tag) {
    const out = run("git", ["-C", repoRoot, "tag", "--list", tag]);
    return out.split(/\r?\n/).map((s) => s.trim()).includes(tag);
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
function buildLocalizedCatalogMetadata(id, m) {
    const languages = m.languages;
    if (!languages || typeof languages !== "object" || Array.isArray(languages)) return undefined;

    const folder = typeof languages.folder === "string" && languages.folder.trim()
        ? languages.folder.trim()
        : "lang";
    const boardPath = path.join(boardsDir, id);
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
function buildCatalogEntry(id, m, archive) {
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
        localized: buildLocalizedCatalogMetadata(id, m),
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
    fs.writeFileSync(gitCatalogPath, text);
    return true;
}

function isoDate() {
    return new Date().toISOString().slice(0, 10);
}

/**
 * Push explicitly to the current branch. actions/checkout can leave HEAD detached or on a
 * branch without a tracking upstream, so a bare `git push` is unreliable in CI — resolve
 * the branch (falling back to GITHUB_REF_NAME) and push HEAD to it.
 */
function pushCurrentBranch() {
    let branch = run("git", ["-C", repoRoot, "rev-parse", "--abbrev-ref", "HEAD"]);
    if (branch === "HEAD") branch = process.env.GITHUB_REF_NAME || "main";
    run("git", ["-C", repoRoot, "push", "origin", `HEAD:${branch}`]);
}

function main() {
    if (!fs.existsSync(boardsDir)) {
        console.log("No boards/ directory — nothing to publish.");
        return;
    }
    const { owner, repo } = repoSlug();
    const boardIds = fs
        .readdirSync(boardsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name);

    const published = [];
    for (const id of boardIds) {
        const boardPath = path.join(boardsDir, id);
        const manifestPath = path.join(boardPath, "board-manifest.json");
        const m = readJson(manifestPath, null);
        if (!m) {
            console.log(`- ${id}: no readable board-manifest.json — skipped.`);
            continue;
        }
        if (!m.version) {
            console.log(`- ${id}: manifest has no "version" — skipped (nothing to release).`);
            continue;
        }
        const tag = `${id}-v${m.version}`;
        if (tagExists(tag)) {
            console.log(`- ${id}: ${tag} already released — skipped.`);
            continue;
        }

        console.log(`- ${id}: releasing ${tag} …`);
        const zipPath = path.join(repoRoot, `${id}.zip`);
        const staging = stageClean(boardPath);
        try {
            zipContents(staging, zipPath);
        } finally {
            fs.rmSync(staging, { recursive: true, force: true });
        }

        // Create the release with the ZIP asset. gh also creates the git tag.
        run("gh", [
            "release",
            "create",
            tag,
            zipPath,
            "--repo",
            `${owner}/${repo}`,
            "--title",
            `${m.name ?? id} v${m.version}`,
            "--notes",
            `Automated release of ${m.name ?? id} v${m.version}.`,
        ]);

        const size = fs.statSync(zipPath).size;
        const sha256 = sha256File(zipPath);
        const url = `https://github.com/${owner}/${repo}/releases/download/${tag}/${id}.zip`;
        const archive = { url, size, sha256 };
        fs.rmSync(zipPath, { force: true });

        // 4. Rewrite the catalog entry (replace-by-id, keep the rest).
        const catalog = readJson(catalogPath, { schemaVersion: 1, boards: [] });
        catalog.schemaVersion = catalog.schemaVersion || 1;
        catalog.boards = Array.isArray(catalog.boards) ? catalog.boards : [];
        catalog.boards = catalog.boards.filter((b) => b.id !== id);
        catalog.boards.push(buildCatalogEntry(id, m, archive));
        catalog.boards.sort((a, b) => a.id.localeCompare(b.id));
        writeJson(catalogPath, catalog);

        // 5. Prepend to the per-board version history.
        const vmPath = path.join(boardPath, "versions-manifest.json");
        const vm = readJson(vmPath, { schemaVersion: 1, id, versions: [] });
        vm.schemaVersion = vm.schemaVersion || 1;
        vm.id = id;
        vm.versions = Array.isArray(vm.versions) ? vm.versions : [];
        vm.versions = vm.versions.filter((v) => v.version !== m.version);
        const historyEntry = { version: m.version, date: isoDate(), archive };
        if (m.minAppVersion) historyEntry.minAppVersion = m.minAppVersion;
        vm.versions.unshift(historyEntry);
        writeJson(vmPath, vm);

        published.push({ id, tag, size, sha256 });
    }

    const gitCatalogChanged = writeGitCatalog(boardIds);

    if (published.length === 0) {
        console.log("Nothing to publish — all board versions are already released.");
        if (!gitCatalogChanged) return;
        // Only the board list changed: commit catalog.json alone.
        console.log("catalog.json changed — committing it.");
        run("git", ["-C", repoRoot, "add", "--", "catalog.json"]);
        run("git", ["-C", repoRoot, "commit", "-m", "Update catalog.json"]);
        pushCurrentBranch();
        return;
    }

    // 6. Commit + push the manifest changes (catalog.json included when it changed). In CI
    //    the checkout token + configured identity make the push work; GITHUB_TOKEN commits
    //    don't retrigger the workflow.
    run("git", ["-C", repoRoot, "add", "-A"]);
    const summary = published.map((p) => p.tag).join(", ");
    run("git", ["-C", repoRoot, "commit", "-m", `Publish ${summary}`]);
    pushCurrentBranch();

    console.log(`\nPublished: ${summary}`);
    for (const p of published) console.log(`  ${p.tag}  ${p.size} bytes  sha256=${p.sha256}`);
}

main();

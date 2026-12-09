// Identical copy in boards/ssh/scripts and boards/kudu/scripts. Edit both.
// Bundles the headless screen mirror (xterm headless + serialize + unicode11) into lib/xterm-mirror.bundle.cjs,
// copies the license files and appends the versions to lib/VERSION.txt.
import { access, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { builtinModules } from "node:module";
import { build } from "esbuild";

const boardRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modules = path.join(boardRoot, "node_modules");
const lib = path.join(boardRoot, "lib");
const outputFile = path.join(lib, "xterm-mirror.bundle.cjs");
const MARKER = "xterm headless screen mirror";

await mkdir(lib, { recursive: true });
const result = await build({
    entryPoints: [path.join(boardRoot, "scripts", "xterm-mirror-entry.cjs")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: outputFile,
    metafile: true,
});

const builtins = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);
const unexpected = [];
for (const output of Object.values(result.metafile.outputs)) {
    for (const item of output.imports || []) {
        if (!item.external) continue;
        if (!builtins.has(item.path)) unexpected.push(item.path);
    }
}
if (unexpected.length) throw new Error(`Unexpected external runtime imports: ${[...new Set(unexpected)].join(", ")}`);

// @xterm/headless and @xterm/addon-serialize ship no LICENSE file; they are MIT under the same xterm.js
// license text as @xterm/addon-unicode11, which does ship it.
const packages = ["@xterm/headless", "@xterm/addon-serialize", "@xterm/addon-unicode11"];
const fallbackLicense = path.join(modules, "@xterm/addon-unicode11", "LICENSE");
const versionLines = [];
for (const name of packages) {
    const packageJson = JSON.parse(await readFile(path.join(modules, name, "package.json"), "utf8"));
    if (packageJson.license !== "MIT") throw new Error(`${name} is not MIT licensed.`);
    const own = path.join(modules, name, "LICENSE");
    const source = await exists(own) ? own : fallbackLicense;
    const stem = name === "@xterm/headless" ? "xterm-headless" : name.split("/").at(-1);
    await cp(source, path.join(lib, `LICENSE-${stem}`));
    versionLines.push(`${name} ${packageJson.version} (MIT; see LICENSE-${stem})`);
}

const versionFile = path.join(lib, "VERSION.txt");
const existing = (await exists(versionFile) ? await readFile(versionFile, "utf8") : "")
    .split("\n\n").filter((block) => block.trim() && !block.startsWith(MARKER));
const block = `${MARKER}, bundled into xterm-mirror.bundle.cjs by scripts/build-xterm-mirror.mjs\n${versionLines.map((line) => `    ${line}`).join("\n")}`;
await writeFile(versionFile, `${[...existing.map((item) => item.replace(/\n+$/u, "")), block].join("\n\n")}\n`, "utf8");

console.log(`Bundled the xterm mirror into ${path.relative(boardRoot, outputFile)}; audited ${Object.keys(result.metafile.outputs).length} output(s).`);

async function exists(file) { try { await access(file); return true; } catch { return false; } }

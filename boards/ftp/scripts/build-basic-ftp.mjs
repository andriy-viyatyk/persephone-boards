import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { createRequire, builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const entry = require.resolve("basic-ftp");
const output = path.join(root, "lib", "basic-ftp.bundle.cjs");
const builtins = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);
await mkdir(path.dirname(output), { recursive:true });
const result = await build({ entryPoints:[entry], bundle:true, platform:"node", format:"cjs", outfile:output, metafile:true });
const bad = [];
for (const emitted of Object.values(result.metafile.outputs)) for (const item of emitted.imports || []) {
    if (!item.external) continue;
    const specifier = item.path;
    const relative = specifier.startsWith("./") || specifier.startsWith("../");
    const absolute = path.isAbsolute(specifier) || /^[A-Za-z]:[\\/]/u.test(specifier);
    const native = specifier.endsWith(".node");
    if (native || relative || absolute || !builtins.has(specifier)) bad.push(specifier);
}
if (bad.length) throw new Error(`Unexpected external runtime imports: ${[...new Set(bad)].join(", ")}`);
const packageJson = JSON.parse(await readFile(path.resolve(path.dirname(entry), "../package.json"), "utf8"));
console.log(`Bundled basic-ftp ${packageJson.version} to lib/basic-ftp.bundle.cjs; audited ${Object.keys(result.metafile.outputs).length} output(s).`);

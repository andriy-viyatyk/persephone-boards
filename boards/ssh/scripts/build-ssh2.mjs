import { access, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { builtinModules } from "node:module";
import { build } from "esbuild";

const boardRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = path.join(boardRoot, "lib");
const outputFile = path.join(outputDirectory, "ssh2.bundle.cjs");
const entryPoint = path.join(boardRoot, "node_modules", "ssh2", "lib", "index.js");

await mkdir(outputDirectory, { recursive: true });
const result = await build({
    entryPoints: [entryPoint],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: outputFile,
    external: ["cpu-features", "*.node"],
    metafile: true,
});

const builtins = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);
const unexpected = [];
for (const [outputPath, output] of Object.entries(result.metafile.outputs)) {
    for (const item of output.imports || []) {
        if (!item.external) continue;
        const bare = !item.path.startsWith("node:") && !path.isAbsolute(item.path) && !item.path.startsWith("./") && !item.path.startsWith("../");
        if (item.path === "cpu-features") continue; // ssh2 loads this optional optimization inside try/catch.
        if (item.path.endsWith(".node")) {
            // ssh2 guards this optional native crypto addon with try/catch. Externalize it and
            // verify that the committed bundle directory cannot resolve such a file.
            try {
                await access(path.resolve(path.dirname(outputPath), item.path));
                throw new Error(`Native addon is present beside bundle output: ${item.path}`);
            } catch (error) {
                if (error?.message?.startsWith("Native addon is present")) throw error;
            }
            continue;
        }
        if (bare && !builtins.has(item.path)) unexpected.push(item.path);
    }
}
if (unexpected.length) throw new Error(`Unexpected external runtime imports: ${[...new Set(unexpected)].join(", ")}`);

const emitted = await readFile(outputFile, "utf8");
if (!/cpu-features/u.test(emitted)) throw new Error("Expected guarded optional cpu-features fallback was not found.");

console.log(`Bundled ssh2 into ${path.relative(boardRoot, outputFile)}; audited ${Object.keys(result.metafile.outputs).length} output(s).`);

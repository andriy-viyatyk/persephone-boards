import { access, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modules = path.join(root, "node_modules");
const lib = path.join(root, "lib");
const lock = JSON.parse(await readFile(path.join(root, "package-lock.json"), "utf8"));
await mkdir(lib, { recursive: true });

await cp(path.join(modules, "@xterm/xterm/css/xterm.css"), path.join(lib, "xterm.css"));

const packages = [
  ["@xterm/xterm", "LICENSE"],
  ["@xterm/addon-fit", "LICENSE"],
  ["@xterm/addon-webgl", "LICENSE"],
  ["@xterm/addon-search", "LICENSE"],
  ["@xterm/addon-web-links", "LICENSE"],
  ["@xterm/addon-unicode11", "LICENSE"],
  ["@xterm/addon-serialize", "LICENSE"]
];
const versionLines = ["Terminal browser runtime build", "", "Pinned direct packages:"];
for (const [name, license] of packages) {
  const packageJson = JSON.parse(await readFile(path.join(modules, name, "package.json"), "utf8"));
  const stem = name.split("/").at(-1);
  const licensePath = path.join(modules, name, license);
  try { await access(licensePath); }
  catch { if (packageJson.license !== "MIT") throw new Error(`Missing license text for ${name}`); }
  await cp(packageJson.license === "MIT" && !(await exists(licensePath)) ? path.join(modules, "@xterm/xterm/LICENSE") : licensePath, path.join(lib, `LICENSE-${stem}`));
  versionLines.push(`- ${name}@${packageJson.version} (${packageJson.license})`);
}
versionLines.push("", "Locked dependency graph (package-lock.json):");
for (const [key, meta] of Object.entries(lock.packages)) {
  if (key && meta.version) versionLines.push(`- ${key.startsWith("node_modules/") ? key.slice("node_modules/".length) : key}@${meta.version}`);
}
await writeFile(path.join(lib, "VERSION.txt"), `${versionLines.join("\n")}\n`, "utf8");
console.log(`Copied xterm CSS, licenses and version metadata into ${path.relative(root, lib)}`);

async function exists(file) { try { await access(file); return true; } catch { return false; } }

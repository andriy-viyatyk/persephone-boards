// The boards ftp, kudu and ssh have the same page; only src/kind.js, lang/ and the service differ. Each has its own copy, because a board
// is installed alone. This says whether the copies are the same, and with --copy makes them so.
//
//   node scripts/connection-boards.mjs                  compares; exit code 1 when they differ
//   node scripts/connection-boards.mjs --copy [from]    copies from that board, ssh without a name

import { copyFile, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BOARDS = ["ftp", "kudu", "ssh"];
const OWN = ["src/kind.js"];
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "boards");

const isCopy = process.argv[2] === "--copy";
const from = process.argv[3] ?? "ssh";
if ((process.argv[2] && !isCopy) || !BOARDS.includes(from)) throw new Error(`Usage: connection-boards.mjs [--copy [${BOARDS.join("|")}]]`);

const inFolder = async (board, folder) => (await readdir(join(root, board, folder))).map((name) => `${folder}/${name}`);
const filesOf = async (board) => ["index.html", "app.js", "style.css", ...(await inFolder(board, "src")), ...(await inFolder(board, "lib/ui-kit"))].filter((file) => !OWN.includes(file));

let isSame = true;
for (const board of BOARDS.filter((name) => name !== from)) {
    if (isCopy) {
        for (const folder of ["src", "lib/ui-kit"]) await mkdir(join(root, board, folder), { recursive: true });
        for (const file of await filesOf(from)) await copyFile(join(root, from, file), join(root, board, file));
    }
    for (const file of new Set([...(await filesOf(from)), ...(await filesOf(board))])) {
        const [one, other] = await Promise.all([from, board].map((name) => readFile(join(root, name, file), "utf8").then((text) => text.replaceAll("\r\n", "\n"), () => null)));
        if (one !== null && one === other) continue; // git may have written other line ends
        isSame = false;
        console.log(`${file}: ${one !== null && other !== null ? "differs" : "is only"} in ${one ? from : board}${one !== null && other !== null ? ` and ${board}` : ""}`);
    }
}
console.log(isSame ? "The pages are the same." : "");
process.exitCode = isSame ? 0 : 1;

// The hashes of the whole file. They come later than everything else, which needs only the tables at its beginning.

/**
 * { sha256, sha1, md5 }, each a promise of its text. `isCurrent` says whether somebody still waits for them: another file may have been
 * opened meanwhile, and MD5, which the browser doesn't have, takes a while for a large one.
 */
export function startHashes(bytes, isCurrent) {
    const digest = async (algorithm) => {
        await nextFrame(); // the page first
        const hash = new Uint8Array(await crypto.subtle.digest(algorithm, bytes));
        return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
    };
    const md5 = async () => {
        await nextFrame();
        return window.md5hexInSteps(bytes, async () => {
            if (!isCurrent()) throw new Error("Another file was opened.");
            await new Promise((resolve) => setTimeout(resolve));
        });
    };
    const hashes = { sha256: digest("SHA-256"), sha1: digest("SHA-1"), md5: md5() };
    for (const hash of Object.values(hashes)) hash.catch(() => {}); // told where it is shown, if it is
    return hashes;
}

// Not only requestAnimationFrame: it never comes while the page is hidden.
const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 30));

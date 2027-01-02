// Keeps the game while the page is closed: in persephone.state, or, in the VS Code extension, which has none, in persephone.pageState as JSON.

const { state, pageState } = window.persephone;
const KEY = "game";

/** What was kept, or undefined. Nothing that is kept can keep the board from opening. */
export async function readGame() {
    try {
        if (!state) return JSON.parse(await pageState.get(KEY));
        state.init({ [KEY]: null }, { restorableKeys: [KEY] });
        return (await state.get())?.[KEY] ?? undefined;
    } catch {
        return undefined;
    }
}

export function keepGame(game) {
    game.listen(async ({ type }) => {
        if (type === "arrows" || type === "agent") return;
        const kept = game.toKeep();
        try {
            await (state ? state.merge({ [KEY]: kept }) : pageState.set(KEY, JSON.stringify(kept)));
        } catch (error) {
            console.error("The game isn't kept:", error);
        }
    });
}

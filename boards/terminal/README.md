# Terminal

Terminal binds each Persephone page to one local or remote v1 terminal provider, fixed when the page opens. Opening the board yourself gives a page on this computer. A remote page comes from another board or an agent: for example, **Open Terminal** on a saved connection in the SSH board opens a Terminal page bound to that server. The page title is `Terminal — <connection>` for a saved connection and `Terminal — Local` otherwise. A saved binding is never silently switched if its provider or connection becomes unavailable.

## Use

A new page opens its default shell right away. **New terminal** and `+` open another default-shell session; click the chevron next to it for a menu of every shell (the default first, checked); one click opens the chosen shell. Tabs keep their own terminal and process while inactive. Close a tab to end its process. Ended tabs can be started again with **Restart**. Reloading the board or moving the page to another window keeps the running processes when the provider supports it, and the tabs come back with their screen and scrollback. Restarting Persephone, or a provider without that support, restores the binding and tab layout as ended tabs; choose **Restart** to start a process again.

The board has no toolbar or footer of its own; it uses Persephone's. The page toolbar shows the page's target (`Local`, or the connection and provider) and has **Restart** (while the visible tab has ended), Find (the search icon, or `Ctrl+Shift+F`) and the font size (the **f** icon; its menu checks the current size). The font size applies to every tab and saves its choice for the board. Notices and errors appear in the page footer.

The left panel opens collapsed to its icon column; it can be resized, and the last width you set is remembered for new Terminal pages. Tabs can be dragged to reorder them. Like the browser page's tab panel, it narrows to one icon column: hover a tab there to see its title and close button, and hover `+` to reach the shell chevron. `Ctrl+Arrow Up/Down` also reorders the focused tab.

## Agent access

The agent-visible `terminal.session@1` open capability always creates a new Terminal page. Its result envelope contains `{ pageId, result }`; `{ provider: "local" }` opens a shell on this computer, and `{ connection: "persephone-vm" }` (a saved connection's ID or visible label) picks its provider by itself when exactly one provider has it. With neither field the page opens a local shell. A successful open returns `{ tabId }`. Invalid targets and failed initial opens return an error and discard that page.

`targets()` on a page model lists providers and saved connection IDs to pass to `terminal.session`; a page's binding cannot be changed after it opens. Use `newTab()` on a page model to open another tab on its existing binding. Each tab exposes `run`, `screen`, `type`, `keys`, and `waitFor` (as well as `scrollback` and `activate`).

`run(command, { timeoutMs? })` types one visible, single-line command and presses Enter. Results are best-effort, cooperative, visible, and unauthenticated: OSC markers or fallback sentinels can be forged, and user typing or shell behavior can defeat capture. It refuses an active TUI screen, caps output to the final 16,000 UTF-8 bytes, and leaves the process running on timeout. Use `screen()` for the visible xterm buffer, `type(text)` for literal input without Enter, `keys(spec)` for supported keys, and `waitFor(textOrRegex, { timeoutMs? })` for rendered text. These operations allow up to 600,000 ms; regex scans are bounded to 5,000 lines.

## Permissions

The board declares `terminal@1` in `uses`. Persephone presents that capability grant as Full access. Clipboard reads are enabled for paste; clipboard writes are available for copy. The board does not request filesystem, execution, service, app scripting, network, or external-link permissions. Link activation is routed through Persephone's link opener.

## Keyboard shortcuts

While a terminal has focus, keys go to the terminal, including `Ctrl+W`, `Ctrl+S`, `Ctrl+Tab`, `Ctrl+N`, `Ctrl+O`, and function keys. Exceptions:

- `Ctrl+Shift+C`: copy the terminal selection.
- `Ctrl+Shift+V`: paste from the clipboard.
- `Ctrl+Shift+PageUp` / `Ctrl+Shift+PageDown`: previous / next terminal tab, wrapping.
- `Ctrl+Shift+T`: open a default-shell terminal on the page's binding.
- `Ctrl+Alt+[` / `Ctrl+Alt+]`: switch themes through Persephone.

With focus outside the terminal, Persephone's normal app shortcuts work. Right-click inside a terminal pastes clipboard text.

## Lifecycle and limits

Each page owns its terminal channels. Page state stores provider and connection identifiers, shell IDs, each tab's provider session ID, tab titles and order, selection, and panel width; it never stores credentials, environment variables, output, or channel handles. When the page frame goes away (a reload or a page move) a provider that supports resume keeps the sessions, and the board re-attaches them on load with their screen and scrollback; the agent `run` waits for the next prompt after that, because prompt markers are not restored. A session that ended meanwhile shows its final output and exit status. Tabs whose session is gone, and tabs of a provider without resume, stay ended until restarted. Closing a tab ends its process; closing the page ends all of its sessions; providers may not stop processes detached from their process tree. Each page can have up to 16 live channels. A lost provider or connection leaves the saved binding available for recovery.

## Rebuild

Node.js and the pinned packages in `package-lock.json` are required. From this folder, run `npm run build`. The script writes browser bundles, xterm CSS, license copies, and package metadata under `lib/`. The board loads only these local files and has no runtime `node_modules` or CDN dependency.

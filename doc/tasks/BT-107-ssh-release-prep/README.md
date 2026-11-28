# BT-107: SSH board verification and release prep

## Status

**Status:** Implemented
**Priority:** Medium
**Board id:** `ssh`
**Started:** 2026-11-28
**Completed:** —

## Goal

Run the EPIC-219 exit checks for the SSH board through the live Persephone UI on `persephone-vm`, and prepare the board for its first catalog release (README, WHATS-NEW, screenshot, `minAppVersion`).

## Verification (Claude, 2026-11-28, persephone-vm only)

Done through the board page and Explorer in a running dev Persephone (bridge 1.67.0), plus the Node provider suites recorded in BT-104/105/106.

- **Private key, SFTP** (existing `persephone-vm` connection, key path `~/.ssh/persephone-vm`): browse, open/edit/save, upload/download, mkdir/rename/delete, read-only refusals (BT-104); watch (BT-105).
- **Password auth:** a temporary sshd on port 2223 (password login, `UsePAM yes`, one throwaway user) next to the VM's own sshd, which has password login off. Added through **Add connection**: first test showed the VM host-key fingerprint (matches `ssh-keygen -lf`), **Trust key**, second test "Authentication succeeded"; **Open** listed the user's home. The user, config and sshd were removed afterwards.
- **Exec fallback through the UI:** the no-SFTP sshd on port 2222 (see BT-106), private key with a `~` key path and start folder `/home/dev/persephone-ssh-test`: own host key shown and trusted, tree listed the folder, a file opened, was edited and saved (content on the server matched, no temp file left). The running service first showed "SFTP is unavailable" because it still ran pre-BT-106 code; a service restart fixed it.
- **Delete** of a password connection removed its secret variable (only `SSH_CONNECTIONS` remained).
- **Start folder `~`** is rejected by the form by design: an empty start folder means the remote home.
- **Clean checkout:** `git archive` of `boards/ssh` into a folder with no `node_modules` above it loads `lib/ssh2.bundle.cjs` (`Client`, `utils.parseKey` present).
- **Not verified:** SSH-agent authentication. The Windows `ssh-agent` service on the dev machine is disabled; enabling it is a host configuration change left to the user. BusyBox/BSD userlands for the exec fallback.

## Release prep

- `README.md` (user-facing), `WHATS-NEW.md` consolidated under `## 1.0.0` (the board was never released), manifest description updated, `screenshot.png` (1120×700, board page with the test VM and two demo connections on RFC 5737 documentation addresses; no personal data) declared in the manifest.
- `minAppVersion` `5.0.24` = the Persephone version on `upcoming-v5.0.24`, which carries bridge 1.67.0 (`BOARD_BRIDGE_VERSION`), US-2259/US-2260 and the EPIC-219 host fixes (New File in board trees, startup deadlock, watch-subscription leak). Version check: manifest `1.0.0` == top WHATS-NEW heading; no `ssh-v*` tag exists.
- **Publishing waits** for the Persephone 5.0.24 release; then merge `develop` → `main`.

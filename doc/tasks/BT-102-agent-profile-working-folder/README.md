# BT-102: Agent Chat — a working folder per agent profile

## Status

**Status:** In Progress (implemented; live check pending)
**Priority:** Medium
**Board id:** `claude-agent` (Agent Chat)
**Started:** 2026-11-23
**Completed:** —

## Goal

An agent profile can name its own working folder, so a chat in one project can invite an agent that
works in another project. For example, a customer-project chat invites an "av-grid" agent to fix a
grid bug, or a "Persephone" agent to fix a test-runner problem. An empty folder keeps today's
behaviour: the joined agent shares the chat's folder.

## Background

Joined agents already carry a working folder. It is simply always copied from the main session.

- `scripts/service.mjs` `addGroupParticipant()` builds the participant row with
  `cwd: group.mainSession.open.cwd` and opens the provider session with `cwd: participant.cwd`.
- Every resume path already prefers the stored participant folder:
  `cwd: participant.cwd || group.mainSession.open.cwd` (service.mjs, group re-open and
  `participant-observer`). `readParticipants()` already validates `row.cwd` as an absolute path.
  Saved chats therefore need no migration.
- The permission hook calls `hookDecision(..., session.open.cwd)`, so the **auto-edit** preset is
  already limited to the joined session's own folder. With a profile folder, that limit moves to the
  profile's project.
- Claude sessions load `settingSources: user, project, local`, so a joined Claude agent in another
  folder picks up that project's `CLAUDE.md`. Codex reads that folder's `AGENTS.md` the same way. This is
  the main benefit: the invited agent knows its own project's rules.
- Profiles live in `group-chat/profiles.json`. `PROFILE_FIELDS` in service.mjs is a closed list, and
  `validateProfile()` requires every field except `color`.
- Profile editor: `renderProfileCard()` / `updateProfileField()` in `app.js`. A folder picker
  already exists for a new chat (`#cwd-browse` calls `persephone.call("fs.showFolderDialog", ...)`).
- Invite menu: `openInviteMenu()` in `app.js`.
- The AI Vision profile surface (`create` / `update` / `profiles`, help text near `app.js:1160` and
  `:1327`) describes the profile fields.

## Implementation Plan

### Service (`scripts/service.mjs`)

- [x] Add `"cwd"` to `PROFILE_FIELDS`. In `validateProfile()`, treat it like `color`: it is optional
  and defaults to `""`. A non-empty value must be a string of 32768 characters or fewer, must pass
  `path.isAbsolute`, and must be an existing directory (`stat().isDirectory()`). Normalize it with
  `path.resolve` and strip any trailing separator. `readProfiles()` keeps accepting old entries that
  have no `cwd`.
- [x] `addGroupParticipant()`:
  - Set `cwd: profile.cwd || group.mainSession.open.cwd`.
  - Before opening, check that the folder still exists, and fail with "The agent's working folder
    no longer exists: <path>."
  - Pass the participant folder to `providers.get(...).describe({ cwd })`.
- [x] When the participant folder differs from the main folder:
  - Add two lines to the joined agent's first turn: "Your working folder is <cwd>; it is a different
    project from the main chat (<main cwd>). Work on your own project there; you may read the main
    chat's project when the request needs it."
  - Add "Works in: <folder name>" to the join notice, so Master knows where to route project-specific
    requests.
- [x] No change to the resume / observer paths. They already use `participant.cwd`.

### Page (`app.js`, `app.css`)

- [x] In the profile card:
  - Add a **Working folder** field: an editable text input (clearing it means the chat's folder) with a
    Browse button (`fs.showFolderDialog`, the same call and icon as `#cwd-browse`). When empty, the
    placeholder reads "The chat's folder".
  - Add hint text: "Leave empty to work in the chat's folder. Choose a project folder to invite this
    agent into chats from other projects."
  - In the card header, show the folder name as meta when it is set.
- [x] `updateProfileWarning()`: the existing shared-folder warning applies only when the folder is empty
  and the preset is not read-only. When a folder is set and the preset allows changes, show
  "This agent can change files in <folder>." instead.
- [x] `openInviteMenu()`: when a profile has a folder, add the folder name to the item's `desc`, unless a
  disabled reason is already shown there.
- [x] AI Vision: add `cwd` to the profile shape summary and to the help text for `create` and `update`:
  "cwd: absolute existing folder, or empty for the chat's folder".

### Strings, docs, release

- [x] Add the new keys to `lang/en.json`:
  - `profiles.cwd`
  - `profiles.cwdHint`
  - `profiles.cwdPlaceholder`
  - `profiles.ownFolderWarning`
  - `profiles.worksIn`
- [x] Translate those keys into every other `lang/*.json` pack (16 packs).
- [x] Update `README.md` and `guides/agent.md` to describe profile working folders. Add a short
  `CLAUDE.md` note: profile `cwd` overrides the participant folder, resume uses the stored participant
  `cwd`, and auto-edit is scoped to it.
- [x] Bump `board-manifest.json` to **1.6.0** and add a `WHATS-NEW.md` entry.
- [x] Persephone side: none. No bridge or app change is needed.

## Concerns / Open Questions

1. **The joined agent can write in another project.** That is the purpose of this change. The
   permission preset still applies (read-only, ask, auto-edit within its folder, full-auto). The
   card warning names the folder so this is visible.
2. **Codex sandbox.** Codex `workspace-write` is rooted at the session `cwd`, so a Codex agent writes in
   its own project and can only read the main project. This is the same rule as Claude's auto-edit.
   Accepted.
3. **Invite-time snapshot.** Existing participants keep the folder they were invited with. Changing
   the profile later affects new invites only, the same as the other profile fields today.
4. **Moved or deleted folder.** The invite fails with a clear message. Resuming a saved chat whose
   participant folder is gone surfaces the provider's own open error. No extra handling is added.

## Acceptance Criteria

- [ ] A profile with an empty folder behaves exactly as before. Existing `profiles.json` files load
  unchanged.
- [ ] A profile with a folder, invited into a chat in another folder:
  - Its session runs in the profile's folder and loads that folder's `CLAUDE.md` / `AGENTS.md`.
  - The join notice shows the folder.
  - Its first turn names both folders.
- [ ] Re-opening that chat later resumes the joined agent in its own folder.
- [ ] Auto-edit lets the joined agent change files only inside its own folder.
- [ ] A relative, missing, or non-directory folder is rejected on save, from both the editor and AI Vision.
  A folder deleted after saving fails at invite with the folder named in the message.
- [ ] All 17 language packs contain the new keys.
- [ ] `ui.log` is clean.

## Files Changed

| File | Change |
|------|--------|
| `boards/claude-agent/scripts/service.mjs` | `cwd` profile field, validation, invite folder, first-turn and notice text |
| `boards/claude-agent/app.js` | Working-folder field, header meta, warning, invite menu, AI Vision shape and help |
| `boards/claude-agent/app.css` | Folder field layout (input + Browse + Clear) |
| `boards/claude-agent/lang/*.json` (17) | New strings |
| `boards/claude-agent/README.md`, `guides/agent.md`, `CLAUDE.md` | Document profile folders |
| `boards/claude-agent/board-manifest.json`, `WHATS-NEW.md` | 1.6.0 |

Files that need **no** change:
- `scripts/providers/claude.mjs` and `codex.mjs`: they already open in `open.cwd`.
- `scripts/agent-session-protocol.mjs`.
- `wake-assistant.js`.
- Persephone itself.

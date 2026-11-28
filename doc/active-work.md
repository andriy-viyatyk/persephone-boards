# Active Work Dashboard

Overview of active and planned board work in this repo.

- Task details live in [`doc/tasks/`](tasks/) (one folder per task with a `README.md`)
- Completed tasks are logged in [`doc/tasks/completed.md`](tasks/completed.md)
- Ideas and future concepts in [`doc/tasks/backlog.md`](tasks/backlog.md)

## Active

- [ ] [BT-102: Agent Chat — a working folder per agent profile](tasks/BT-102-agent-profile-working-folder/README.md)
- **SSH board** — Persephone [EPIC-219](https://github.com/andriy-viyatyk/persephone/blob/upcoming-v5.0.24/doc/epics/EPIC-219.md) (remote trees phase 3); needs Persephone US-2259 (bridge 1.67.0)
  - [ ] [BT-103: SSH board and connections page](tasks/BT-103-ssh-board-connections/README.md) (implemented, unreviewed)
    - Includes `ssh2` vendoring and the service skeleton.
  - [ ] [BT-104: SSH service over SFTP](tasks/BT-104-ssh-sftp-service/README.md) (implemented, unreviewed)
    - Claude to run the documented `persephone-vm` verification after US-2260 lands.
- [ ] [BT-105: Watch remote files by polling `stat`](tasks/BT-105-ssh-watch/README.md) (implementation complete; awaiting VM verification)
- [ ] [BT-106: Exec-channel fallback for servers without SFTP](tasks/BT-106-ssh-exec-fallback/README.md) (implementation complete; VM verification pending)

## Planned

- **SSH board follow-up** — stays on `develop` until Persephone bridge 1.67.0 ships
  - [ ] BT-107: Verification on persephone-vm and release prep
- [ ] [BT-092: Make the Wake Word detection gate tunable from board settings](tasks/BT-092-wake-gate-settings/README.md)
- [ ] [BT-096: Wake Word — identify the speaker with a speaker-verification model](tasks/BT-096-wake-speaker-verification/README.md)

Board work for Persephone's **EPIC-134** (*Live transcription and meeting transcripts*) is finished:
BT-060 – BT-068 added live segmentation, hour-long live sessions and the language picker to
`speech-to-text` v1.3.0, and live dictation with auto-stop to Agent Chat 1.3.1. Both stay unpublished
on `develop` until Persephone 5.0.15 ships. See [`tasks/completed.md`](tasks/completed.md).

Board work for Persephone's **EPIC-133** (*Speech to text*) is finished: BT-055 – BT-057 built the
Whisper runtime, the `speech-to-text` v1.0.0 provider board and Agent Chat 1.3.0 voice input. Both
boards stay unpublished on `develop` until Persephone 5.0.15 ships. See [`tasks/completed.md`](tasks/completed.md).

Board work for Persephone's **EPIC-128** (*Audio Player board*) is finished: BT-038 – BT-045 shipped as
`audio-player` v1.0.0, published 2026-10-18. See [`tasks/completed.md`](tasks/completed.md).

Board work for Persephone's **EPIC-101** (*Structured descriptor access and the AiVision Explorer
board*) is finished: BT-022 and BT-023 shipped as `aivision-explorer` v1.0.2, published
2026-09-15. See [`tasks/completed.md`](tasks/completed.md).

---

## How This Dashboard Works

### Structure

Each section (Active / Planned) lists tasks. A task links to its document:

```
- [ ] [BT-XXX: Title](tasks/BT-XXX-short-name/README.md)
```

`[ ]` = planned or in progress. `[x]` = done.

### Lifecycle

1. **Create** a task: add a `doc/tasks/BT-XXX-short-name/README.md` (copy `doc/tasks/_template/`)
   and link it under **Planned**.
2. **Start** work: move the entry from **Planned** to **Active**.
3. **Complete** a task: mark it `[x]`, move a one-line evidence entry to
   [`tasks/completed.md`](tasks/completed.md), and remove it from this dashboard. Delete the task
   folder once its content is captured in `completed.md` (ask first).

### Task ID Format

`BT-XXX` — sequential Board Task number (repo-local; independent of Persephone's `US-XXX`).

---
title: "Agent Chat for agents"
audience: agent
summary: "Send messages to Agent Chat sessions, read their transcripts, wait for them to finish, and manage saved profiles."
---

# Agent Chat for agents

Find the Agent Chat page and use its model at `pages["<id>"].editor.app`. The examples below use
synthetic values; replace the placeholders with IDs and text from the current task.

```js
const app = pages["<id>"].editor.app
```

## Sessions

Right-click a working-folder row and choose **Open in new tab** to open that folder as a new
Persephone page with the File Explorer rooted there. The same menu deletes all the folder's saved
sessions or all except the newest (not while a search filters the list). The wake session is kept
automatically; deleting transcripts removes them from disk and cannot be undone. These are page
actions, not AI Vision methods.

The local Agent Chat page can hand a saved Claude session to the configured terminal from its
sidebar context menu. This is a user action, not an AI Vision method. The handoff stops the
board-owned session and any group participants before launching Claude Code in that session's
saved working folder. The selected transcript continues following terminal turns. The user must
exit that terminal session before reconnecting in Agent Chat; the board cannot stop an independently
launched terminal process. The session is not locked during launch, so another resume can race in
that short interval. Codex does not support this handoff.

Send a prompt without waiting for the turn to finish:

```js
app.send("<session-id>", "<prompt>", { wait: false })
// { status: "sent", reply: "" }
```

Read the latest transcript entry. Messages return an array of entries with `role` and `text` fields;
tool entries can also include `name`, `args`, and timestamps.

```js
app.messages("<session-id>", { limit: 1 })
// [{ role: "assistant", text: "<short synthetic reply>" }]
```

Wait for a known session to become idle. This does not connect a stored session.

```js
app.waitIdle("<session-id>")
// { status: "idle", reply: "" }
```

## Saved profiles

Create a profile. `name`, `roleTitle`, `instructions`, and `summary` are required. The other fields
use the shown defaults when omitted.

```js
app.create({
  name: "Example profile",
  roleTitle: "Reviewer",
  instructions: "<synthetic instructions>",
  summary: "<synthetic summary>"
})
// {
//   id: "<generated id>", name: "Example profile", roleTitle: "Reviewer",
//   instructions: "<synthetic instructions>", summary: "<synthetic summary>",
//   provider: "claude", model: "opus", effort: "medium",
//   permissionMode: "read-only", color: "", cwd: ""
// }
```

`cwd` is the invited agent's working folder. Leave it empty to share the chat's folder, or set an
absolute existing folder to invite an agent that works in another project. That agent opens in its
own folder, follows that project's `CLAUDE.md` / `AGENTS.md`, and its permission preset applies there:

```js
app.update("<profile-id>", { cwd: "C:\work\other-project" })
```

Update a profile with a partial patch. The returned value is the saved profile object.

```js
app.update("<profile-id>", { summary: "<synthetic summary>" })
// { id: "<profile-id>", name: "<saved name>", ... }
```

Duplicate a profile. The service assigns the duplicate's ID and unique name.

```js
app.duplicate("<profile-id>")
// { id: "<generated id>", name: "<service-generated name>", ... }
```

Delete a saved profile. This takes effect immediately and returns the deleted ID.

```js
app.delete("<profile-id>")
// "<profile-id>"
```

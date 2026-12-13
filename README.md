# ClaudeLink

Link several Claude agents together through **one shared folder**, and watch them work live.

You run three Claude sessions (in the Claude app / Claude Code), each pointed at the same folder.
Each plays a role:

| Role | Job |
|------|-----|
| **Planner** | Turns your prompt into `PLAN.md`, assigns tasks, reviews results, decides when it's done |
| **Runner**  | Executes, tests and verifies; keeps evidence in `runs/` |
| **Creator** | Produces the deliverables in `output/` |

They talk by dropping message files into `link/messages/`; ClaudeLink gives you a dashboard that shows
the conversation, what each agent says it's doing, and every file they create, edit or delete (with diffs).
You can also message the agents from the dashboard.

## Run it

Needs Node 18+ (no dependencies to install).

```bash
npm start
```

Open http://localhost:4317 (the server only listens on localhost), then:

1. **Create the workspace**: give it a folder and the prompt (what the team should make).
   ClaudeLink writes `BRIEF.md`, `PROTOCOL.md`, role instructions in `roles/`, and the `link/` folders.
2. **Launch the agents**: open three Claude sessions that have access to that folder. On each agent card press
   **Launch prompt**, copy it, and paste it as the first message of one session.
3. **Watch**: conversation in the middle, live file activity (click a row for the diff) on the right,
   per-agent status on the left. The planner ends the run by writing `link/DONE`.

Try it without real agents: `npm run demo -- ~/claudelink/demo` plays a scripted run into that folder
(open the same folder in the dashboard first).

## How the agents coordinate

Everything is in `PROTOCOL.md` (written into the workspace, edit it freely):

- **Messages**: one new file per message in `link/messages/` (`<epoch-ms>-<from>-to-<to>.md`, with
  `from / to / type / re` header lines). Append-only, so agents never overwrite each other.
  `link/say.sh <from> <to> <type> "text"` sends one safely.
- **Status**: each agent overwrites `link/status/<role>.md` (`state`, `doing`, `seen`), which feeds the agent cards.
- **Ownership**: planner owns `PLAN.md`, creator `output/`, runner `runs/`. Others ask via message.
- **Loop**: read new messages, work, reply, update status, `sleep 20`, repeat until `link/DONE` exists.

The dashboard attributes file changes to agents from this layout (and from the `from:` header on messages).

## Files

```
server.js            HTTP server + live stream (Server-Sent Events)
src/workspace.js     folder watcher: change detection, diffs, message/status parsing
src/templates.js     protocol, role instructions, launch prompts, workspace scaffold
src/diff.js          line diff
public/              dashboard (plain HTML/CSS/JS)
scripts/demo.js      scripted fake agents for trying the UI
test/                npm test
```

## Notes

- Changes are detected by polling every 500 ms and reported once a file has stopped changing, so half-written files are never shown.
- The server refuses requests whose `Host`/`Origin` isn't localhost, and the file viewer can't read outside the workspace.
- Agents only stay in the loop if their session keeps running; the launch prompt tells them not to end their turn
  until `link/DONE` exists. If a session stops, send it a nudge from the Claude app.

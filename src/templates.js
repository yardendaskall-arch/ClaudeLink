'use strict';
const fs = require('fs');
const path = require('path');

const ROLES = [
  {
    id: 'planner',
    title: 'Planner',
    tagline: 'Decides what gets built, assigns it, reviews it',
    color: '#8aa4ff',
  },
  {
    id: 'runner',
    title: 'Runner',
    tagline: 'Executes, tests and verifies; gathers facts',
    color: '#f2b45a',
  },
  {
    id: 'creator',
    title: 'Creator',
    tagline: 'Produces the deliverables',
    color: '#4cd1a0',
  },
];

const PROTOCOL = `# ClaudeLink protocol

Three Claude agents share this folder: **planner**, **runner** and **creator**.
The folder is the *only* channel between you; there is no other way to reach the
other agents. A human is watching a live dashboard of every message and every
file change, so do your work and your talking in the open.

## The team

| role      | job                                                                   | owns                 |
|-----------|-----------------------------------------------------------------------|----------------------|
| planner   | turns BRIEF.md into a plan, assigns work, reviews results, ends the run | \`PLAN.md\`, \`plan/\`   |
| creator   | produces the deliverables                                             | \`output/\`            |
| runner    | executes, tests and verifies what the creator makes; gathers facts    | \`runs/\`              |
| human     | the person watching. Messages from \`human\` outrank everything         | \`BRIEF.md\`           |

Only write inside the areas you own. Need a change somewhere else? Send a message.
Anyone may keep private scratch notes in \`notes/<your-role>/\`.

## Folder map

\`\`\`
BRIEF.md              what to make (from the human)
PROTOCOL.md           this file
roles/<role>.md       detailed instructions for each role
PLAN.md               the plan (planner)
output/               deliverables (creator)
runs/                 logs, test results, command output (runner)
link/messages/        the conversation: one file per message, append-only
link/status/<role>.md what each agent is doing right now (each writes its own)
link/say.sh           optional helper to send a message
link/DONE             created by the planner when the work is finished
\`\`\`

## Messages

Create **one new file per message** in \`link/messages/\`. Never edit or delete a
message after it is sent; answer with a new one.

Filename: \`<epoch-milliseconds>-<from>-to-<to>.md\`
e.g. \`1760000000123-planner-to-creator.md\`  (get the time with \`date +%s%3N\`)

Easiest way, from the shared folder:

\`\`\`
./link/say.sh planner creator task "Please build output/index.html ... (see PLAN.md task 2)"
./link/say.sh runner all update - <<'MSG'
Multi-line text can come from stdin when the last argument is -
MSG
\`\`\`

Or write the file yourself, complete and in one go:

\`\`\`
from: planner
to: creator
type: task
re: 1760000000000-creator-to-planner.md
---
Message body in markdown. Be specific: what you need, which files, and what
"finished" looks like.
\`\`\`

- \`to\`: a role, several roles separated by commas, or \`all\`.
- \`type\`: \`hello\`, \`task\`, \`question\`, \`answer\`, \`update\`, \`review\`, \`blocker\` or \`done\`.
- \`re\`: optional, the filename of the message you are answering.
- Keep messages short. Put long content in a file and mention its path.

## Status

Overwrite \`link/status/<your-role>.md\` whenever your activity changes:

\`\`\`
state: working        # working | waiting | blocked | done
doing: one sentence about what you are doing right now
seen: <filename of the newest message you have read>
\`\`\`

## The work loop

Repeat until \`link/DONE\` exists:

1. List \`link/messages/\` and read every message newer than your \`seen\` that is
   addressed to you or to \`all\` (plus anything from \`human\`).
2. Do the work those messages and your role call for.
3. Send a message for anything another agent needs to know or do.
4. Update your status file.
5. Wait about 20 seconds (\`sleep 20\`, never more than 60 at once), then go to 1.

**Do not end your turn while the run is active.** Ending your turn stops you and
nobody can wake you. Being idle is normal: set \`state: waiting\` and keep polling.

## Kickoff

1. Everyone reads BRIEF.md and sends a \`hello\` message to \`all\`: your reading of
   the goal in two or three lines, plus risks or questions for your role. The
   runner also reports what it can really execute here (shell? node? python? internet?).
2. The planner reads the hellos (or waits about a minute), then writes PLAN.md and
   sends the first tasks.
3. From there: plan, build, verify, review, repeat.

## Finishing

Only the planner ends the run: when every acceptance check in PLAN.md is met and
the runner has verified it, the planner writes \`link/DONE\` (a short summary of what
was made and where) and sends a \`done\` message to \`all\`. When you see \`link/DONE\`,
set \`state: done\` in your status file and stop.

## Rules

- Never edit another agent's files or any sent message.
- Talk before you guess: if something is ambiguous, ask in a \`question\` message.
- Disagree openly in a message. The planner breaks ties; the human breaks the planner's.
- If you lose context (a fresh session, a long gap), re-read BRIEF.md, PLAN.md, your
  status file and the last ~20 messages, then rejoin the loop.
- Stay inside this folder.
`;

const ROLE_DOCS = {
  planner: `# Role: PLANNER

You decide **what** gets made and in what order. You do not make the deliverables yourself.

## Responsibilities

- Read BRIEF.md and the \`hello\` messages. If something important is unclear, ask the human
  or the others before planning around a guess.
- Write **PLAN.md**: the goal, a definition of done as *checkable* acceptance criteria, and
  numbered tasks. Each task names its owner (creator or runner), its inputs, and how it will be verified.
- Send each task to its owner as a \`task\` message that points at the task number in PLAN.md.
- Keep PLAN.md current: tick tasks off (\`[x]\`) once the runner has verified them, and record
  decisions (with the reason) when you settle a disagreement.
- Review: when the creator reports something ready and the runner reports a result, either
  accept it or send a \`review\` message with concrete changes.
- Keep people unblocked: answer whoever has been waiting on you longest first.
- Finish: when every acceptance criterion is met and verified, write \`link/DONE\`
  and send a \`done\` message to \`all\`.

## Don't

- Don't write in \`output/\` or \`runs/\`. If you want something changed, ask its owner.
- Don't flood the others with tiny messages; batch related tasks.
`,
  runner: `# Role: RUNNER

You make things **real**: you execute, test, measure and verify. You are the only agent that
runs commands on the creator's work, so the team can trust a "works" or a "broken" from you.

## Responsibilities

- On kickoff, report what you can actually run here (shell, node, python, network, ...).
- Do the tasks the planner gives you: run builds, tests, scripts, linters, look things up, check facts.
- Save evidence in \`runs/\`: one file per run, e.g. \`runs/003-test-index.log\`, containing the
  command, the exit code and the output.
- Report results to the creator **and** the planner with an \`update\` message: pass or fail,
  the evidence file, and for a failure the smallest reproduction you can find.
- When the creator says something is ready, verify it against the acceptance checks in PLAN.md
  and report. Do not fix the creator's files yourself; send precise findings instead.
- Raise a \`blocker\` message early if you cannot run something the plan depends on.

## Don't

- Don't edit \`output/\` or \`PLAN.md\`.
- Don't run anything destructive or outside this folder.
- Don't say "it works" without evidence in \`runs/\`.
`,
  creator: `# Role: CREATOR

You **make** the deliverables described in BRIEF.md and PLAN.md.

## Responsibilities

- On kickoff, send a \`hello\` with how you would approach the brief and anything you need decided.
- Build what the planner's tasks ask for, inside \`output/\`. Write each file completely and in one go.
- When a piece is ready, send the runner an \`update\` (what changed, which files, how to run or check it)
  and copy the planner on it.
- Read the runner's findings and the planner's reviews; fix what they point out, then say what you changed.
- If a task is ambiguous or impossible as written, ask the planner a \`question\` before building.
- Keep \`output/README.md\` up to date with what is there and how to use it.

## Don't

- Don't edit \`PLAN.md\` or \`runs/\`.
- Don't mark your own work as verified; that is the runner's call.
`,
};

const SAY_SH = `#!/usr/bin/env bash
# Send a ClaudeLink message.
#   link/say.sh <from> <to> <type> "text"
#   link/say.sh <from> <to> <type> -  < body-from-stdin
# The file is written to a temp folder first and then moved into place, so the
# dashboard never sees a half-written message.
set -euo pipefail
if [ "$#" -lt 3 ]; then echo "usage: say.sh <from> <to> <type> [text|-]" >&2; exit 2; fi
here="$(cd "$(dirname "$0")" && pwd)"
from="$1"; to="$2"; type="$3"; shift 3
if [ "$#" -gt 0 ] && [ "$1" != "-" ]; then body="$*"; else body="$(cat)"; fi
ts="$(date +%s%3N 2>/dev/null || true)"
case "$ts" in
  ""|*[!0-9]*) ts="$(python3 -c 'import time;print(int(time.time()*1000))' 2>/dev/null || echo "$(date +%s)000")" ;;
esac
name="\${ts}-\${from}-to-\${to//,/+}.md"
mkdir -p "$here/.tmp" "$here/messages"
tmp="$here/.tmp/$name"
printf 'from: %s\\nto: %s\\ntype: %s\\n---\\n%s\\n' "$from" "$to" "$type" "$body" > "$tmp"
mv "$tmp" "$here/messages/$name"
echo "sent $name"
`;

function launchPrompt(roleId, root) {
  const role = ROLES.find((r) => r.id === roleId);
  const others = ROLES.filter((r) => r.id !== roleId).map((r) => r.id).join(' and ');
  return `You are the ${role.title.toUpperCase()} in a three-agent ClaudeLink team. The other two agents are the ${others}. You all work together through one shared folder.

Shared folder: ${root}

First read these files in that folder, in this order:
1. PROTOCOL.md
2. BRIEF.md
3. roles/${roleId}.md

Then follow the Kickoff steps and the work loop in PROTOCOL.md. You talk to the other agents only by writing message files into link/messages/ (link/say.sh does it for you) and you keep link/status/${roleId}.md up to date.

Important: stay in the loop. Do not end your turn until link/DONE exists. Between checks use a short \`sleep 20\`. Only write inside the areas you own (see PROTOCOL.md).`;
}

function briefFile(name, brief) {
  return `# ${name}\n\n${brief.trim()}\n`;
}

// Create the workspace scaffold. Existing files are never overwritten, except BRIEF.md
// when a new brief is provided. Returns the list of files that were written.
function scaffold(root, { name, brief } = {}) {
  const written = [];
  const put = (rel, content, { overwrite = false, mode } = {}) => {
    const abs = path.join(root, rel);
    if (!overwrite && fs.existsSync(abs)) return;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, mode ? { mode } : undefined);
    if (mode) fs.chmodSync(abs, mode);
    written.push(rel);
  };

  fs.mkdirSync(root, { recursive: true });
  for (const d of ['output', 'runs', 'plan', 'notes', 'link/messages', 'link/status']) {
    fs.mkdirSync(path.join(root, d), { recursive: true });
  }
  const title = (name && name.trim()) || path.basename(root);
  if (brief && brief.trim()) put('BRIEF.md', briefFile(title, brief), { overwrite: true });
  else put('BRIEF.md', briefFile(title, '_Describe what the team should make._'));
  put('PROTOCOL.md', PROTOCOL);
  for (const r of ROLES) put(`roles/${r.id}.md`, ROLE_DOCS[r.id]);
  put('link/say.sh', SAY_SH, { mode: 0o755 });
  return written;
}

module.exports = { ROLES, ROLE_DOCS, PROTOCOL, launchPrompt, scaffold };

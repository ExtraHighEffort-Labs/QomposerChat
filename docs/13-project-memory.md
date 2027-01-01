# Project memory and task continuity

QomposerChat has two independent ways to carry information forward. Both are
optional. A project note is something you explicitly choose to reuse in
another conversation. A task summary belongs to one session.

## Enable the features

Set either or both variables in the process that starts QomposerChat. Leave the
other launch settings as they are. On Windows, for example, set these
before your existing launch command.

```powershell
$env:DSH_PRO_MEMORY = 'on'
$env:DSH_PRO_CONTINUITY = 'on'
```

Set either to `off` or unset it and restart that launcher to stop the
corresponding injection. These settings follow the private runtime used
by the web server, SDK or ACP worker. They do not change your provider,
account, model or reasoning effort.

## Save only what should carry into another chat

In an active web conversation with project memory enabled, enter one
command per message. Use a workspace-write session for changes.

```text
/memory add decision Store invoice amounts in integer cents.
/memory add convention Use the existing route naming scheme.
/memory add command npm.cmd run test:billing
/memory add lesson Recheck rounding when a partial refund crosses midnight.
/memory list
```

The web command reports note IDs and categories. Use `/memory forget`
followed by one ID to remove a note. `/memory clear --confirm` clears the
current workspace's notes. The command handler leaves the note text out
of its command log and returns a short confirmation. A command stored as
a note is a reference. Saving it does not run it or approve a future check.

For the full text, run the CLI from the same workspace root using the
same QomposerChat home. These explicit management operations work independently
of automatic recall. This is also the management path for SDK and ACP v2.
Only use web slash commands in an enabled web session where the command
is available. SDK and ACP may forward unknown slash commands as prompts.

```powershell
qomposerchat memory add decision 'Keep the billing API backwards compatible.'
qomposerchat memory list
$id = Read-Host 'Note ID to forget'
qomposerchat memory forget $id
```

From a source checkout, the command is the supported Node executable
followed by the absolute path to `scripts/qomposerchat.js` and the same
arguments. For example, after setting `$node` and `$orbit` to those paths,
run `& $node $qomposerchat memory list` in your project. The working directory
determines which notes you are managing.

## Continue a long task

With continuity enabled, ordinary user messages provide the objective
and later corrections. For precise instructions, include short lines like
these in the message itself.

```text
Objective: Fix monthly renewal timing
Constraint: Preserve weekly billing behavior
Next: Test renewals on the last day of February
```

Use `Done:` with the same item to retire a next step, or `Done: all` to
clear the list of explicit next steps. Start a new objective with
`New task:` to reset the carried task, including earlier constraints.
When sharing an example, put it inside a fenced code block or prefix
the line with `>` so QomposerChat ignores the directive. A reset changes the
handoff only. The existing conversation and saved project notes remain.

QomposerChat rebuilds a bounded summary at a process resume or a successful
native compaction. A browser refresh that reconnects to the same running
agent may need no handoff. The web command `/handoff` prepares one for
your next message while the chat is idle. It does not launch a new task,
assign an agent or contact a model.

Task context comes from the session's own projected human messages,
native task counts, and bounded edit, failure and verification evidence.
The summary labels earlier test results as historical and marks checks
followed by edits. It does not copy assistant reasoning, generated
summaries, file contents, shell output or task descriptions from tools.
A tool may report an incomplete or unknown result. Check current files
and rerun relevant checks before relying on earlier evidence.

The prose filter is heuristic. Keep important constraints short and
explicit. It can miss paraphrases, code-heavy input, long lines and mixed
pastes. Credential-like text and many path-like tokens are screened.
For safety, omitted human messages can invalidate the preceding task.
The handoff is skipped when its history exceeds 65,536 events.

## Limits and privacy

- Each workspace has a separate private store under
  `DSH_HOME/pro/memory`. The store uses the canonical directory and its
  filesystem identity. Replacing a directory at the same path creates
  a different scope. Use the exact root, including the same worktree.
- A workspace holds up to 32 notes, each up to 512 UTF-8 bytes. Identical
  notes of the same kind are deduplicated. Remove a note to make space.
  Recall allocates up to 2,400 bytes across categories and favors newer
  notes within each category. A large note can be left out of a request.
  The session handoff has its own 2,400-byte budget.
- Notes are local files protected by filesystem permissions. They are
  readable text. Avoid private keys, credentials, sign-in links and
  sensitive material. Pattern checks cannot recognize every secret.
  The selected text is sent to the active model when recall is enabled.
  Forgetting or disabling stops future injection. It cannot retract prior
  requests, user messages or anything already quoted in a reply.
- Recall applies to eligible local top-level Flash and V4 Pro sessions.
  Forks, subagents, other execution hosts, unsupported routes and missing
  read tools are excluded. A guard denial or an approval-only read prevents
  project recall without displaying a permission request. Context never
  serves as a file observation or elevates access.
- If a record is corrupt, linked, has broader permissions, or belongs to
  a different directory, QomposerChat withholds it. Writers publish by atomic
  rename. An interrupted writer may leave a lock. Inspect it only after
  confirming no writer is active. QomposerChat never steals a lock.

## Verification

[The integration tests](../test/continuity-wire.test.js) inspect serialized
requests after a real session resume, a manual compact, a simulated context
overflow and a mid-turn forget. [Web tests](../test/web-profile.test.js)
use an isolated standard preset. [Storage tests](../test/project-memory.test.js)
use disposable workspaces and cover concurrent writers and permission
changes.

The request overlay is applied to a temporary message array before model
input sizing. It leaves session history, tool declarations and the system
prompt intact. It makes no separate model call. Native compaction can still
make its own summary request. The summary request receives no injected
project notes. The follow-up requests reuse the same reference positions
until a memory change, task reset or new boundary.

Run the normal offline doctor and inspect `isolatedProbe.continuity`.
With tracing enabled, `--report` includes counts, maximum byte sizes,
misses and time spent preparing recall. These counters contain no note
text or task prose. Scripted loopback tests can verify what was sent.
They cannot establish a live model's task accuracy, cost or cache hit rate.

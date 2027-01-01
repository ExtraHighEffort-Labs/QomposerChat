# Delegation and review in QomposerChat

Use **Agents** to send a coding task to a separate working directory while
you keep using your original checkout. A worker and its optional reviewer
use two different conversations. Both use the source session's model,
provider and reasoning selection. Starting a task on a live server can use
your account. Opening the dashboard alone does not start a model task.

## Start a task

1. Enable `DSH_PRO_AGENTS=on` in the process that starts **QomposerChat web**.
   The feature is off by default. Use the usual launch command and account.
2. Open a local project in a **Standard** chat. Choose **Workspace Write**
   with ordinary approvals, leave plan mode and wait for the current turn to
   finish. After a server restart, open the source conversation once so its
   agent is loaded.
3. Go to **Agents → Delegate task** and choose that conversation. Describe
   the change and its acceptance criteria. Include context the worker will
   need. It starts from the committed files and your brief, without copying
   the original conversation, its uncommitted changes or its project notes.
4. Choose the request and minute limits. Leave **Run a read-only review
   automatically** checked for a second opinion. Click **Start task**.
5. Open **Run details** for the branch, checkout path, eligible changed
   files and reported check counts. **Worker** and **Reviewer** open the
   native conversations. A completed run means the requested turns ended.
   Read the review for findings and check the test evidence before merging.

For example, ask the worker to fix rounding in a monthly invoice and add a
regression test for a partial refund. Review the changed files from the
worker's conversation, then open the independent review to check which
cases the reviewer examined. With [Phase 6](18-review-and-project-checks.md)
enabled, open **Changes** on a completed run to request a fix. Each fix uses a
new worker and reviewer in the original worktree. Delegated sessions accept
only the single assigned turn and its tool steps.

## What happens to the project

QomposerChat requires an existing, local primary Git checkout at a commit with
no staged, unstaged or untracked changes. Use trusted projects. Commit or
set aside your own work before delegating. QomposerChat never stashes it for you.
Linked checkouts, submodules, symlinks, alternate object stores, sparse
indexes and unsupported local Git configuration such as includes or custom
filters can prevent allocation. Git must be available locally. The Windows
implementation uses the standard Git for Windows installation on the system
volume.

Each job creates a unique `orbit/<id>` branch at the source HEAD and a
registered `orbit-<id>` worktree in the configured pool. The pool must
already exist, be trusted and sit outside the source checkout. Set
`DSH_PRO_AGENT_POOL` to an absolute local directory before starting
the server. The server chooses the branch and path. The browser only names
an eligible source session.

The checkout has its own files and index and shares Git metadata with the
source repository. Ignored dependencies and local configuration files are
not copied. The worker uses the native write, edit and patch tools for
changes. Shell checks run in the native read-only foreground sandbox.
Checks requiring installation, output files or elevated permissions can
fail. Windows ACL sandboxing has partial enforcement, including limits on
read isolation. Use trusted inputs and inspect approvals carefully.

QomposerChat leaves edits uncommitted. Inspect status and diffs in the directory
shown under **Run details**, including any new files. Integrate the work
through your normal Git process. The branch alone does not contain the
uncommitted edits. No merge, push or checkout removal happens automatically.
A failure or cancellation can leave a partial checkout. Keep it until you
have inspected and saved the work you need.

## Limits and review

- Two jobs can run simultaneously by default. Set
  `DSH_PRO_AGENT_CONCURRENCY` to an integer from 1 to 4 in the web launcher.
  Up to 32 active and waiting tasks share a first-in, first-out queue.
- The default task limits are 12 requests and 20 minutes. Choose 1–50
  requests and 1–60 minutes. Waiting in the queue is free. The clock starts
  at preparation and includes approval waits and review time.
- The shared request counter runs at the provider transport before a
  delegated Messages, Files or model listing request. Retry attempts count.
  The counter is independent of token usage. A normal background catalog
  refresh or separate chat is outside the delegated run. A worker can use
  the whole budget before review begins on the initial task. A Phase 6 fix
  reserves two attempts for its independent reviewer.
- **Cancel** stops queued work or asks the active session and its operations
  to stop. Its slot stays reserved until execution settles. A worker that
  fails, times out or is cancelled cannot launch a dependent review.
- The reviewer receives the original brief, bounded changed paths and
  historical verification counts. It receives no worker transcript or raw
  test log. Only read, glob and grep are offered. The run requires a
  successful read of a listed changed file and a final response. QomposerChat
  rechecks the worktree identity, branch and content fingerprint after
  review. This cannot establish that every defect was found.
- The inventory examines up to 4,096 paths, 8 MiB per eligible file and
  64 MiB in total. Up to 40 eligible paths appear in the dashboard and
  a smaller list may fit the review prompt. Sensitive filenames are
  filtered. Missing or excluded edits, a deletion-only change, or no
  readable changes can make a requested review incomplete. If you turn
  review off, an unavailable inventory does not undo a successful worker.

## Inbox and history

The **Inbox** groups outstanding questions, approvals and plans across
known sessions. Selecting one opens the owning session. Only the native
decision controls can approve or reject an action. Dismissing a notification
leaves the decision pending.

Desktop notifications are optional, generic and local to the browser.
Enable them in the Inbox on a supported secure connection and allow the
browser prompt. They are for a hidden, connected tab. A closed tab or
sleeping laptop cannot receive a push. The web server continues working
while the tab is closed. The tab keeps up to 40 notifications in memory.
Reloading resets that list and the tab's opt-in.

The server keeps summary records for up to 100 recent jobs in QomposerChat's
native storage. Records include run and session IDs, timestamps, limits,
status and counts. The journal omits task text, paths, file names and
raw output. As with ordinary chats, the native worker and reviewer
conversations retain their own inputs and results. Reopening the
dashboard restores recent summaries. Jobs interrupted by a restart are
marked interrupted and never automatically resubmitted.

To disable delegation, stop the launcher, unset `DSH_PRO_AGENTS` or set
it to `off`, and start QomposerChat again. Existing conversations, the journal,
branches and files remain. SDK and ACP v2 keep their normal interfaces.
The offline doctor reports the configured web switch and concurrency.
With tracing enabled, `--report` includes the delegated role, call count
and turn outcome.

## Offline verification

[Web integration tests](../test/delegation-wire.test.js) start an isolated
web server and a synthetic Git project. They verify the original file,
the worker's edited file, the reviewer's serialized read result, request
limits, cancellation, shell timeout and restart behavior. The
[transport tests](../test/agent-host.test.js) cover the local model catalog
and Files endpoints. All model traffic goes to a scripted loopback server.
These checks do not measure live model quality or account cost.

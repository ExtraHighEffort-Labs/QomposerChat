# Coordinate a team in QomposerChat

Use **Agents → Teams** when a change has several parts that can be worked on
independently and checked together. The desktop creates one separate Git
worktree for the whole plan. You can follow the run from your laptop, open
each task's conversation and decide whether to approve or request a repair.

## Start a run

1. Enable `DSH_PRO_AGENTS=on` and `DSH_PRO_TEAMS=on` in the desktop web
   launcher. Teams starts off. The owner can set `DSH_PRO_AGENT_CONCURRENCY`
   from 1 to 4. The default is 2. SDK and ACP v2 do not expose this web board.
2. Open a local **Standard** chat with **Workspace Write** and **Ask**
   permissions in a clean, committed Git checkout. Finish the current turn,
   leave plan mode and ensure your model is Flash or V4 Pro on a supported
   native provider. Use only repositories you trust.
3. In **Agents → Teams → New team**, choose that session and give the plan
   a title. Add tasks, their briefs, dependencies and exact file assignments.
   Use **Add check** for an automated test. The final reviewer is included.
4. Select **Preview plan**. Review the execution groups, shared paths,
   limits and every command. Starting a run can incur real charges. Check
   the approval box and choose **Start team** only when ready.
5. Leave the source chat idle with its model, workspace and permissions
   unchanged. Moving or changing it can stop the run. Closing the board or
   disconnecting your laptop leaves the desktop working and the clock running.

### Example plan

For an invoice calculation, two workers can implement independent changes
while the integrator waits. Use exact relative paths with forward slashes.
The following plan assumes those files and a suitable npm test suite exist.

| Task | Role | Assignment | Waits for |
| --- | --- | --- | --- |
| 1 | Researcher | Inspect the current rounding rules and summarize the invariants. | Start immediately |
| 2 | Implementer | Update `src/fees.js` to calculate the base fee in cents. | 1 |
| 3 | Implementer | Update `src/rate.js` to calculate the hourly rate in cents. | 1 |
| 4 | Integrator | Inspect both changes. Reconcile them in `src/invoice.js`. | 2 and 3 |
| 5 | Tester | Run the reviewed npm test command in the team worktree. | All writers |
| 6 | Reviewer | Read the actual combined change and report regressions or missing coverage. | All preceding tasks |

Choose **Wait for my approval** on task 1 if you want to agree on the
interface before implementation. Independent work finishes before the board
pauses for decisions. **Respond** opens any pending native request in its
own session. A task approval only releases the dependent work.

## What each role can do

- A **researcher** inspects files using read-only tools. The next tasks can
  receive short summaries from their direct prerequisites.
- An **implementer** has to change at least one assigned file. An **integrator**
  can inspect a combined result without editing. Both can read the project
  under the native permissions. To write, use the exact path assigned to that
  task. A task must read an existing file before changing it. A new file must
  still be absent when created. The initial version supports native `edit`
  and `write` for team changes. Deletions, patch batches, ad hoc shell commands
  and nested delegation are unavailable to team writers.
- A **tester** can invoke only the selected fixed command, once, through the
  native foreground shell in read-only mode. Choices are Node.js, npm,
  pytest and **Load package.json only**. The manifest check covers just
  that file. It does not run the project suite. Review the command because
  test runners can execute project code and read local files. On Windows
  the test runners use the shared job controller. A blocked check, missing
  dependency, timeout or incomplete result cannot earn a pass. A fresh
  worktree may lack dependencies. QomposerChat never installs them automatically.
- A **reviewer** works in a fresh read-only session. The reviewer must read a
  changed file before the team can reach final approval. Inspect **Open review**
  for the findings. A completed review can still contain objections.

Give each writer 1–16 exact file paths. The host rejects cycles and ambiguous
paths. If two tasks need to edit the same file, make one depend on the other,
even when concurrency is one. Keep experiments that need different directories
or conflicting implementations in separate runs. The original checkout stays
unchanged. The [delegation guide](14-agent-delegation.md) covers repository
restrictions, including supported Git settings, worktree locations and
inventory limits.

## Monitor, fix and approve

- The shared board lists task status, ownership, dependencies, requests used,
  time remaining, the branch, worktree and available check results. Return to
  **Agents** to see a pending decision after closing the dialog. **Add note**
  shares a short owner message with later tasks. Notes do not interrupt a
  running task or grant permissions. A run accepts up to 12 notes of 500
  characters each.
- Each run contains 2–8 planned tasks, including a writer and one final
  reviewer. The default budget is 24 model requests and 20 minutes. Set
  4–100 requests with at least two per task, and 1–60 minutes. An existing-file
  edit usually needs at least three requests for a read, an edit and a final
  reply. Leave room for the work you expect.
- Transport attempts, including retries, consume the same budget. Each
  unfinished task has its first two attempts reserved. A worker cannot
  spend the final review allowance. Preparation, approval waits and repairs
  all count toward the deadline. A team reserves the delegation slots until
  every active task has stopped. Ordinary delegation and review fixes wait
  for that reservation to end.
- A tester must supply current positive counts with zero failures. A failed
  test blocks its dependents. Without a tester the board explicitly shows
  that no test gate was configured. Approval and passing tests are separate.
- At a failed test gate or final review, **Request repair** is available once
  if enough time and requests remain. Enter feedback, review the remaining
  allowance and explicitly authorize the pass. A new integrator can edit
  the original writers' assigned files. Fresh testers rerun the gates and
  a new reviewer must inspect a repaired file, including one restored to
  its Git base. A second failure stops the run.
- Choose **Approve team** after inspecting the work. The host checks the
  registered worktree and recorded revisions again before accepting the
  decision. If the files changed, inspect them before continuing. An approval
  records your decision. It never stages, commits, merges, pushes or deletes
  the worktree. You remain responsible for integration.

## Recovery and privacy

**Cancel team → Confirm cancellation** stops dispatch and asks running
sessions to cancel. Already written changes remain available. Never rely on
cancellation as an undo. If the server is interrupted, reopening Teams
shows a read-only summary and marks unfinished work interrupted. QomposerChat never
replays the old plan. Inspect the original branch and files before authorizing
another run. Existing Phase 6 checkpoints can expose read-only turn diffs
for eligible team writers in the current server process.

The private team journal retains 32 minimal summaries and up to 4,096
retired IDs. It does not store briefs, titles, file lists, notes, commands,
repair text or worker output. Reuse of an old run ID is refused. A full
or unavailable journal blocks new launches. The live owner view can show
the plan, notes and paths. Actual prompts, approved feedback, notes and
bounded peer summaries can reach the selected model and remain in native
session history. Keep secrets out of them. Optional team tracing records
only role, round, request count and completion.

To disable Teams, finish or cancel active work, unset `DSH_PRO_TEAMS`
or set it to `off` and restart the launcher. This leaves existing worktrees,
conversations and the independent delegation switch intact.

## Inventory check on December 30, 2026

The proposed team inventory change in PR #4 (`50655dd`, `9073f8b`)
applied cleanly to `e7fb0f0`. It remains unmerged. A disposable combined
tree passed all 62 focused tests, compared with 54 on the original.
The new checks covered cancellation, closing outstanding handles, sorted
observer callbacks, four-way reads, an 8 MiB read-ahead buffer budget
and the 64 MiB total cap.

The branch benchmark alternated both implementations over the same
synthetic Git fixtures. Each median uses five runs following warmup.

| One changed file | Production | With #4 |
| --- | ---: | ---: |
| 1 path | 157.12 ms | 211.08 ms |
| 32 paths | 197.85 ms | 250.75 ms |
| 256 paths | 331.47 ms | 287.47 ms |
| 1,024 paths | 1,027.54 ms | 678.19 ms |
| 1,024 paths with an observer | 958.33 ms | 1,248.11 ms |

An independent replay changed an earlier file or added a file while
the final batch was pending. Both versions accepted all four stale
team approvals and all four stale comparison choices. Clean controls and
edits made before the scan behaved correctly. Approvals need a stable
snapshot or a revision that writers enforce at decision time. Until then,
keep other writers out of the worktree while reviewing it.

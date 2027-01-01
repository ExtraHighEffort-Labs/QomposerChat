# Phase 8 · Compare approaches

Use **Agents → Compare** when you want competing solutions to the same
task. Use [Teams](19-team-coordination.md) when the agents should build one
solution together. For a different line of conversation without an isolated
checkout, use **Branches** in a chat.

## Enable the experiment

Comparison and conversation branches are web features for the signed-in
owner. They start off. Enable all three switches in the web launcher.

```powershell
$env:DSH_PRO_AGENTS = 'on'
$env:DSH_PRO_TEAMS = 'on'
$env:DSH_PRO_COMPARE = 'on'
```

Set `DSH_PRO_COMPARE=off` to remove the comparison endpoint, launcher and
branch controls on the next start. Teams and ordinary delegation retain
their own settings. Enabling the feature, viewing results or branching a
chat does not request a model completion. Each comparison requires a separate
owner confirmation and may incur charges.

## Run a comparison

1. Open a local **Standard** chat in a clean Git project. Use **Workspace
   Write** with **Ask**, leave plan mode, and keep the source chat idle.
   The source must use a supported account or API key with Flash or V4 Pro.
   The host uses that same provider for each role. Its model choices apply
   to the new comparison sessions only.
2. In **Agents → Compare → New comparison**, choose the source, describe
   the task and list 1–16 editable project-relative paths, one per line.
   Choose a single check that can run in a fresh checkout without installing
   dependencies. Every alternative gets the same task, paths and check.
3. Choose **Custom approaches** for two to four named priorities, or
   **Flash vs Architect + Flash** to give two alternatives the same focus.
   The latter adds a read-only V4 Pro planning session before the second
   Flash editor. The architect must inspect the project. Its editor receives
   up to 2,000 characters of advice.
4. Optional V4 Pro review starts off. If enabled, each passing change gets
   its own read-only reviewer. The reviewer has to read an actual changed
   file. When two or more approaches qualify, a separate judge gets a
   summary of their evidence and issue categories. It has no tools.
5. Choose **Preview comparison**. Check the billing route, files, models,
   command, request cap, concurrency and time limit. Approve the displayed
   plan and select **Start comparison**. If the source selection changes or
   you reconnect to a different host process, review the current plan again.

For example, try asking for a fix to a rounding bug with one editable
module and one regression test. Compare a minimal patch with a refactor
that centralizes the rounding rule. Pick the project test command that
exercises both. If you choose **Load package.json only**, the check covers
only the manifest's validity.

## What QomposerChat verifies

- All worktrees must exist on the same clean base commit before the first
  model request. Each has its own registered workspace. Each role gets a
  fresh session. The host checks the original session and checkout identity
  throughout the run.
- Only the editor may use `edit` and `write` on the assigned paths. It must
  read existing files before changing them and produce a real change.
  Native file permissions still apply. Changes outside the assignment or
  a changed index invalidate verification.
- Each Flash tester can run the exact previewed command once in the
  read-only shell. Choices include Node.js, npm, pytest and the manifest
  check. Test commands can run project code and read local files. Windows
  has limited read isolation. Review the project before approving. Missing,
  blocked, ambiguous, truncated or stale results cannot earn a pass.
- Defaults are 24 total model requests, 20 minutes, and up to two alternatives
  at once. The host's worker limit applies. Choose up to 100 requests and
  1–60 minutes. QomposerChat reserves two attempts per unfinished role and one
  for a possible judge. A read, an edit and a final reply can already take
  three attempts, so allow headroom. Retries count. Preparation and waiting
  for approvals also consume time.
- The host reserves the worker slots against other comparisons, Teams,
  ordinary delegation and review fixes. A failed candidate does not stop
  its peers. A missing or timed-out recommendation leaves verified
  alternatives available. **Cancel comparison** stops dispatch and drains
  active sessions. The host never automatically retries an interrupted run.

## Review and decide

Compare check evidence, changed line counts, requests, elapsed time, usage
and unresolved issue categories. Open **Worktree and sessions** for the
branch, exact path, changed files and role conversations. If
[Review](18-review-and-project-checks.md) is enabled, use the editor's
session to inspect eligible checkpoint diffs. Large or non-text changes
can have unknown line counts. Usage stays unknown when the provider omits
counters or an attempt has no recorded response. QomposerChat has no billing data.

The recommendation is advisory. No winner is preselected. Choose a passing
approach and select **Confirm choice** once. QomposerChat verifies the chosen
checkout again. If the files have changed, the old result loses eligibility.
The decision is a record only. The edits stay uncommitted in their worktrees
for manual review and integration. QomposerChat does not merge, discard or clean up
these checkouts for you.

The host retains up to 32 comparison summaries and 4,096 retired IDs to
prevent replay. At capacity, new runs stop. Existing eligible choices remain
available. A restart makes earlier summaries read-only and marks unfinished
work interrupted. The journal omits prompts, titles, paths, file contents,
commands and reviewer prose. Native chats and local worktrees remain separate
and can contain that material. Keep secrets out of the task.

## Branch a chat

In an ordinary chat, open **Branches**, give the alternative a name and
choose a finished turn. Older starting points appear as you load earlier
replies. **Create branch** forks the chat at that point. Check the inherited
permissions and any queued input before sending another message.

Use **Back to parent** to return. Native chats and their names persist.
The tree links up to 128 alternatives in the current browser tab. A new
tab may show the named sessions without their relationships. **Copy a
summary** lets you write a note, add a selected reply excerpt and copy the
edited text for pasting into another chat. Nothing sends automatically.

**Chat branches share the same files.** Switching chats never restores
files. Use an isolated comparison for competing edits or the separate
checkpoint controls when you intend to restore file contents.

## Offline measurement

After the offline build, run `node bench/compare.js` with
`DSH_PRO_OFFLINE=1`. The benchmark starts an isolated web host and scripts a
loopback provider. Both implementations set the same package privacy flag.
The fixture independently reads the resulting JSON, checks the remaining
fields, confirms the base and clean source, and counts requests from the
actual HTTP bodies.

| Measured stage | Requests | Tool rounds | Request bytes | Elapsed |
| --- | ---: | ---: | ---: | ---: |
| Flash editor, test and review | 7 | 4 | 217,660 | 4.936 s |
| V4 Pro plan, Flash editor, test and review | 9 | 5 | 275,733 | 5.907 s |
| Advisory judge | 1 | 0 | 26,541 | Included below |
| Whole run, with overlapping alternatives | 17 | 9 | 519,934 | 8.935 s |

Both manifest checks passed. This run measures local orchestration with
scripted replies. Token counts are synthetic. It provides no evidence of
live model quality, price or latency. Leave the experiment opt-in until
a separate live comparison has explicit approval for its models, route
and request cap.

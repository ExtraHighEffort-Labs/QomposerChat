# Review changes and set up project tests

Phase 6 puts the review workflow in **Agents**. You can read a diff,
draft feedback, undo part of a change or configure a test without
starting a model turn. A confirmed fix can use your account and incur
charges. You decide the limits for each pass.

## Enable just what you need

All three settings start off. Enable them in the launcher and start a new
server with the resulting environment. Existing production servers keep
their current settings until the operator updates them.

| Goal | Launcher settings |
| --- | --- |
| Capture and review eligible file changes | `DSH_PRO_CHECKPOINTS=on` and `DSH_PRO_REVIEW=on` |
| Request a fix from a review | Both above and `DSH_PRO_REVIEW_FIX=on` |
| Review or fix delegated work | Enable `DSH_PRO_AGENTS=on` as well |
| Configure and run a saved project test | `DSH_PRO_VERIFY=on` and `DSH_PRO_TEST_SETUP=on` |

Set a switch to `off` or remove it to disable that capability on the
next launch. Stored checkpoints and project choices remain on the host.
You can leave fixes off and still copy feedback and undo changes.
The launcher rejects unrecognized values.

## Review a change from your laptop

1. Use a local **Standard** conversation with **Workspace Write** and
   approvals set to **Ask**. Finish the turn and leave plan mode. Wait for
   active jobs and terminals in that workspace to finish before writing.
2. Open **Agents → Review changes**. Choose a session and a turn. If
   available, **All retained turns** compares the earliest captured
   version to the latest version in one continuous chain. Select a single
   turn to see its recorded check outcome. A missing or incomplete check
   stays unknown. An edit after a check can make the result outdated.
3. Use **+** next to a line to comment. Arrow keys move between lines.
   Removed lines use their original numbers. Edit or remove individual
   notes, then choose **Copy feedback** to keep a copy. Drafts belong to
   the open review and the exact revision. Closing or signing out clears
   them. Copy them before an undo changes that revision.
4. To undo, check a file or a hunk, a group of nearby changed lines.
   **Preview undo** shows the inverse change. Inspect it, then choose
   **Confirm undo**. Only selected edits are reversed. Unselected edits
   remain on disk and in the refreshed comparison. A second undo needs a
   fresh preview. The original conversation and Git index stay intact.

For example, if a turn changes two separate functions and only one is
wrong, select the hunk for that function. Check that the preview restores
only those lines. If the edits are close enough to share a hunk, comment
on the specific line and request a fix instead.

Each confirmation expires after two minutes and works once for the
same login, agent, turn, revision and selection. If the files, workspace,
permissions or session change, refresh and inspect again. After a restart,
reopen an ordinary conversation to load its retained comparisons. Pending
confirmations expire. QomposerChat does not resume an interrupted fix automatically.

## Choose a fix

| Action | What runs | Where to look next |
| --- | --- | --- |
| **Fix in chat** | One bounded follow-up in the original conversation, with file tools and eligible automatic checks. There is no independent reviewer. | Open the same session and select its new turn. |
| **Fix and review** | A fresh worker in the original delegated worktree and a separate read-only reviewer. The previous worker stays closed. | In **Agents**, open the new run's **Changes**, **Worker** and **Reviewer**. |

Confirm the feedback, time and request limits before authorizing model
use. A pass defaults to 12 attempts and 20 minutes. Choose 3–50 attempts
and 1–60 minutes. Retries count. A delegated fix reserves two attempts for
review within the same cap. The worker can still run out of budget before
finishing. A reviewer must read a file touched by the fix, including a
file restored to its committed contents. A change with no inspectable
file can leave review incomplete. Each additional pass requires another
decision. A later ordinary chat has its own normal behavior.

Send up to 12 comments at once, 500 characters each and 2,400 total.
The host resolves each anchor against the selected revision. Paths, line
references and encoded comments must fit the 4,000-character task limit.
Split the feedback if the confirmation button indicates it is too long.
Submitted feedback becomes part of the native conversation.

For a completed delegated run, use **Changes** while its worker, parent
and registered worktree remain available. Undo affects that worktree
only. QomposerChat checks the worktree registration and inventory before changing
it and verifies the expected result after writing. Keep the parent and
worker idle. Previous passes, interrupted jobs and summaries restored
after a server restart cannot authorize new work. The history entry
describes the run when it finished. Review the current files before manual
integration. QomposerChat never stages, commits, pushes or merges as part of undo.

## Set a test for a project

1. Open **Agents → Project tests**, select the project and conversation,
   and verify the absolute workspace path.
2. Choose **Node.js**, **npm**, **pytest** or **Load package.json only**.
   QomposerChat shows the fixed host command. Install the selected test runner on the host
   before using the preset. The separate manifest check reads a root `package.json` up to
   256 KiB and checks that the platform parser can load it as an object.
   Use `package.json` as its trigger. A pass covers that one check only.
3. Enter 1–16 relative patterns, one per line. For example,
   `src/**/*.js` includes files under `src` at any depth. `**` covers
   all eligible changes. Set the timeout in milliseconds, up to 120,000.
4. Approve the command only if you trust the project and dependencies.
   Choose **Save settings**. Saving does not execute the runner. On a
   later matching edit, check the turn for the actual result. Choose
   **Off** and confirm **Turn off tests** to stop future automatic runs.

The setting is private to the host profile and workspace identity. A
separate worktree has its own identity. SDK and ACP v2 can use the same
preset when launched with the same profile, workspace and switches.
Setting `DSH_PRO_VERIFY_RULES` locks the screen to the launcher policy,
even if the value is empty, invalid or has no matching rule.

Automatic checks use the native foreground shell and read-only sandbox.
The Windows runner provides partial enforcement and permits local reads.
Tests that require writable caches, package installation or build output
may be blocked. If the Windows runner cannot access the shared job, QomposerChat
reports **blocked**. It does not rerun the command outside the sandbox,
drop the wrapper or switch presets. Missing totals, truncation and a successful exit without
verified test counts cannot earn a pass. See
[verification and recovery](12-verification-and-recovery.md) for custom
commands and limits.

## History, privacy and troubleshooting

- Review records eligible native `edit`, `write` and `apply_patch`
  changes while enabled. It cannot reconstruct earlier edits, terminal or
  MCP writes, or files that failed observation, permission or size checks.
  Unavailable history is never treated as a clean project.
- Checkpoints can contain source before and after a change. They live in
  `DSH_HOME/pro/checkpoints` outside the workspace. QomposerChat retains up to 32
  checkpoint records per workspace, each with up to 16 files and 2 MiB.
  An incomplete chain or an oversized diff may be unavailable. Try a
  single turn or the [checkpoint CLI](12-verification-and-recovery.md).
- Undo checks the file identity and exact bytes, preserves line endings,
  and records a recovery journal before writing. If a restore is interrupted,
  stop other writers and inspect `qomposerchat checkpoints interrupted`.
  Review and recovery records are private. Do not share them as diagnostics.
- Presets live in `DSH_HOME/pro/project-checks`. The browser can select a
  preset and triggers. It cannot supply a shell command, file path to
  overwrite, or patch body. Native tool permissions still apply.
- `--doctor` reports the effective switches and checks a synthetic
  three-edit comparison on SDK or ACP v2. With `DSH_PRO_TRACE=1`,
  `--report` summarizes activity without logging the diff, comment text,
  workspace paths or preview tickets. Scripted loopback responses verify
  the wiring. They do not measure live model quality or provider cost.

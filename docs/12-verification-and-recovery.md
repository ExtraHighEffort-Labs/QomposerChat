# Verification and recovery

## What runs

The existing syntax and caller checks run on eligible JS and TS edits.
`DSH_PRO_RECOVERY=on` also recognizes repeated shell diagnostics even when
the invocation, location or elapsed time changed. On the second match in a
turn, QomposerChat suggests a different approach for that type of failure. Examples
include checking a missing dependency, inspecting a type declaration or tracing
a failed assertion. It remembers up to eight fingerprints per agent and
clears them after success or at the next turn. A reminder does not retry a
command, switch models or approve an operation. Use `DSH_PRO_RECOVERY=off`
to disable both this behavior and the earlier edit-mismatch suggestions.
The separate `DSH_PRO_LOOPS` setting still controls repeated-call reminders.

Automatic execution and private file history are **separate opt-ins**.
Both apply to local, top-level `edit`, `write` and `apply_patch` calls in a
workspace-write session. They skip remote execution, subagents, program calls,
escalated calls, hidden paths and selected sensitive file types. They cannot
observe file writes made through a terminal, another application or an MCP
server. Unset either switch or set it to `off` and restart the launcher to
stop that feature. Existing history stays available.

## Approve a workspace check

Start the launcher in a trusted project. The following PowerShell example
checks whether the project's package manifest parses after a change. This
small check emits TAP totals based on the actual result.

```powershell
$env:DSH_PRO_CHECKPOINTS = 'on'
$env:DSH_PRO_VERIFY = 'on'
$env:DSH_PRO_VERIFY_RULES = @{
  root = (Get-Location).Path
  rules = @(
    @{
      include = @('package.json')
      command = 'try { Get-Content package.json -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop | Out-Null } catch { Write-Output "not ok 1 - package manifest"; exit 1 }; Write-Output "ok 1 - package manifest"; Write-Output "# tests 1"; Write-Output "# pass 1"; Write-Output "# fail 0"'
      timeoutMs = 10000
    }
  )
} | ConvertTo-Json -Depth 5 -Compress
qomposerchat web
```

For a larger project map each affected area to an approved focused command,
for example `src/billing/**/*.ts` and `test/billing/**/*.ts` to the same
billing test suite. Include shared dependencies explicitly. QomposerChat selects
tests by the configured paths. It does not infer a complete dependency graph.
Keep project-specific runners and limits in the command. A runner that
requires writable caches, job locks or a writable build directory may be
unsuitable for automatic checks.

- Only the launcher environment supplies custom commands. The optional
  [Project tests](18-review-and-project-checks.md) screen offers fixed presets
  if the launcher leaves `DSH_PRO_VERIFY_RULES` unset. QomposerChat compares the exact
  absolute workspace root and case-sensitive slash-separated paths. A single
  star stays within one path component. A double star as a whole component
  matches zero or more directories. File names never enter the command text.
- Supply up to 32 rules, each with 1–16 include patterns. Each command is
  limited to 2,048 characters. The default timeout is 15 seconds, with a
  120-second maximum. Invalid configuration, conflicting timeouts or more than
  three distinct matches disable that plan. Rules do not change any provider
  or account settings.
- After each completed mutation, matching commands run in order, once each.
  A multi-file patch gets one plan. The first failure, timeout, block or
  inconclusive result stops the plan. There are at most six automatic
  command attempts per agent turn. A plan that will exceed the remaining
  budget is skipped as a whole.
- Commands use the declared PowerShell or Bash tool, its approvals and
  guards, and a read-only foreground sandbox for this invocation. The session
  keeps its prior policy. A timeout terminates the check. A rejection stays
  rejected. The Windows ACL runner reports partial enforcement and does not
  confine reads. Use only trusted projects and commands, including the code
  they load. Do not put secrets in the rules.
- QomposerChat sends a compact check result with the mutation. It preserves the
  native diff, return value and tool call ID. A test pass requires exit zero
  and consistent positive runner totals. Ambiguous, incomplete, skipped or
  truncated output cannot earn a pass. A successful mutation can have a
  failed test. Expand the turn to inspect its details, and use an approved
  manual check when you need the full runner output.

## Preview and restore changes

Use the same QomposerChat home and workspace directory as the session. The CLI
also works from a source checkout by passing the absolute path of
`scripts/qomposerchat.js` to the supported Node executable.

```powershell
qomposerchat checkpoints list
$id = Read-Host 'Checkpoint ID'
qomposerchat checkpoints show $id
qomposerchat checkpoints restore $id
qomposerchat checkpoints restore $id src/billing/fee.ts --apply
qomposerchat checkpoints interrupted
```

Choose a listed ID. Omit the file to restore the full group.
Preview first. Only `restore` with `--apply` changes files. Restore overlapping
edits newest first and avoid concurrent writers. Changes to other paths and
the Git index are left alone.

QomposerChat uses the native observation and permission checks. Existing files
require a prior authorized, unredacted native read in the current session
or a verified mutation from that session. If a file changes, read it again.
Eligible new files use a guarded create. Before a mutation, QomposerChat saves the
original UTF-8 bytes including line endings and a possible BOM. It checks
the committed versions before publishing a checkpoint. Unsupported, binary,
oversized or denied inputs can leave an edit without a usable checkpoint.
Only an issued checkpoint ID indicates a successful save.

Private data lives in `DSH_HOME/pro/checkpoints` outside the workspace.
A checkpoint can contain source code. QomposerChat retains the latest 32 completed
records per workspace, up to 16 files and 2 MiB per record. File identity
and content checks reject replacements, stale changes, unsafe paths and
links. On Windows the writer restricts each new record to the current user
before saving any content. Restoring a deletion recreates a file with new
filesystem metadata. POSIX recreations use the recorded ordinary mode bits.

Restore preflights the whole selection and writes a recovery journal before
making changes. If a write fails it attempts to roll back the group and
preserves conflicting work. A process crash or conflicting writer may still
require manual recovery. After work has stopped, `checkpoints interrupted`
lists pending journals, their files and local locations. They can contain
original text. Review them privately. They remain separate from automatic
history rotation and cannot be applied as verified checkpoints.

## Offline checks

The [SDK and ACP v2 scenarios](../test/verification-wire.test.js) use
synthetic, account-disabled workspaces. The [web test](../test/web-profile.test.js)
boots the real standard preset against a loopback provider. The check command
asserts the contents of an edited file in the native shell. The provider
replies are scripted. The results establish tool execution, serialized
feedback and local restoration, without measuring live reasoning quality
or provider savings.

The `--doctor` probe uses a fixed rule and disposable workspace, independent
of the operator's rules. With tracing enabled, `--report` includes counts
and timing for verification and checkpoint activity. These new trace
records omit commands, file contents, diagnostic text and checkpoint IDs.

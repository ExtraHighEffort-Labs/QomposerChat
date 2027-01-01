# Adaptive reasoning and performance

Use the three settings independently in the launcher. All default to
`off`. The CLI rejects unrecognized values and the runtime treats them
as disabled. Removing the settings restores normal operation after
restart. The older [simulation](10-adaptive.md) remains a separate fixture.

## Choosing effort

With `DSH_PRO_ADAPTIVE=on`, a short greeting or a single, narrowly
worded lookup such as “Which file calls estimateWindow?” uses Low for
its first step. An ordinary coding request starts at the provider default.
A qualifying failure requests High for the next step. A passing check
clears the accumulated failures.

Only local, top-level user turns on Flash with the existing official
or account provider qualify. The workspace must have a recognized
read-only or workspace-write policy. Child agents, delegated worktrees,
inherited sessions, remote execution hosts and auxiliary model calls
keep their existing routing. A change to the selected model, effort or
workspace or another user instruction ends adaptation for the current turn.

An explicit effort pins the selection. ACP v2 supplies High by default.
In a High session, a single plain-text user message beginning with
`[adaptive] ` opts that turn into the launcher's policy. For example,
`[adaptive] Fix the invoice rounding test.` The prefix stays in the
message. Text in files, tool output, previous turns and generated
summaries cannot activate it. Off, Low and Max selections stay pinned
even with the prefix.

## Limiting escalation

`DSH_PRO_ESCALATE=on` only takes effect with `DSH_PRO_ADAPTIVE=on`.
The extra permission allows a single V4 Pro attempt at High on the same
provider. This can cost more than Flash. No extra assistant step is added.

- Two different tool rounds in one turn must report native literal edit
  mismatches or counted test failures. A parallel batch contributes at
  most one failure. A tool ID reused in a later round counts independently.
  Missing files, blocked or elevated tools, ordinary error prose and
  interrupted calls do not qualify.
- The adapter must already offer Pro on the selected route. There is no
  additional model discovery request. Large histories and attachments
  stay on Flash. The final serialized Pro request is limited to 256 KiB
  and at most 8,192 output tokens. Smaller configured limits still apply.
  These limits bound the request size. They cannot guarantee a currency
  amount. A final payload that exceeds the limit is stopped before fetch.
- An HTTP error consumes the attempt. Automatic retry and overflow
  resubmission are disabled for that request. A later step returns to
  Flash. Summaries, titles, translation and review that follow the primary
  model also use Flash. Explicitly chosen auxiliary models keep their
  own settings.
- The native request header and answer retain the actual model. QomposerChat
  records the original choice in the session's pending selection before
  logging a temporary header. A crash, error or turn ending on Pro leaves
  the original choice ready for the next request. No profile is rewritten.

## Reading the dashboard

`DSH_PRO_PERFORMANCE=on` enables an in-memory window of up to 100
finished turns. **Agents → Performance** is available to the signed-in
web owner even when agent delegation is disabled. Opening or refreshing
the panel requests a private, uncached snapshot. Closing the panel or
signing out cancels the read. Restarting the server clears the window.

| Measurement | Meaning |
| --- | --- |
| Elapsed time | Time from the native turn start to its end, including time waiting on tools and people. |
| Time to verification | Time from turn start to the last recognized passing check on a completed turn. A later tracked mutation or inconclusive check invalidates it. |
| First check passed | Passing first checks divided by turns with a known first-check result. An unchecked turn never counts as a pass. |
| Requests | Primary Messages HTTP attempts including failures and retries. Catalog, upload, title and compaction requests are excluded. This is not an account billing total. |
| Cache reuse | Sum of reported cache reads divided by total input for turns with paired counts. Total input includes uncached input, cache reads and cache writes. |
| Tools | Model-requested tool calls. Repeats match the same name and serialized arguments within a turn. Failed edits include failed edit, write and patch results. |
| Model and effort | Values observed at dispatch. Mixed means the turn used more than one value. A manual Pro request does not count as an escalation. |

The panel shows sample sizes. A missing input or output count stays
unknown even if the provider reports the other. If a retry lacks usage,
the turn's token totals stay unknown. Automatic checks use the existing
[approved rules](12-verification-and-recovery.md). Manual checks need
a recognized foreground test command and visible runner totals.
Verification covers those checks and tracked file edits only.

The recorder discards tool fingerprints after the turn. Snapshot rows
contain counters, timestamps, durations and fixed categories. They contain
no prompt, source, path, command, tool output, session identifier or
credential. On all clients, separately enabling `DSH_PRO_TRACE=1` saves
the performance rows and adaptive decisions in the ordinary private
session trace. Use `node scripts/qomposerchat.js --report` to inspect the
latest trace. Turning the recorder off leaves existing traces intact.

## Offline verification

Use the [supported Node runtime](../README.md#build-and-verify) with
the ACP checkout when available. Run these from the project directory.

```powershell
$env:DSH_PRO_OFFLINE = '1'
$env:DSH_BENCH_ACP = (Resolve-Path ..\deepseek-harness-acp).Path
npm.cmd test
node scripts/qomposerchat.js --doctor
node bench/adaptive-runtime.js
node bench/read-history.js
```

The [paired replay](../bench/adaptive-runtime.js) checks a real file
repair and a process resume in isolated workspaces. Each client sends
the same scripted task once with the features off and once with them on.
The results include serialized request bytes, round counts and local
prompt-to-idle times. Input token counts require the optional Rust
counter. The [read benchmark](../bench/read-history.js) measures just
the compaction pass on fresh synthetic histories. An optional path to
the previous implementation as an `.mts` file enables alternating
before/after samples and a byte-for-byte comparison.

These replays cannot establish live cache reuse, latency, quality,
price or a change in model-chosen round trips. A live Flash cache
comparison still requires [separate owner approval](10-adaptive.md#what-remains-unknown)
for the route and exact two-attempt cap. A Pro comparison requires its
own approval.

### December 29 offline results

Node 24.24.0 ran the paired replay on build `15f0cad4f6affc7a`.
Each arm repaired the fixture, checked its exact contents, and resumed
the same session in another process. Each used nine primary requests
and five tool rounds. The enabled arm used one Pro request and one
low-effort greeting. The baseline stayed on Flash at High.

| Client | Policy | Request body bytes | Local prompt-to-idle time |
| --- | --- | ---: | ---: |
| SDK | Off | 342,127 | 371 ms |
| SDK | On | 344,073 | 384 ms |
| ACP v2 | Off | 276,452 | 2,443 ms |
| ACP v2 | On | 280,862 | 2,483 ms |

The optional Rust counter was absent. These are single scripted runs
with fixed tool choices. The enabled arms sent slightly more data and
took slightly longer locally.

The separate read-compaction test used the source from Phase 4 build
`47a4c675b4cfcf2e` as its baseline. Each row reports the median of 30
alternating trials per version after eight warmups. The serialized output
matched byte for byte on every workload with both read settings.

| Synthetic history | Phase 4 | Phase 5 |
| --- | ---: | ---: |
| 96 identical 500-line reads | 5.938 ms | 0.310 ms |
| 96 mixed reads and other tools | 2.776 ms | 1.059 ms |
| 96 unique 500-line reads | 3.753 ms | 2.487 ms |
| 1,200 other tool rounds | 0.233 ms | 0.068 ms |

Each invocation reuses the validation for identical text in the current
file view. A changed or invalidated view discards that work. No file
text survives in a process-wide cache.

# Adaptive reasoning and escalation in the offline benchmark

This page records the original simulation. The [Phase 5 runtime](16-adaptive-performance.md)
uses separate per-step decisions and an independent offline replay.

The SDK and ACP v2 both changed reasoning effort between Flash requests and switched to V4 Pro after a second failed read. The [simulation](../bench/adaptive.js) registers a temporary plugin in a synthetic, read-only QomposerChat home. The runtime never registers the simulation plugin. Only this benchmark accepts the value `simulate`. No profile, default model, provider setting or account needs to change.

## Replay

Use the source build and supported Node version from the [setup guide](../README.md). In a disposable PowerShell process, run

```powershell
$env:DSH_PRO_OFFLINE = '1'
$env:DSH_PRO_ADAPTIVE = 'simulate'
node bench/adaptive.js
```

The command runs the SDK and also runs ACP v2 if `DSH_BENCH_ACP` points to the approved adapter checkout. The [driver](../bench/harness.js) creates a fresh workspace, disables the account adapter and retry plugin, and accepts only its synthetic credential at the loopback Messages endpoint. The simulation passes the two switches and exact synthetic home through the temporary Cordis patch. The plugin checks those values, the loopback origin and read-only mode before installing any hooks.

Each client made three local Messages requests. The scripted endpoint requested two distinct missing files in separate steps, then returned a final answer. These are the observed fields on both clients.

| Previous failed reads | Wire model | `output_config.effort` | Attached historical signatures | Model change notices |
| ---: | --- | --- | ---: | ---: |
| 0 | `deepseek-flash` | low | 0 | 0 |
| 1 | `deepseek-flash` | high | 1 | 0 |
| 2 | `deepseek-v4-pro` | high | 0 | 0 |

The first two requests retained the same system text and tool schemas, and the first message sequence remained a prefix of the second. Both failed tool results kept their original call IDs on V4 Pro. The DeepSeek serializer's replay validator omits signatures when the source and destination models differ. Neither tested client emitted a model change notice. Upstream offers a separate `installModelSelection` helper for clients that want those notices.

## Where the decision fits

In the pinned QomposerChat 0.4.0-rc.1 sources, `dsh-agent-loop/src/agent.ts` calls `inbox.claim()` and then reads `this.model.current()` in `preStep()`. It captures the tool set and assembles the system prompt before dispatching `agent/pre-step`. That event already sees the fixed choice. Later, `prepareRequest()` explicitly rejects provider, model or effort changes in the deprecated `agent/request` waterfall. A retry uses the same captured selection.

The fixture selects low effort synchronously in `agent/inbox/claimed` on the first direct user turn of a fresh root agent. Only a top-level `read` failure with structured code `FS_NOT_FOUND` qualifies. It ignores nested calls, aborted calls, duplicate call IDs, ordinary tool output and error prose. The first qualifying result raises effort. The second switches models. Both use `agent.model.select()` in `tools/result` before the next step captures its selection. The original `deepseek-official` provider is retained throughout.

This trigger exercises timing. Two missing files do not establish that a task needs a stronger model. The fixed low starting effort belongs only to the synthetic fixture. A real policy would need an explicit opt-in, a manual override that always wins, a request and spend budget, and separate handling for parallel failures and interrupted sessions.

In `dsh-agent/src/model-selection.ts`, selecting a model appends a durable `model/selection` event. The simulation attempts to restore the original choice at turn stop or idle only if it still owns the selection. The replay does not verify a subsequent turn, crash recovery, or resume. Discard the benchmark home after use.

The `dsh-auxiliary-model` service provides slots for separate operations such as titles and timeline reports. A slot can resolve a primary route, an explicit route or an automatic candidate, with independent effort preferences. Automatic discovery can query provider listings. It does not choose the current conversation step. This simulation uses no auxiliary slot or discovery call.

## What remains unknown

The loopback measurements establish request serialization only. Scripted usage cannot establish provider acceptance, key/value cache reuse, speed, cost or task quality. No live requests were made.

**A live two-request cache check requires separate owner approval** for the account, provider route, model, efforts and exact attempt cap. A possible approved check would send one synthetic Flash request at low effort, then one same-session continuation at high effort with the same system and tool prefix. Count every provider HTTP attempt, including failures and catalog requests. Disable retries, redirects and fallback. Stop after two attempts even if no pair completes. Record timing, tool rounds, correctness, input, cached and uncached input, and output tokens when reported. Omit credentials, prompts and reasoning. Missing cache telemetry remains unknown. A single pair cannot isolate the effect of effort on caching. Cross-model behavior needs a separate approved comparison.

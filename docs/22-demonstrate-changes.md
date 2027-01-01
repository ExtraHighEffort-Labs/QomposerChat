# Demonstrate completed changes

Use **Agents → Review changes → UI verification** to see a local page
at the revision you are reviewing. The browser runs on the QomposerChat host.
A laptop can inspect the evidence without running the project locally.
Setup, capture and inspection use zero model requests.

## Enable on the host

Set these three switches in the web launcher's environment. Each starts
off. Only the signed-in owner has access.

```powershell
$env:DSH_PRO_CHECKPOINTS = 'on'
$env:DSH_PRO_REVIEW = 'on'
$env:DSH_PRO_DEMO = 'on'
```

The build copies the locked Playwright Core driver into QomposerChat's own
runtime. It never downloads or launches a browser during the build.
The desktop needs the matching local Chromium headless shell in the
Playwright browser cache, or a compatible Chromium executable selected
by the operator with `DSH_PRO_DEMO_BROWSER` (absolute path). Never use an
untrusted executable. The Windows launcher uses Python 3.13 under
`%LOCALAPPDATA%\Programs\Python\Python313`. The operator can specify
another trusted absolute Python path in `DSH_PRO_DEMO_PYTHON`.

On Windows, the worker uses a separate, hidden desktop.
A private Windows job limits cancellation to the process tree created
for this capture. The host admits one capture at a time. An unavailable browser
or failed launch stops the attempt. There is no automatic retry or
fallback to a visible browser. The worker uses a fresh short profile
inside the private demo directory and removes it on completion, timeout
or cancellation. It never needs a personal browser profile, native
input, the clipboard or pointer control.

## Choose a preview

1. Open an eligible idle Standard conversation in **Workspace Write**
   with **Ask** approvals, outside plan mode. Select **Review changes**
   in **Agents**, then choose one retained turn. A completed eligible
   delegated worker also has **Changes** while its registered worktree,
   parent and worker are still available. The combined history view
   cannot authorize a capture.
2. Expand **UI verification** and select **Set up UI verification**.
   The setup belongs to that workspace on the host. A worktree has a
   separate identity. Keep other writers, native jobs and terminals
   idle in the reviewed workspace.
3. Choose a preview source, list up to four unique routes, choose
   **Desktop** (1280 × 800), **Mobile** (390 × 844) or both, and
   choose a timeout of 1,000–30,000 ms. The default is 15,000 ms.
4. **Save setup** validates and stores the choice. Saving runs no
   project command, browser or HTTP request. Saving a new setup clears
   earlier captures for this workspace.
5. Select **Verify UI**. The host opens each selected page and takes a
   viewport PNG. Expand a thumbnail for a larger view. Close it with
   **Close** or Escape. Use **Re-capture** to replace the evidence for
   this turn. Use **Check freshness** to reload saved evidence without
   running the browser again.

| Source | Example setup | What the host opens |
| --- | --- | --- |
| Workspace HTML | `public` or `public/index.html`, routes `/` and `/about.html` | The selected entry and its sibling `about.html` through a temporary read-only server on an ephemeral IPv4 loopback port. |
| Local web server | `http://127.0.0.1:3000/app/`, routes `/` and `/orders` | The exact base URL and `/app/orders` on an already running, trusted development server. |

Use simple relative paths and start each route with one slash. A folder
uses `index.html`. Static routes must resolve to HTML. Each static
asset must pass the native read policy and the file checks. Hidden and
sensitive paths, links, traversal, alternate URL encodings, query strings
and fragments are unsupported. The server mode accepts only HTTP with
an explicit port on `127.0.0.1` or `localhost`. Connections use numeric
IPv4 loopback. A development server bound only to IPv6 will be unavailable.

The browser receives only bounded same-origin GET responses. Redirects,
other origins, forms, frames, workers, downloads and WebSockets are
blocked. No personal cookies or credential headers are forwarded.
Up to 128 requests, 2 MiB per resource and 16 MiB total are allowed per
capture. Apps that require sign-in, third-party assets, live sockets,
query parameters or other unsupported features may render incompletely.
A local server can itself have side effects or call other services.
Use a trusted preview with synthetic data and no upstream dependencies.

## Read the evidence

**Exercised** counts route and viewport pairs with a successful page load
and a retained PNG. **Skipped** lists pairs where navigation, capture or
the image limit prevented that result. Each entry has an HTTP status when
available, elapsed time, failed and blocked request counts, and up to six
console errors and six uncaught page errors of 180 characters each.
A captured page can still have errors. The browser waits briefly for
layout after load. It does not click controls, submit forms or validate
business outcomes. The turn's recorded test check remains separate.
If present, its control returns to the check summary above the diff.

The host binds each bundle to the workspace identity, session, turn,
full 64-hex review revision and checkpoint history. It checks the
reviewed files before capture and again before publication. Static mode
also records the identities and hashes of the assets actually served.
The server verifies them when reading the evidence. A changed file,
a new checkpoint or an undo can make a previous capture **Outdated —
re-verify after edits**. QomposerChat withholds stale images. An open panel
checks status every five seconds, on return and before expanding an
image. Refresh the review after an edit, then capture the new revision.

A loopback server can serve an old build even when the reviewed source
has not changed. The evidence records what that server returned at
capture time. Rebuild the preview separately and re-capture after any
server-side change. Editing unrelated files outside the checkpoint or
served-asset set is not continuously monitored.

## Privacy and rollback

Each workspace retains at most four distinct session-and-turn bundles
in one private record under `DSH_HOME/pro/demos`. The record is capped at
12 MiB including encoded screenshots. A capture has at most eight PNGs,
1.5 MiB per PNG and 6 MiB of PNG data in total. Older bundles are evicted
first. The host checks ownership, permissions, location and file identity.
Directories use owner-only access (0700 or the Windows equivalent).

Screenshots and messages may display sensitive information even with
bounded error text. Inspect trusted local fixtures only. The model never
receives evidence automatically. Review fixes still require explicit,
line-anchored feedback and separate confirmation. Video and automatic
attachment of findings are outside this version.

`--doctor` checks route validation, disabled behavior and stale files
with an isolated synthetic checkpoint. It does not launch Chromium.
The separate offline wire test runs the real browser and reports a skip
if its binary is absent. With tracing enabled, the demo section of
`--report` contains only status, timing, counts and staleness.

Choose **Edit setup → Off → Turn off and clear** to remove the saved
evidence for that workspace. Unset `DSH_PRO_DEMO` or set it to `off`
to remove the feature on the next launch. Disabling the launcher flag
alone leaves saved host data intact.

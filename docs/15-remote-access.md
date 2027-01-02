# Remote access and updates

Using the Windows installer? See [update or remove the Windows app](24-windows-installation.md#update-roll-back-or-uninstall). The managed server instructions below apply to a separate source deployment.

QomposerChat web can reconnect to the same desktop from a laptop, remember
the active chat and switch between verified local releases. Set
`DSH_PRO_REMOTE=on` in the **desktop web launcher** to enable the additional
controls. It defaults to off. Existing SDK and ACP v2 launchers keep their
normal interfaces.

## Connect and return

1. Open the pairing link supplied by the desktop. Treat it as private.
2. After the page signs you in, bookmark the clean address, with no
   `?token=` parameter. On a private network, keep both devices connected
   to that network.
3. Return using the same browser profile and the same server address.
   The desktop must retain its QomposerChat home, listener protocol and port.
   Changing the network address, clearing site data, revoking access or
   using a different browser profile can require a new sign-in.

The native web host issues and validates the browser login. The default
lifetime is 30 days. A new launch link replaces the previous launch link
when the server restarts. An existing valid browser login can survive that
restart. QomposerChat's tab recovery saves neither the link nor a browser login.

**Settings â†’ General â†’ Manage devices** opens the native **Remote
connection** page. Choose **Sign out** for the other browser, check the
target and confirm. The current browser cannot revoke itself here. Check
the reported result before assuming a sign-out succeeded.

**Previously seen** covers identified browsers that have not reappeared
in the live directory after a restart. The host keeps up to 24 public
device identifiers, generic labels and last-seen times. A historical
entry alone says nothing about whether the device still has access.
Sign-out goes through the same native device service and its permission
checks. A browser that has signed out may sign in again with a valid new
invitation.

## Reconnect and recover drafts

Disconnecting leaves the running server in charge of work. The browser
uses QomposerChat's native connection and checks its status with bounded retries.
It never resends a prompt, an approval or an update request as part of
reconnection. If the host changes builds, the page reloads when it is
safe to do so. Unsent input can leave a **Reload** button instead. Save
that work before reloading. If access has expired, choose **Sign in**.

QomposerChat uses tab storage scoped to this login and origin for the last
eligible session and up to eight plain text drafts of at most 16,384
characters each. It checks membership, archive status and current access
before restoring text. The user can choose another chat while startup
is still resolving. A sent draft clears, while a refused submission
remains editable. Closing the tab, signing out or losing browser storage
can clear recovery data.

Attachments, commands, quoted or referenced content, long text and
recognized credential patterns are excluded from draft restoration.
The live editor retains unsent work across conversation switches in the
same page. Save excluded content before refreshing or closing the page.
Pattern checks are heuristic. Avoid entering secrets into drafts.

## Install

Open **Settings â†’ General â†’ Devices and installation** in the browser on
the device you want to use. Choose **Install QomposerChat** if offered, or
follow the instructions shown for that browser. Installation needs the
browser's own confirmation. The standalone window opens the deployment's
clean root and uses the local QomposerChat icons. It still needs a running host.
QomposerChat does not cache private chats, pairing URLs or API responses in a
service worker.

## Manage releases on the desktop

The server can switch builds only when launched through the managed
`qomposerchat web` command. Direct `lib/bin.js web` launches are unmanaged.
The web UI cannot install packages, download a build, select an arbitrary
path, run a command supplied by the browser or edit launch arguments.

Use an existing trusted parent directory outside the checkout. Choose a
new, dedicated subdirectory for `DSH_PRO_RELEASE_DIR`. QomposerChat creates it
with owner-only permissions on first staging. It refuses an existing
directory that does not meet the private-directory checks.

The following Windows example runs from the QomposerChat checkout. Use
your supported Node installation and preserve your existing launcher
settings, including any Phase 1â€“3 switches. Build and test in the offline
copy before staging. Staging copies local files and verifies their names,
sizes and SHA-256 digests. It does not publish or activate a new server.

```powershell
$node = (Get-Command node.exe).Source
$env:DSH_PRO_REMOTE = 'on'
# Example for a new installation. Keep an existing release directory in place.
$env:DSH_PRO_RELEASE_DIR = Join-Path $HOME '.qomposerchat-releases'
$env:DSH_PRO_OFFLINE = '1'
& $node scripts/qomposerchat.js stage-update
if ($LASTEXITCODE) { throw 'Staging failed' }
```

The first managed launch uses the staged build. Start it only after
the operator has approved the switch and the prior listener has stopped.
Keep a fixed local port, the same public URL and the same trusted host
when using an existing reverse proxy. Do not change the service's home or
account. This local-only example omits deployment-specific proxy options.

```powershell
Remove-Item Env:DSH_PRO_OFFLINE -ErrorAction SilentlyContinue
Remove-Item Env:DSH_BENCH_ACP -ErrorAction SilentlyContinue
& $node scripts/qomposerchat.js web --host 127.0.0.1 --port 4173 --no-open
```

The launcher stays running while the server switches builds. Future
`stage-update` commands use the same release directory from a separate
offline process. Staging a verified copy makes it available to the owner
without replacing the running copy. Each version occupies its own
directory. Staging omits the optional generated TypeScript bytecode cache.
An interrupted stage can leave a private `.staging-*` directory. It is
never a launch candidate and does not reserve the final build name.

## Update or roll back

1. In **Settings â†’ General â†’ Server updates**, refresh the status. Check
   both build identifiers. Availability reflects local staging only.
2. Finish active work and close running terminals. Queued prompts, active
   agents, delegated jobs and native background jobs also block a restart.
3. Choose **Update & Restart** or **Roll back & Restart**. Confirm the
   exact change in the dialog. All connected browsers briefly disconnect.
4. Check the running build after reconnecting. A target is verified on
   disk while the old server stays up. The launcher rechecks for work
   immediately before shutdown and checks startup and HTTP readiness
   before recording the new active build.

If the target fails verification, the old process continues. If startup
fails, the launcher attempts to restart the prior verified build. Rollback
changes the runtime only. It does not undo user edits, change settings or
roll back session data. Keep the previous build and backups until the
replacement has been checked. A failure of both copies needs attention
on the desktop.

Set `DSH_PRO_REMOTE=off` or unset it and restart the ordinary launcher to
return to the native web behavior. The `--doctor` report includes the
configured remote and managed-launch flags. The browser's server status
shows whether a live manager is actually attached.

## Verification

The [web tests](../test/remote-wire.test.js) use an isolated home and
loopback server. The [launcher tests](../test/managed-web.test.js) cover
busy refusal, stale selections, update, rollback and failed startup.
[Release checks](../test/release-files.test.js) cover malformed, linked,
changed and incomplete trees. [Draft](../test/resume-chat.test.js) and
[connection](../test/remote-connection.test.js) checks cover reload,
sign-out, network recovery and deferred refreshes.

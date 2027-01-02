<p align="center"><img src="assets/icon.svg" width="84" height="84" alt=""></p>

# QomposerChat

**Talk to your coding agents in one project chat.** Ask Flash to investigate a problem, get a second opinion from Pro, then open either conversation to see the work behind an answer. The Studio Room shows who is working and who needs you.

[Windows x64 · v0.1.2](https://github.com/ExtraHighEffort-Labs/QomposerChat/releases/tag/v0.1.2) · [Install](#install-on-windows) · [Give your agent the setup prompt](docs/install-with-agent.md) · [Try a project](#try-a-project) · [Report a bug](https://github.com/ExtraHighEffort-Labs/QomposerChat/issues/new)

QomposerChat runs on your computer and opens in a browser. It builds on DeepSeek Harness and works independently of codeQomposer and the ACP adapter. Bring your own DeepSeek access for live conversations.

## What can I do?

- **Find the right conversation.** Open a desk in Studio Room, follow its activity and return to the room without stopping the chat.
- **Share a question.** With project chat enabled, mention an agent by its handle. Messages you send to the group are shared. Existing private conversations stay separate.
- **Try two solutions.** Enable [Compare](docs/20-compare-approaches.md) to run two approaches in separate Git worktrees, inspect the changes and check the results before choosing one.
- **Check a change.** With [review and checkpoints](docs/18-review-and-project-checks.md) enabled, preview a diff, leave a comment or undo a change. [Project memory](docs/13-project-memory.md) can carry decisions into a new conversation.

## Install on Windows

**Install once and start a chat from any project folder.** The Windows x64 package includes Node.js, pnpm, TypeScript and a native code parser. You can install it for your Windows account without administrator rights or a GitHub login.

1. Save [install.ps1](https://github.com/ExtraHighEffort-Labs/QomposerChat/releases/download/v0.1.2/install.ps1), the [Windows ZIP](https://github.com/ExtraHighEffort-Labs/QomposerChat/releases/download/v0.1.2/qomposerchat-v0.1.2-win-x64.zip) and [SHA256SUMS.txt](https://github.com/ExtraHighEffort-Labs/QomposerChat/releases/download/v0.1.2/SHA256SUMS.txt) in the same empty folder. Keep the ZIP intact.
2. Follow the [Windows guide](docs/24-windows-installation.md#check-the-downloads) to compare the hashes and inspect the installer. Run `.\install.ps1 -FromLocal $PWD.Path` in that folder if your PowerShell policy allows.
3. Open a new PowerShell window. Run `qomposerchat --version` and check for `QomposerChat v0.1.2 (build 6dcad29ac5f8840f)`.

The [Windows guide](docs/24-windows-installation.md) covers the install folder, PATH, updates, rollback and uninstall. If you used the source beta, keep your existing profile. The installer does not migrate it.

## Try a project

Open PowerShell in a small project you can experiment on. Use a new home for this example. If you already use DeepSeek Harness, choose a folder separate from your regular profile.

```powershell
$env:QOMPOSERCHAT_HOME = Join-Path $HOME '.qomposerchat'
$env:DSH_PRO_AGENTS = 'on'
qomposerchat web --no-open
```

1. Open the local sign-in link from the terminal. Treat it like a password. Keep the terminal running.
2. Select a project and start a chat using your own DeepSeek access. Ask which file handles the feature you want to change.
3. Use **Add agent** for a second desk in the same project. Return to the group and type `@` to pick a participant. Ask for a different approach.
4. Open a desk to inspect the response. Use **Show studio room** to return. Press **Ctrl+C** in the terminal when you are done.

**Before sending a message**, check the account, model and project. Conversations can send code and context to the provider. Real requests can consume a subscription allowance or incur charges. Additional agents can make additional requests. Only run commands and projects you trust.

## Optional features

- [Agent workspaces](docs/14-agent-delegation.md) require an existing, trusted folder outside your project. Set `DSH_PRO_AGENT_POOL` to its absolute path before you start the server. A group chat alone does not create that folder.
- [Teams](docs/19-team-coordination.md), [roles](docs/21-roles-and-permissions.md), [project checks](docs/12-verification-and-recovery.md) and [browser demonstrations](docs/22-demonstrate-changes.md) have separate switches. Start with the features you need.
- [Returning from another device](docs/15-remote-access.md) requires a running desktop. Keep it on a trusted private network. Do not expose the listener or a sign-in link publicly.

## Build and verify

Use **Windows x64**, Git and a current Node.js version matching `^24.22.3 || >=26.13.1`, with npm. Make sure your terminal is using that version. Python 3 and Chromium are optional for browser demonstrations. Other operating systems have not been verified for this release.

Download and extract the [source ZIP](https://github.com/ExtraHighEffort-Labs/QomposerChat/archive/refs/tags/v0.1.2.zip), then open PowerShell in the folder containing `package.json`. To use Git instead, clone the tag with `git clone --branch v0.1.2 --depth 1 https://github.com/ExtraHighEffort-Labs/QomposerChat.git` and enter the new folder.

```powershell
node --version
npm.cmd ci --ignore-scripts
if ($LASTEXITCODE) { throw 'Dependency setup failed' }
npm.cmd install --global --prefix "$PWD\dist\stock-0.4.0-rc.1" '@deepseek-ai/dsh@0.4.0-rc.1'
if ($LASTEXITCODE) { throw 'Harness setup failed' }
npm.cmd run build
if ($LASTEXITCODE) { throw 'Build failed' }
node scripts/qomposerchat.js --doctor
```

Keep the **prefix** in that command. It places the standalone Harness package inside this checkout. The build checks the upstream sources before applying local changes. The diagnostic uses scripted replies and should report `appVersion` **0.1.2**. The separate `version` field belongs to Harness.

For project chat from source, use `$env:DSH_HOME = Join-Path $HOME '.qomposerchat-source'` and `$env:DSH_PRO_AGENTS = 'on'` in a fresh PowerShell window. From the checkout run `node scripts/qomposerchat.js web --host 127.0.0.1 --port 4173`. Keep the local sign-in URL private.

## Testing from source

To run the offline suite from a new PowerShell session in this checkout, set `$env:DSH_PRO_OFFLINE = '1'` and run `npm.cmd test`. The suite builds a separate runtime, uses synthetic profiles and talks to local test servers. It needs no provider account. The ACP integration and browser checks depend on their optional prerequisites. Close the test shell before launching the interactive build.

If you run into trouble, include your Windows and Node versions, the app version, the steps you took and what you expected. Use a small example with made-up data. Leave out prompts, account details, logs, pairing links and proprietary code. See [private reporting](SECURITY.md) for sensitive issues.

## License

ExtraHighEffort Labs publishes its code under the [MIT license](LICENSE). [Upstream DeepSeek code](LICENSE-DeepSeek), [Figtree](assets/figtree-OFL.txt) and [LobeHub icons](assets/lab-logos-LICENSE.txt) retain their own notices. See [NOTICE](NOTICE.md). This project is independent of DeepSeek.

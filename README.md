<p align="center"><img src="assets/icon.svg" width="84" height="84" alt=""></p>

# QomposerChat

**Talk to your coding agents in one project chat.** Ask Flash to investigate a problem, get a second opinion from Pro, then open either conversation to see the work behind an answer. The Studio Room shows who is working and who needs you.

[Download the v0.1.1 source beta](https://github.com/ExtraHighEffort-Labs/QomposerChat/releases/tag/v0.1.1) · [Setup](#build-and-verify) · [Try a project](#try-a-project) · [Report a bug](https://github.com/ExtraHighEffort-Labs/QomposerChat/issues/new)

QomposerChat runs on your computer and opens in a browser. It builds on DeepSeek Harness. You can use it independently of codeQomposer and the ACP adapter. This beta ships as source for Windows x64. There is no installer or hosted Labs account.

## What can I do?

- **Find the right conversation.** Open a desk in Studio Room, follow its activity and return to the room without stopping the chat.
- **Share a question.** With project chat enabled, mention an agent by its handle. Messages you send to the group are shared. Existing private conversations stay separate.
- **Try two solutions.** Enable [Compare](docs/20-compare-approaches.md) to run two approaches in separate Git worktrees, inspect the changes and check the results before choosing one.
- **Check a change.** With [review and checkpoints](docs/18-review-and-project-checks.md) enabled, preview a diff, leave a comment or undo a change. [Project memory](docs/13-project-memory.md) can carry decisions into a new conversation.

## Build and verify

Use **Windows x64**, Git and a current Node.js version matching `^24.22.3 || >=26.13.1`, with npm. Make sure your terminal is using that version. Python 3 and Chromium are optional for browser demonstrations. Other operating systems have not been verified for this beta.

Download and extract the [source ZIP](https://github.com/ExtraHighEffort-Labs/QomposerChat/releases/tag/v0.1.1), then open PowerShell in the folder containing `package.json`. To use Git instead, clone the tag with `git clone --branch v0.1.1 --depth 1 https://github.com/ExtraHighEffort-Labs/QomposerChat.git` and enter the new folder.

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

Keep the **prefix** in that command. It places the standalone Harness package inside this checkout. The build checks the upstream sources before applying local changes. The diagnostic uses scripted replies and should report `appVersion` **0.1.1**. The separate `version` field belongs to Harness.

## Try a project

Use a copy of a small project for your first run. These settings enable project chat and provide a separate home for this beta. If you already use DeepSeek Harness, keep that home separate from your normal profile. Run the commands below from the same checkout.

```powershell
$env:DSH_HOME = Join-Path $HOME '.qomposerchat-beta'
$env:DSH_PRO_AGENTS = 'on'
node scripts/qomposerchat.js web --host 127.0.0.1 --port 4173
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

## Testing the beta

To run the offline suite from a new PowerShell session in this checkout, set `$env:DSH_PRO_OFFLINE = '1'` and run `npm.cmd test`. The suite builds a separate runtime, uses synthetic profiles and talks to local test servers. It needs no provider account. The ACP integration and browser checks depend on their optional prerequisites. Close the test shell before launching the interactive build.

If you run into trouble, include your Windows and Node versions, the app version, the steps you took and what you expected. Use a small example with made-up data. Leave out prompts, account details, logs, pairing links and proprietary code. See [private reporting](SECURITY.md) for sensitive issues.

## License

ExtraHighEffort Labs publishes its code under the [MIT license](LICENSE). [Upstream DeepSeek code](LICENSE-DeepSeek), [Figtree](assets/figtree-OFL.txt) and [LobeHub icons](assets/lab-logos-LICENSE.txt) retain their own notices. See [NOTICE](NOTICE.md). This project is independent of DeepSeek.

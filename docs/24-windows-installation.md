# Install QomposerChat on Windows

[Release v0.1.2](https://github.com/ExtraHighEffort-Labs/QomposerChat/releases/tag/v0.1.2) · [Setup prompt](install-with-agent.md) · [Try a project](../README.md#try-a-project)

Windows x64, PowerShell 5.1 or 7 and a browser are enough to get started. For Git worktrees you also need Git. The package includes Node.js 24.24.0, pnpm 12.15.0, TypeScript and the native parser. Sign in to your provider only when you want to start a conversation.

## Check the downloads

Save all three [release files](https://github.com/ExtraHighEffort-Labs/QomposerChat/releases/tag/v0.1.2) together in a new folder. Use the named Windows ZIP rather than GitHub’s source archive. Open PowerShell in the download folder.

```powershell
Get-FileHash -Algorithm SHA256 .\install.ps1, .\qomposerchat-v0.1.2-win-x64.zip, .\SHA256SUMS.txt | Format-List
Get-Content .\SHA256SUMS.txt
```

| File | SHA-256 |
| --- | --- |
| [install.ps1](https://github.com/ExtraHighEffort-Labs/QomposerChat/releases/download/v0.1.2/install.ps1) | `d960c31eda255e92ee91788fabdf876696b86ffe76c6bbe9f479d2e588fa9c79` |
| [qomposerchat-v0.1.2-win-x64.zip](https://github.com/ExtraHighEffort-Labs/QomposerChat/releases/download/v0.1.2/qomposerchat-v0.1.2-win-x64.zip) | `e64f482e742d33815a374ba12ac8072260de86cff3e214216aec02c1ab049bf2` |
| [SHA256SUMS.txt](https://github.com/ExtraHighEffort-Labs/QomposerChat/releases/download/v0.1.2/SHA256SUMS.txt) | `8ecd33e9116f42a6ce391e41b8c5afcc2a9a10f7a321be8763541d658edca9e0` |

Match all 64 characters in each hash and compare both assets with the checksum file. Stop if any differ. The PowerShell script is unsigned. Review [the installer](../install.ps1) and follow your organization’s script policy. Checksums verify the bytes you downloaded.

## Install for this Windows user

Keep the ZIP intact. From the verified download folder, run

```powershell
.\install.ps1 -FromLocal $PWD.Path
```

The installer verifies the ZIP, installs to `%LOCALAPPDATA%\QomposerChat` and adds its `bin` folder to your user PATH. No administrator access is needed. Pass `-NoPathModify` on first install to skip the PATH edit. To fetch the ZIP and checksum from Labs with the verified script instead, use `.\install.ps1 -Version v0.1.2`. This works without a GitHub account.

Open a new PowerShell window.

```powershell
qomposerchat --version
qomposerchat --help
```

Expect `QomposerChat v0.1.2 (build 6dcad29ac5f8840f)`. Neither check sends a model request. If you skipped the PATH change, use `& "$env:LOCALAPPDATA\QomposerChat\bin\qomposerchat.cmd" --version` for the default location. For a long Windows profile path, choose a short, dedicated local folder you own with `-InstallDir` or use PowerShell 7. Keep it separate from your data, projects and linked folders.

## First chat and existing profiles

[Enable project chat](../README.md#try-a-project) and start `qomposerchat web --no-open` in a project folder. Keep the local sign-in URL private. Live requests may use a plan allowance or cost money.

The installed app reads `QOMPOSERCHAT_HOME` first, then `DSH_HOME`, then `%USERPROFILE%\.qomposerchat`. Set `QOMPOSERCHAT_HOME` explicitly to keep an existing DeepSeek profile separate. Keep the old checkout and home if you used the source beta. The installer leaves them in place. Back up a dedicated beta home before pointing the new command at it. Existing managed servers have a [separate lifecycle](15-remote-access.md).

## Update, roll back or uninstall

Finish active work and close the server. Run one command at a time from outside the installation.

| Goal | Command |
| --- | --- |
| Install the latest stable release | `qomposerchat update` |
| Select 0.1.2 | `qomposerchat update --version v0.1.2` |
| Reuse a folder of checked files | `qomposerchat update --version v0.1.2 --from-local C:\Downloads\qc-012` |
| Switch to a previously installed version when available | `qomposerchat rollback` |
| Remove the app and keep your data | `qomposerchat uninstall` |

Check `qomposerchat --version` after switching, then start the server again. Rollback changes the active application and leaves your data in place. A first installation has no previous installed version. Keep your backups.

## Build the Windows package from source

Follow [Build and verify](../README.md#build-and-verify) in a clean checkout. Use the pinned Windows x64 Node.js and pnpm versions above. The directory for pnpm must include its executable, LICENSE and THIRD-PARTY-NOTICES.md. Set `QOMPOSERCHAT_PNPM_WIN_X64` to that directory if needed. From PowerShell set `$env:DSH_PRO_OFFLINE = '1'` and run `npm.cmd run package:win`. Find the Windows files under `dist\release\v0.1.2`. Source builds can resolve different upstream dependencies. Use the published hashes for the published files.

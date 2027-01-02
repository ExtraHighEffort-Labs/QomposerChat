@echo off
setlocal DisableDelayedExpansion
rem End the batch context before the PowerShell handoff. Uninstall removes
rem this file. Only the empty GOTO diagnostic is suppressed.
(goto) 2>nul & "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0qomposerchat.ps1" %*
